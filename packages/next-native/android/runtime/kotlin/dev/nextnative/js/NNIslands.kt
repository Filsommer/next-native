// Client-component islands, native modules and web APIs for every screen (SPEC §4.4, §4.9–§6),
// the port of ios/Runtime/JS/NNIslandsRuntime.swift. One engine (NNJSEngine: Hermes) runs nn/islands.js with one React root per screen, on **nn-core** (
// §1.6: on Android a busy main thread stalls CSS animations and scrolling, so JS stays off it; the op stream is applied
// to the native DOM there too, and the result reaches main as a mount transaction).
//
// The engine starts for the first screen with islands, document scripts or instrumentation-client.
// At launch it starts after the first transaction is posted. Main normally holds the first draw through the
// launch screen's island mount. With the hold off, firstFrameShown starts the mount instead, after the frame with
// server children. Later screens mount theirs in their first render. A re-render (a Server Action's revalidated tree,
// a refresh) parks the mounted islands before the tree is replaced and adopts them into the new placeholders, so their
// React state survives (NNIslandScreen).
//
// Launch extras (B0's bench and probes): `--es NNJSBench feed|search|small` (NNJSBench after the launch mount),
// `--ez NNJSProbe true`, `--ez NNInspector true` (CDP, Hermes debug builds), `--ez NNJSJit true`.
// One `NNJS {…}` logcat line carries the launch timings; `NNBenchMarker.markIslandsReady` fires on the frame after the
// launch screen's islands transaction is applied.

package dev.nextnative.js

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.SparseArray
import android.view.Choreographer
import dev.nextnative.app.NNActivityResults
import dev.nextnative.app.NNBundle
import dev.nextnative.dom.NNSuspense
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNLaunch
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNScreen
import dev.nextnative.bench.NNBenchMarker
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.forms.NNServerActions
import dev.nextnative.model.NNHeadItem
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNValue
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNModuleError
import dev.nextnative.modules.NNModuleRegistry
import org.json.JSONObject

/** The argument to __nnBoot for an installed document without islands. null: no call (a preview,
 *  or no scripts, startup module or engine). false: boot without running document scripts. */
internal fun serverScriptBoot(head: List<NNHeadItem>, running: Boolean, restoringPreview: Boolean, committed: Boolean, instrumentation: Boolean = false): Boolean? {
    if (restoringPreview && !committed) return null
    return NNHeadItem.runsScripts(head).takeIf { it || running || instrumentation }
}

/** Main can draw the server tree after 200 ms if JS has produced nothing. Once a client commit needs layout,
 *  a geometry read can already be flushing that commit on nn-core. Give it through afterApplied to reach main,
 *  with a hard limit measured from the same first pre-draw. A diagnostic override replaces both limits. */
internal enum class LaunchFrameHold {
    UNKNOWN, STARTING, COMMITTED, SETTLED;

    fun limitMs(overrideMs: Long?): Long = when (this) {
        SETTLED -> 0L
        COMMITTED -> overrideMs ?: 1500L
        else -> overrideMs ?: 200L
    }
}

object NNIslands : NNJSHost {
    private const val TAG = "next-native-js"

    var engine: NNJSEngine? = null
        private set
    private var context: Context? = null
    private var bundle: NNBundle? = null
    private val screens = ArrayList<NNIslandScreen>()
    private var nextScreenId = 1
    /** The screen whose event is being dispatched (module calls, navigation and Server Actions act on it). */
    private var activeScreen: NNIslandScreen? = null
    /** The element whose event JS handles now (a client Link's `a`): the origin of a navigation its handler starts, as
     *  iOS NNIslandsRuntime.activeElement (its data-native-presentation, SPEC §10.6a). */
    private var activeElement: dev.nextnative.dom.NNElement? = null
    /** The screen whose route JS currently sees (`__nnSetRoute`). */
    private var routeScreen: NNIslandScreen? = null
    val scriptScreen: NNScreen? get() = routeScreen?.screen
    private var routeSent: String? = null
    /** The route state last sent (its JSON): a mount sends it again when it changed under the same route (iOS's twin). */
    private var routeStateSent: String? = null
    /** While mounting (and while a display frame's rAF callbacks run: `batched`), commits are applied without layout;
     *  the screens are flushed once at the end. */
    private var batch: ArrayList<NNIslandScreen>? = null
    private var startFailed = false
    private var launchScreen: NNIslandScreen? = null
    private var launchDone = false
    var web: NNWebBridge? = null
        private set
    private val main = Handler(Looper.getMainLooper())
    private val modules: NNModuleRegistry by lazy { NNModuleRegistry(ModuleContext, mapOf("Splash" to { _ -> dev.nextnative.app.NNSplashModule }, "Updates" to { _ -> dev.nextnative.app.NNUpdatesModule }, "Glimm" to { _ -> dev.nextnative.render.NNGlimmModule() })) }

    /** Main thread. A web island's `__nnModules.call` (web/NNWebIslandView.kt `{type: "module"}`): the same modules as
     *  the islands' own calls; `done` on any thread. */
    fun callModule(module: String, method: String, argsJSON: String, done: (Boolean, String) -> Unit) = modules.call(module, method, argsJSON, done)

    /** `--es NNJSBench animmount`: the nn-core side of the mount under the animation (NNJSBench reads it). */
    val animMount = LinkedHashMap<String, Any?>()
    /** dev: every JS console message and unhandled rejection (level 0 log … 4 debug), for the dev log and overlay. */
    @Volatile var onLog: ((Int, String) -> Unit)? = null
    /** Islands launch milestones (ms since process start) and JS timings, logged as one "NNJS" line. */
    val timings = LinkedHashMap<String, Any?>()
    /** `--es NNJSBench feed|search|small`: the throughput bench to run after the launch mount. */
    @Volatile var bench: String? = null
        get() = if (dev.nextnative.app.NNDiagnostics.ON) field else null // NNDiagnostics: only
    /** `--ez NNJSProbe true`: NNJSProbe (features, Intl, errors) after the mount. */
    @Volatile var probe = false
        get() = dev.nextnative.app.NNDiagnostics.ON && field
    /** `--ez NNInspector true`: the CDP agent (Hermes debug builds) on the device's port 3852, before the bundle runs. */
    @Volatile var inspect = false
        get() = dev.nextnative.app.NNDiagnostics.ON && field
    /** `--ez NNJSJit true`: Hermes's JIT (an experiment knob). */
    @Volatile var jit = false
    /** The last error JS logged and the last unhandled rejection (NNJSProbe reads them). */
    @Volatile var lastError: String? = null
        private set
    @Volatile var lastRejection: String? = null
        private set
    /** While the bench runs, document flushes are held (it measures JS; layout is the same for both engines). */
    var holdFlush = false
    /** The launch screen's document (nn-core). */
    val document: NNDocument? get() = launchScreen?.document
    /** Ops applied to the launch screen so far. */
    val opCountNow: Long get() = launchScreen?.opCount ?: 0

    // ---- timers (React's scheduler: setImmediate → ms 0) -------------------------------------------------------

    private val handler: Handler by lazy { Handler(android.os.Looper.myLooper()!!) }
    private class Timer(val id: Int, val due: Long, val run: Runnable)
    private val timers = SparseArray<Timer>()

    override fun setTimer(id: Int, ms: Double) = scheduleTimer(id, ms, ::fireTimer)

    internal fun scheduleTimer(id: Int, ms: Double, fire: (Int, Boolean) -> Unit) {
        clearTimer(id)
        val due = SystemClock.uptimeMillis() + Math.max(0.0, ms).toLong()
        // This Handler turn is the task, including React's setImmediate.
        // Reposting would let later input and frame callbacks overtake it.
        // React can commit a stream update on the next setImmediate. Carry the
        // layout hint for that turn only, without tagging its own timers as streams.
        val fromStream = NNCore.inStream && ms <= 0
        lateinit var timer: Timer
        val r = Runnable {
            if (timers.get(id) === timer) { timers.remove(id); fire(id, fromStream) }
        }
        timer = Timer(id, due, r)
        timers.put(id, timer)
        if (ms <= 0) handler.post(r) else handler.postAtTime(r, due)
    }

    // Keep each task and its microtask checkpoint separate. A single delivery can
    // commit several times (e.g. a store update followed by a layout effect).
    private fun fireTimer(id: Int, fromStream: Boolean) {
        batched(live = fromStream || NNCore.inStream) { engine?.fireTimer(id) }
    }

    override fun clearTimer(id: Int) {
        val t = timers.get(id) ?: return
        timers.remove(id)
        handler.removeCallbacks(t.run)
    }

    /** Runs every timer that is due now, and the ones they schedule, synchronously (the bench's "until idle"). */
    fun runDueTimers(maxRounds: Int = 100_000): Int {
        var fired = 0
        while (fired < maxRounds) {
            val now = SystemClock.uptimeMillis()
            var next: Timer? = null
            for (i in 0 until timers.size()) { val t = timers.valueAt(i); if (t.due <= now && (next == null || t.due < next.due)) next = t }
            val t = next ?: break
            handler.removeCallbacks(t.run)
            t.run.run()
            fired++
        }
        return fired
    }

    // ---- launch (main) -------------------------------------------------------------------------------------------

    /** Main, activity created: the app context for the JS bridge (storage files), also when the launch has no bundle yet
     *  and `prepare` comes later or never (a fresh dev shell takes its bundle from the dev session: localStorage stayed in
     *  memory for that whole session). */
    fun useContext(context: Context) {
        if (this.context == null) this.context = context.applicationContext
    }

    /** Main, diagnostics only: `--ei NNClientFirstFrameMs` (0 disables the hold). */
    var launchHoldOverrideMs: Long? = null
    @Volatile private var launchHold = LaunchFrameHold.SETTLED
    fun launchFrameWaitMs(): Long = launchHold.limitMs(launchHoldOverrideMs)

    /** Main, once the activity bound the launch screen: nn-core attaches it after the work queued already. */
    fun prepare(context: Context, screen: NNScreen) {
        this.context = context.applicationContext
        if (launchScreen == null && LaunchFrameHold.UNKNOWN.limitMs(launchHoldOverrideMs) > 0) launchHold = LaunchFrameHold.UNKNOWN
        // twice: behind whatever the activity queues on nn-core right after binding (the layout for its real viewport)
        NNCore.post { NNCore.post {
            if (session(screen) != null) return@post
            attachOnCore(screen, frameShown = false)
            didMount(screen, screen.rendered.islands)
        } }
    }

    /** Main, on the frame that marks content-ready: the launch screen's islands mount now (or as soon as JS is ready). */
    fun firstFrameShown(screen: NNScreen) = NNCore.post {
        val s = session(screen) ?: run { shownBeforeAttach.add(screen); return@post }
        s.frameShown = true
        mountPending(s)
    }

    /** `launchSnapshot`: the launch screen's islands as rendered now, for the next cold launch's first frame
     *  (js/NNLaunchSnapshot): 5 s after they first mounted and when the activity pauses or stops. nn-core. */
    fun keepLaunchRender() {
        if (launchDone) NNLaunchSnapshot.keep(launchScreen?.takeIf { it in screens })
    }

    /** Screens whose first frame was on screen before nn-core attached them (nn-core). */
    private val shownBeforeAttach = HashSet<NNScreen>()

    // ---- screens (nn-core unless noted) ------------------------------------------------------------------------------

    /** A screen joins (the navigator pushes one; any thread): its islands mount in its first render. */
    fun attach(screen: NNScreen, frameShown: Boolean) {
        if (NNCore.isCurrent) attachOnCore(screen, frameShown) else NNCore.post { attachOnCore(screen, frameShown) }
    }

    private fun attachOnCore(screen: NNScreen, frameShown: Boolean) {
        if (session(screen) != null) return
        if (bundle == null) bundle = screen.bundle
        if (dev.nextnative.web.NNWebShell.bundle == null) dev.nextnative.web.NNWebShell.bundle = screen.bundle
        val s = NNIslandScreen(nextScreenId++, screen, frameShown || shownBeforeAttach.remove(screen))
        screens.add(s)
        if (launchScreen == null) launchScreen = s
    }

    /** `screen` is the launch's (attached first, or rendered before any was) and no JavaScript ran yet. */
    fun launches(screen: NNScreen): Boolean = engine == null && (launchScreen == null || launchScreen?.screen === screen)

    fun session(screen: NNScreen): NNIslandScreen? = screens.firstOrNull { it.screen === screen }

    /** The screen's islands are mounted: none waits for JS or for the screen's first frame (NNTestScript `islands`;
     *  iOS reads the visible screen's NNIslandScreen.pending). nn-core. */
    fun mounted(screen: NNScreen): Boolean = session(screen)?.pending?.isEmpty() ?: screen.rendered.islands.isEmpty()

    /** Client components of the screen still wait for their first render (JS starting, the first frame): the link scan
     *  waits for them, as next/link observes a link once it hydrated. nn-core. iOS mountsPending. */
    fun mountsPending(screen: NNScreen): Boolean = !startFailed && !mounted(screen)

    /** The screen's tree was (re)built: `islands` are its placeholders. */
    fun didMount(screen: NNScreen, islands: List<NNElement>) {
        val s = session(screen) ?: return
        val roots = islands.filter { NNIslandScreen.isTopLevel(it) }
        s.beginRender(roots)
        if (roots.isEmpty() && islands.isNotEmpty() && !NNNavigator.passing) setRoute(s, recheck = true)
        if (launchHold == LaunchFrameHold.UNKNOWN) {
            // the launch screen mounts its islands as soon as JS is ready, before its first frame (which waits for them:
            // launchFrameWaitMs), unless the launch snapshot filled them all already: that frame has their content
            val holds = s === launchScreen && !s.frameShown && engine == null && s.pending.size > NNLaunchSnapshot.shown
            if (holds) { s.frameShown = true; launchHold = LaunchFrameHold.STARTING } else launchHold = LaunchFrameHold.SETTLED
        }
        if (engine != null) {
            if (islands.isEmpty()) bootServerDocument(screen)
            mountPending(s)
            return
        }
        if (s.pending.isEmpty() || startFailed) {
            bootServerDocument(screen)
            return settleWithoutIslands(s)
        }
        startEngine(screen)
        mountPending(s)
        if (engine == null || s.pending.isNotEmpty()) launchHold = LaunchFrameHold.SETTLED // (no JS; a dev module held: the frame goes)
    }

    /** The installed head of a server-only page, including a scriptless one that
     *  replaces a document with a pending beforeInteractive script. nn-core. */
    internal fun bootServerDocument(screen: NNScreen, committedPreview: Boolean = false) {
        if (screen.rendered.islands.isNotEmpty() || screen.shownRoute != screen.route || topScreen() !== screen) return
        val s = session(screen) ?: return
        val cold = engine == null
        val runsScripts = serverScriptBoot(screen.head, !cold, screen.document.restoringPreview, committedPreview,
            instrumentation = (bundle ?: screen.bundle).manifest["instrumentation"] == true) ?: return
        if (cold) {
            if (startFailed) return
            startEngine(screen)
            if (engine == null) return
        }
        setRoute(s)
        callJS("__nnBoot", runsScripts)
        if (cold) NNRootTheme.settle()
    }

    /** The launch screen has no islands to commit (none, or their JS cannot start): web islands' pages need not wait
     *  for that commit (NNWebShell.afterLaunch). nn-core. */
    private fun settleWithoutIslands(s: NNIslandScreen) {
        if (s === launchScreen && !launchDone && s.screen.source != "loading") main.post { dev.nextnative.web.NNWebShell.settle(null) }
    }

    /** A patched re-render (NNScreen.renderPatch) put new islands into the tree (a dynamic hole filled with a client
     *  component); the mounted ones were left as they are. nn-core. */
    fun addIslands(screen: NNScreen, islands: List<NNElement>) {
        val top = islands.filter { NNIslandScreen.isTopLevel(it) }
        if (top.isEmpty()) return bootServerDocument(screen)
        val s = session(screen) ?: return
        s.addPlaceholders(top)
        if (engine != null) { mountPending(s); return }
        if (startFailed) return
        startEngine(screen)
        mountPending(s)
    }

    /** A patched re-render replaces one island's placeholder (its props changed): the mounted island is parked for the
     *  new placeholder (addIslands) to adopt. nn-core. */
    fun parkIsland(screen: NNScreen, placeholder: NNElement) {
        session(screen)?.parkOne(placeholder)
    }

    /** The screen's tree is about to be replaced: its islands are parked for the next render to adopt. */
    fun willUnmount(screen: NNScreen) {
        val s = session(screen) ?: return
        s.park()
        // a re-render calls didMount right away and adopts the parked islands; otherwise the screen went away
        NNCore.post { unmountParked(s) }
    }

    /** The screen's islands are unmounted now (NNScreen.renderFresh: a reload mounts the new tree's afresh). nn-core. */
    fun unmountAll(screen: NNScreen) {
        val s = session(screen) ?: return
        s.park()
        unmountParked(s)
    }

    /** A screen left the stack (any thread): its React root is unmounted. */
    fun screenRemoved(screen: NNScreen) = NNCore.post {
        val s = session(screen) ?: return@post
        screens.remove(s)
        if (routeScreen === s) routeScreen = null
        if (engine != null) callJS("__nnUnmountScreen", s.id.toDouble())
    }

    /** The navigator showed `screen` (a push, or a pop back to it): history and popstate follow. `events`: not for a page
     *  a traversal passes (no popstate); `traverse`: forward() opened it (a traversal, as a pop). Both are the navigator's
     *  on main: another thread names them. */
    fun routeChanged(screen: NNScreen, pop: Boolean, events: Boolean = !NNNavigator.passing, traverse: Boolean = NNNavigator.forwarding) =
        NNCore.post { routeShown(screen, pop, events, traverse) }

    /** nn-core: [routeChanged] at once (a segment push announces its route right before its first payload renders; a
     *  push is never a page a traversal passes: events on; `traverse`: forward() opened it). */
    fun routeChangedNow(screen: NNScreen, pop: Boolean, traverse: Boolean = false) = routeShown(screen, pop, events = true, traverse)

    private fun routeShown(screen: NNScreen, pop: Boolean, events: Boolean, traverse: Boolean = false) {
        dev.nextnative.dom.NNDocument.scrollLocked = false // a scroll lock belongs to the page that took it (runtime/web/document.js)
        dev.nextnative.app.NNOrientation.update() // so does an orientation lock: the page shown's, or the default
        val s = session(screen) ?: return
        // the screen's route state first (its segments, params and screen id, as iOS routeChanged sends it): the web
        // `route` event below then keeps them for that URL (web/location.js screenFor). Alone, it gave the screen's
        // next/navigation a route without them until the next event dispatch (another URL of the page shown: a
        // router.push to the same page, a server form's refresh or redirect): useSelectedLayoutSegment read null and
        // useRouter() changed identity twice (next-lost-tests)
        setRoute(s)
        if (events && (pop || traverse)) bootServerDocument(screen)
        web?.routeShown(s.id, screen.route, NNNavigator.depth, pop, screen.documents, events, traverse)
    }

    /** A same-document entry of `screen` was added ("push"), replaced or shown again ("traverse") (any thread): history,
     *  and with `events` popstate + hashchange, follow (web/location.js). */
    fun documentChanged(screen: NNScreen, op: String, events: Boolean) {
        val d = screen.documents
        dev.nextnative.app.NNOrientation.update() // a segment entry's own orientation lock (app/NNOrientation)
        NNCore.post { session(screen)?.let { web?.documentShown(it.id, op, d, events) } }
    }

    /** The native events the document / window has listeners for (`__nn.formOp("documentEvents")`, dom-element.js
     *  syncDocumentEvents): a bubbling one that reaches the root of its document unstopped is also sent to JS's document
     *  (id 0) as the walk's last call; none costs JS while nothing listens. iOS: NNIslandsRuntime.documentEvents. */
    @Volatile var documentEvents: Set<String> = emptySet()
        set(value) {
            val previous = field
            field = value
            if (("onAnimationEnd" in previous) == ("onAnimationEnd" in value) &&
                ("onTransitionEnd" in previous) == ("onTransitionEnd" in value)) return
            if (NNCore.isCurrent) NNDocument.endListenersChanged(value)
            else NNCore.post { NNDocument.endListenersChanged(documentEvents) }
        }

    fun actionNotFound(id: String, form: NNElement, screen: NNScreen) {
        val slot = form.closest { it.tag == "nn-slot" && it.id > 0 } ?: return
        if (screen.document.element(slot.id) !== slot) return
        dispatchJS(screen, "actionNotFound", "\$actionNotFound", slot.id, mapOf("id" to id), slot)
    }

    /** An event at `element` (one step of the bubbling NNDocument runs): its handler in JS, or 0 when it has none. */
    fun dispatch(screen: NNScreen, event: String, element: NNElement, payload: Map<String, Any?>): Int {
        val name = "on" + event.substring(0, 1).uppercase() + event.substring(1) // click → onClick
        val listens = element.id > 0 && (element.props["\$events"] as? NNValue.Arr)?.items?.any { it.string == name } == true
        val docs = documentEvents
        if (!listens && (element.parent != null || docs.isEmpty())) return 0
        // a document listener: the target's ancestors go along, so JS finds the island element holding a server one
        // (dom-element.js nativeTarget); the root of the walk then hands the event to the document
        if (name !in docs || payload["\$nnEvent"] == null) return if (listens) dispatchJS(screen, event, name, element.id, payload, element) else 0
        val shared = HashMap(payload)
        var t = (payload["\$nnTarget"] as? Double)?.toInt()?.let { screen.document.element(it) }
        if (t != null) {
            val path = ArrayList<Double>()
            while (t != null) { path.add(t.id.toDouble()); t = t.parent }
            shared["\$nnPath"] = path
        }
        var result = if (listens) dispatchJS(screen, event, name, element.id, shared, element) else 0
        if (element.parent == null && result and dev.nextnative.dom.NNDocument.STOP_PROPAGATION == 0) {
            if (result and dev.nextnative.dom.NNDocument.PREVENT_DEFAULT != 0) shared["\$nnPrevented"] = true
            result = result or dispatchJS(screen, event, name, 0, shared, element)
        }
        return result
    }

    private fun dispatchJS(screen: NNScreen, event: String, name: String, id: Int, payload: Map<String, Any?>, element: dev.nextnative.dom.NNElement?): Int {
        val e = engine ?: return 0
        val s = session(screen) ?: return 0
        if (event == "click" || event == "pointerUp" || event == "keyDown") dev.nextnative.render.NNMedia.activationTime = android.os.SystemClock.uptimeMillis() // a user gesture (render/NNMedia)
        val previous = activeScreen
        val previousElement = activeElement
        activeScreen = s
        activeElement = element
        try {
            setRoute(s)
            // One event listener can commit many times before returning to the host.
            // Keep propagation synchronous and finish before the next listener. A
            // geometry read, scroll or focus still flushes earlier writes on demand.
            val r = try {
                batched { e.call("__nnDispatch", id.toDouble(), name, NNJSONWriter.write(payload)) }
            } catch (x: NNJSException) {
                Log.e(TAG, "$name: ${x.message}")
                onLog?.invoke(3, "[uncaught] ${x.message}") // a handler threw: as prelude.js's reportError (the dev overlay forwards it)
                null
            }
            return (r as? Double)?.toInt() ?: 0
        } finally {
            activeScreen = previous
            activeElement = previousElement
        }
    }

    /** `__nn.formOp("slot", holderId)`: the server children in a holder as a web island's elements (NNIslandScreen.serverTree). */
    fun serverTree(holderId: Int): String =
        screens.lastOrNull { it.document.element(holderId) != null }?.let { NNJSONWriter.write(it.serverTree(holderId)) } ?: "[]"

    /** `__nn.formOp("slotSegments", screenId)`: next/navigation's `useSelectedLayoutSegments(slot)` of an island of that
     *  screen in the layout at `depth`, from the tree it shows (nav/NNIntercepts.slotSegments; iOS over its document). */
    fun slotSegments(screenId: Int, depth: Int, slot: String): List<String> {
        val s = screens.firstOrNull { it.id == screenId } ?: screens.lastOrNull { inDocument(it) } ?: return emptyList()
        return dev.nextnative.nav.NNIntercepts.slotSegments(s.screen.payload?.tree ?: return emptyList(), depth, slot)
    }

    /** A JS-rendered element (ids are unique across screens) and its document. */
    fun lookup(id: Int): Pair<NNElement, NNDocument>? {
        for (s in screens.asReversed()) s.document.element(id)?.let { return it to s.document }
        return null
    }

    /** A screen the page's document stands for: on the stack, and not a tab's first page made before its first visit
     *  (NNNavigator.prepareTab: attached last, hidden; its head, title and focus are not the shown page's). */
    private fun inDocument(s: NNIslandScreen) = !s.screen.isDetached && !s.screen.ahead

    /** The screens' documents, the top one first (document.getElementById of a page element: forms/NNFormsBridge). */
    fun documentsTopFirst(): List<NNDocument> = screens.asReversed().filter { inDocument(it) }.map { it.screen.document }

    /** The top screen (document.head / document.title: forms/NNFormsBridge). */
    fun topScreen(): NNScreen? = screens.lastOrNull { inDocument(it) }?.screen

    /** The top screen's document (document.activeElement: forms/NNFormsBridge). */
    fun topDocument(): NNDocument? = screens.lastOrNull { inDocument(it) }?.screen?.document

    private val currentScreen: NNIslandScreen? get() = activeScreen ?: screens.lastOrNull { inDocument(it) }

    /** Dev: a Fast Refresh applied while the screen in front shows an island's error (error.tsx, global-error.js:
     *  NNScreen.beforeError): the page renders again, as on the web React's refresh remounts the failed boundary
     *  (vela-dev-loop). True when it did. nn-core. The twin of iOS's NNIslandsRuntime.resetIslandError. */
    fun resetIslandError(): Boolean {
        val sc = currentScreen?.screen ?: return false
        val page = sc.beforeError ?: return false
        NNCore.post { sc.render(page, patch = false) }
        return true
    }

    // ---- dev (the dev loop's API: re-renders, reloads, Fast Refresh; the twin of NNIslandsRuntime + NNFastRefresh) ----

    /** Replaces `s`'s tree with `payload` (nn-core; an RSC refetch in dev): its mounted islands are parked and adopted
     *  by the new tree's placeholders of the same component and key, so their state survives (NNScreen.render does it). */
    fun render(s: NNScreen, payload: dev.nextnative.model.NNRoutePayload) {
        if (session(s) == null) attachOnCore(s, frameShown = true)
        s.render(payload)
    }

    /** A new islands.js (dev: a full rebuild of the bundle `s` now has): the engine goes away, every screen's server
     *  children return to their placeholders, and a new engine evaluates the bundle and mounts them again (their JS
     *  state is lost). nn-core. Returns the ms it took. */
    fun reload(s: NNScreen): Double {
        val t0 = SystemClock.elapsedRealtimeNanos()
        if (session(s) == null) attachOnCore(s, frameShown = true)
        restart(s.bundle, preserving = s)
        val ms = ms(SystemClock.elapsedRealtimeNanos() - t0)
        log(1, "next-native: islands reloaded in $ms ms")
        return ms
    }

    /** Another deployment (SPEC §15, NNNavigator.adopt): a new engine with its islands.js; the screens left in the
     *  sessions mount again from their server children (their JS state is lost, as after a reload). nn-core. */
    fun adopt(b: dev.nextnative.app.NNBundle) {
        val t0 = SystemClock.elapsedRealtimeNanos()
        restart(b)
        log(1, "next-native: islands of ${b.key?.let { "deployment $it" } ?: "the dev bundle"} started in ${ms(SystemClock.elapsedRealtimeNanos() - t0)} ms")
    }

    private fun restart(b: dev.nextnative.app.NNBundle, preserving: NNScreen? = null) {
        bundle = b
        dev.nextnative.app.NNUpdatesModule.reset() // (the new context configures `next-native/updates` again)
        dev.nextnative.web.NNWebShell.bundle = b
        for (x in screens) {
            x.reset()
            x.frameShown = true
            if (x.suspended.isNotEmpty()) { x.suspended.clear(); x.screen.showFallbacks(emptyList()) } // (the islands re-mount)
        }
        for (i in 0 until timers.size()) handler.removeCallbacks(timers.valueAt(i).run)
        timers.clear()
        engine?.destroy()
        engine = null
        documentEvents = emptySet()
        web?.dispose()
        web = null
        routeScreen = null
        activeScreen = null
        startFailed = false
        launchDone = true
        val first = screens.firstOrNull { it.pending.isNotEmpty() }
        // A covered screen may be first in the list. Startup instrumentation sees the installed URL.
        val shown = if (b.manifest["instrumentation"] == true) preserving ?: topScreen() else null
        if (first != null) startEngine(first.screen, shown)
        else if (preserving == null && shown != null) startEngine(shown)
        if (shown != null) session(shown)?.let { setRoute(it) }
        // A dev reload keeps its document. Adoption can still have the previous deployment's head here.
        if (preserving != null) bootServerDocument(preserving)
        if (engine == null) for (x in screens) x.document.flush() // no JS: the server children show
        else for (x in screens) mountPending(x)
        retryHeld()
    }

    /** What a Fast Refresh patch did (src/runtime/dev/hot.js). */
    sealed class HotUpdate {
        /** Re-rendered in place; `remounted` component families lost their state (their hooks changed); `added`: new
         *  client modules joined the registry (the screens they held can mount: mountHeld). */
        class Applied(val remounted: Int, val added: Boolean = false) : HotUpdate()
        /** A module threw while re-running, or a component while rendering: the last good UI stays. */
        class Failed(val message: String) : HotUpdate()
        /** Only a full reload of islands.js can apply it (a non-component export changed, or no dev runtime runs). */
        class Reload(val reason: String) : HotUpdate()
    }

    /** Evaluates a React Fast Refresh patch (module factories from Rolldown's dev engine) in the running engine and applies
     *  it with `__nnHotApply`; the commits arrive synchronously through `__nn.commit`. nn-core. */
    fun applyHotUpdate(code: String, modules: List<String>, url: String? = null): HotUpdate {
        val e = engine ?: return HotUpdate.Reload("the JS context is not running")
        try {
            e.evalSource(code, url ?: "next-native://hot-update.js")
        } catch (x: NNJSException) {
            return HotUpdate.Reload("the running islands.js cannot take patches (${x.message?.lineSequence()?.firstOrNull()})")
        }
        val json = try { e.call("__nnHotApply", NNJSONWriter.write(modules)) as? String } catch (x: NNJSException) { null }
            ?: return HotUpdate.Reload("the running islands.js cannot take patches")
        val result = NNJSON.asObject(NNJSON.parse(json.toByteArray())) ?: return HotUpdate.Reload("__nnHotApply returned $json")
        val message = result["message"] as? String ?: ""
        return when (result["status"]) {
            "ok" -> HotUpdate.Applied((result["remounted"] as? Double)?.toInt() ?: 0, result["added"] == true)
            "error" -> HotUpdate.Failed(message)
            else -> HotUpdate.Reload(message)
        }
    }

    /** Dev: mounts the screens a missing client module held, once a patch added modules to the registry. nn-core. iOS:
     *  NNIslandsRuntime.mountHeld. */
    fun mountHeld() {
        for (s in screens) if (s.pending.isNotEmpty()) mountPending(s)
        retryHeld()
    }

    /** Dev: whether one of `payload`'s client modules is one the loaded islands lack (islands.js __nnHolds asks the
     *  companion for it): a push's swap waits for it (NNDevHooks.missingParts), the page left shown. False without
     *  islands yet. nn-core. iOS: NNIslandsRuntime.lacksModules. */
    fun lacksModules(payload: dev.nextnative.model.NNRoutePayload): Boolean {
        if (dev.nextnative.app.NNDevHooks.missingModule == null || engine == null) return false
        val refs = payload.clientModules?.mapNotNull { ref ->
            if (ref.builtin == null && ref.modulePath?.let { dev.nextnative.modules.NNOverrides.generated[it] } == null) ref.modulePath ?: ref.id else null
        } ?: return false
        return refs.isNotEmpty() && callJS("__nnHolds", NNJSONWriter.write(refs)) == true
    }

    /** Dev: the islands changed (new client modules, a module failed, a reload): the swaps that waited on them render. */
    private fun retryHeld() {
        for (x in screens.toList()) x.screen.retryHeldRender()
    }

    /** The agent tree's `js`: whether JavaScript runs and, for a split bundle, the chunks loaded so far. */
    val agentInfo: Map<String, Any?>
        get() {
            val e = engine ?: return mapOf("running" to false)
            val json = try { e.call("__nnRuntimeInfo") as? String } catch (x: NNJSException) { null } ?: return mapOf("running" to true)
            val info = NNJSON.asObject(NNJSON.parse(json.toByteArray()))
            return mapOf("running" to true, "engine" to NNJSEngine.engineName, "chunks" to info?.get("chunks"))
        }

    // ---- mounting ---------------------------------------------------------------------------------------------------

    private fun mountPending(s: NNIslandScreen) {
        val e = engine ?: return
        if (!s.frameShown) return
        val t0 = SystemClock.elapsedRealtimeNanos()
        val up0 = e.upcallNanos
        val islands = s.pending
        // dev: a module the loaded islands lack holds the whole screen (it stays pending) until the islands reload
        // brings it, so the screen mounts once (islands.js __nnHolds; dev/NNDevClient.ensure). iOS: mountPendingNow.
        if (dev.nextnative.app.NNDevHooks.missingModule != null && islands.isNotEmpty() &&
            callJS("__nnHolds", NNJSONWriter.write(islands.map { NNIslandScreen.moduleRef(it) })) == true) return
        s.pending = emptyList()
        val launching = s === launchScreen && !launchDone && islands.isNotEmpty()
        val animMounting = launching && bench == "animmount"
        var dropped = 0
        if (animMounting) {
            // acceptance 5: everything happens on nn-core (JS, ops, layout); the rows' transactions are dropped
            s.document.onTransaction = { dropped++; animMount["transactionsDropped"] = dropped }
            NNFrameLog.mark("mountStart")
        } else if (launching && bench != null) {
            // the bench measures JS: what it renders is applied to the document but never laid out or mounted as views
            // (the same for both engines; without virtual lists (phase C) 5,000 rows of views do not fit the heap)
            holdFlush = true
            savedSchedule = s.document.schedule
            s.document.schedule = { }
        }
        // (new islands: the payload that brought them may change what the route state reports under the same route, a
        // parallel slot's params after a navigation whose answer came later: useParams() in the slot)
        // (apps with parallel slots only: elsewhere the state follows the route alone, and a list mounting rows while it
        // scrolls walks no tree)
        if (islands.isNotEmpty()) setRoute(s, recheck = dev.nextnative.nav.NNRoutes.of(s.screen.bundle.manifest).slotHosts != null)
        // the page it covers is left now, its effects clean up before this page's run (Chrome: one commit); after a JS
        // reload the pages out of sight are parked again
        s.screen.covers?.let { (under, depth) -> s.screen.covers = null; if (islands.isNotEmpty()) parkScreen(under, depth) }
        s.parkedDepth?.let { parkScreen(s.screen, it) }
        val dirty = ArrayList<NNIslandScreen>()
        batch = dirty
        val ap0 = applyNanos
        mounting = true
        s.beginMount(islands)
        val mounted = if (islands.isEmpty()) emptySet() else s.mountedIds()
        for (el in islands) {
            val mark = s.mark
            s.document.animationClock = NNLaunchSnapshot.take(el, s.document)
            // Kept JS rows are not server children to put in a slot (iOS mountPendingNow).
            if (el.id in mounted) {
                val update = s.refreshedProps(el, dataUpdate = true)
                if (update != null) {
                    callJS("__nnUpdateIsland", update.first.toDouble(), NNJSONWriter.write(update.second))
                    s.document.animationClock = -1
                    continue
                }
            }
            s.reusesNested = s.willAdopt(el)
            val props = NNJSONWriter.write(s.islandProps(el))
            s.reusesNested = false
            val adopted = s.adopt(el)
            if (adopted != null) {
                callJS("__nnUpdateIsland", adopted.handle.toDouble(), props)
            } else {
                val handle = callJS("__nnMountIsland", el.id.toDouble(), NNIslandScreen.moduleRef(el), el.island?.client?.exportName ?: "default",
                    props, s.id.toDouble()) as? Double
                if (handle != null && handle > 0) s.record(handle.toInt(), el) else s.restore(mark)
            }
            s.document.animationClock = -1
        }
        s.endMount()
        unmountParked(s)
        mounting = false
        syncSuspense(s, flush = false)
        batch = null
        val t1 = SystemClock.elapsedRealtimeNanos()
        if (!holdFlush) {
            for (d in dirty) if (d !== s) d.document.flush()
            if (islands.isNotEmpty() || dirty.contains(s)) s.document.flush()
        }
        if (animMounting) {
            val t2 = SystemClock.elapsedRealtimeNanos()
            // the probe keeps dropping: a later transaction could reference the rows' boxes, whose views main never got
            NNFrameLog.mark("mountEnd")
            animMount["engine"] = NNJSEngine.engineName
            animMount["mountMs"] = ms(t1 - t0)
            animMount["mountJsMs"] = ms(t1 - t0 - (e.upcallNanos - up0))
            animMount["applyMs"] = ms(applyNanos - ap0)
            animMount["layoutMs"] = ms(t2 - t1)
            animMount["nnCoreMs"] = ms(t2 - t0)
            animMount["ops"] = s.opCount
            animMount["transactionsDropped"] = dropped
        }
        if (launching) { NNRootTheme.settle(); finishLaunch(s, islands.size, t0, t1, up0, ap0) } // its scripts ran
        dev.nextnative.app.NNScreenMarks.update(s.screen) // (bench launches: a screen mark waiting for its islands)
    }

    /** Inside mountPending's mount calls: islandHeld leaves the kept boundaries to its end (syncSuspense). */
    private var mounting = false

    /** The kept server boundaries of `s` whose islands wait show their fallback, the others their content
     *  (dom/NNSuspense): after a mount pass (a re-render's new placeholders adopted the waiting islands), and after the
     *  call in which an island stopped waiting (its content committed) or began outside a mount. iOS:
     *  NNIslandsRuntime.syncSuspense. nn-core. */
    private fun syncSuspense(s: NNIslandScreen, flush: Boolean) {
        val boundaries = s.suspended.mapNotNull { at -> s.element(at)?.let { NNSuspense.boundary(it) } }
            .filter { s.document.element(it.id) === it }
        if (!flush && s.stashedFallbacks.isNotEmpty()) { // (after a mount pass or a patch: `stashFallbacks`)
            val stashed = ArrayList(s.stashedFallbacks)
            s.stashedFallbacks.clear()
            for ((ids, holder) in stashed) {
                val b = boundaries.firstOrNull { b -> ids.any { at -> s.element(at)?.let { NNSuspense.boundary(it) } === b } }
                if (b != null) s.screen.adoptFallback(holder, b) else s.screen.freeFallback(holder)
            }
        }
        if (!s.screen.showFallbacks(boundaries) || !flush) return
        val b = batch
        if (b == null) s.document.flush() else if (!b.contains(s)) b.add(s)
    }

    /** A patched re-render (NNScreen.renderPatch) showed the boundaries' content to compare it: their fallbacks again. nn-core. */
    fun syncSuspense(screen: NNScreen) { session(screen)?.let { syncSuspense(it, flush = false) } }

    /** Before a patched re-render of `root` (NNScreen.renderPatch): the shown fallbacks of the boundaries under it go out
     *  of the tree, their islands mounted, for `syncSuspense` to show again (iOS: NNIslandsRuntime willReplace). Returns
     *  whether one went. nn-core. */
    fun stashFallbacks(screen: NNScreen, root: NNElement): Boolean {
        val s = session(screen) ?: return false
        val taken = HashMap<NNElement, HashSet<Int>>()
        for (at in s.suspended) {
            val b = s.element(at)?.let { NNSuspense.boundary(it) } ?: continue
            if (b.closest { it === root } == null) continue
            taken[b]?.let { it.add(at); continue }
            val holder = screen.takeFallback(b) ?: continue
            val ids = hashSetOf(at)
            taken[b] = ids
            s.stashedFallbacks.add(ids to holder)
        }
        return taken.isNotEmpty()
    }

    /** Whether island `at`'s first-render wait goes to its kept boundary (dom/NNSuspense): one new in the navigation
     *  that rendered it; else (none, or one in a layout shared with the page navigated from) it holds the page. nn-core. */
    private fun suspendsToBoundary(s: NNIslandScreen, at: Int): Boolean {
        val b = s.element(at)?.let { NNSuspense.boundary(it) } ?: return false
        return NNSuspense.isNew(b, s.screen.suspenseFrom)
    }

    /** A kept boundary's fallback went (NNScreen.showFallbacks): its islands unmount. nn-core. */
    fun freeIslands(screen: NNScreen, islands: List<NNElement>) {
        val s = session(screen) ?: return
        val top = islands.filter { NNIslandScreen.isTopLevel(it) }
        if (top.isEmpty()) return
        top.forEach { s.parkOne(it) }
        NNCore.post { unmountParked(s) }
    }

    private fun unmountParked(s: NNIslandScreen) {
        for (m in s.takeParked()) callJS("__nnUnmountIsland", m.handle.toDouble())
    }

    /** The screen shows other parallel slot content under the same route (NNScreen.render of a modal screen): the route
     *  state goes to JS again, so next/navigation's slot segment hooks ask again (iOS NNIslandsRuntime.slotsChanged). nn-core. */
    fun slotsChanged(screen: NNScreen) {
        val s = session(screen) ?: return
        if (routeScreen === s) routeSent = null
        setRoute(s)
    }

    // ---- route segments (NNNavigator.pushSegment, SPEC §10.4; iOS NNIslandsRuntime didPark / didRestore / willFree) --

    /** The islands under `root` (a segment a navigation is about to take out for going back) keep `route`, not the
     *  screen's next one (`__nnFreezeRoute`, before the screen's route moves); `route` null: they follow the screen's
     *  again (back in the document). nn-core. */
    fun freezeSegment(screen: NNScreen, root: NNElement, route: String?) {
        val s = session(screen) ?: return
        if (engine == null) return
        val keys = s.frozenKeys(root)
        if (keys.isEmpty()) return
        callJS("__nnFreezeRoute", NNJSONWriter.write(keys), route?.let { routeState(s, it) })
    }

    /** The effects of the islands under `root`, a segment the user left, clean up until it is shown again
     *  (`freezeSegment` with no route): islands.js `__nnParkIslands`, Next's hidden <Activity>. nn-core. */
    fun parkSegment(screen: NNScreen, root: NNElement) {
        val keys = session(screen)?.frozenKeys(root) ?: return
        if (engine != null && keys.isNotEmpty()) callJS("__nnParkIslands", NNJSONWriter.write(keys))
    }

    /** A screen out of sight (covered by another page, in another tab, kept for forward), from the first segment it does
     *  not share with the page shown (`depth`); null: it is shown again. nn-core. */
    fun parkScreen(screen: NNScreen, depth: Int?) {
        val s = session(screen) ?: return
        s.parkedDepth = depth
        if (depth == null) { setRoute(s); routeSent = null } // (its effects see its route; sent again when the navigation's end tells)
        if (engine != null) callJS("__nnParkScreen", s.id.toDouble(), depth?.toDouble())
    }

    /** Pages passed over on the way to another one (`history.go(-2)`) run no effect: what `passing` parks and shows again
     *  changes in one commit at its end. nn-core. */
    inline fun passing(block: () -> Unit) {
        holdRoute(true)
        try { block() } finally { holdRoute(false) }
    }
    fun holdRoute(on: Boolean) { if (engine != null) callJS("__nnHoldRoute", on) }
    /** The page's scroll offset before a parked page is put back (NNScreen.restoreSegment), null once it is: the effects
     *  of the page shown read it, then the page's own (route.js `__nnLeftScroll`; Chrome's order on back). nn-core. */
    fun leftScroll(y: Float?) { if (engine != null) callJS("__nnLeftScroll", 0.0, y?.toDouble()) }

    /** `old` is about to leave the document: parked for going back (its islands stay mounted, NNIslandScreen.parkSegment;
     *  still in place, so the island whose server children hold it keeps describing it; `effects`: theirs clean up, not
     *  under a back gesture that may be cancelled) or freed (its top-level islands unmount; nested ones go when their
     *  island is described again, `segmentEntered`). nn-core. */
    fun segmentLeaving(screen: NNScreen, old: NNElement, park: Boolean, effects: Boolean = park) {
        val s = session(screen) ?: return
        if (effects) parkSegment(screen, old)
        if (park) s.parkSegment(old)
        else for (h in s.unmountSegment(old)) if (engine != null) callJS("__nnUnmountIsland", h.toDouble())
    }

    /** `added` took a segment's place at `parent`: its islands mount, as islands of the island whose server children hold
     *  it (portals: that island is described again, iOS serverChildrenChangedIn) or as top-level ones. nn-core. */
    fun segmentEntered(screen: NNScreen, parent: NNElement, added: NNElement) {
        val s = session(screen) ?: return
        val owner = s.owningIsland(parent)
        if (owner != null) {
            // A retained client layout mounts nested children synchronously.
            if (!NNNavigator.passing) setRoute(s, recheck = true)
            describeAgain(s, owner)
            return
        }
        val top = NNIslandScreen.islands(added).filter { NNIslandScreen.isTopLevel(it) }
        if (top.isNotEmpty()) addIslands(screen, top) else bootServerDocument(screen)
    }

    /** A parked segment is in the document again (going back, at `parent`): its islands follow the screen's route (sent
     *  first: they render once, on the route they are shown for) and any it never mounted mount now. nn-core. */
    fun segmentRestored(screen: NNScreen, parent: NNElement, root: NNElement, follow: Boolean = true) {
        val s = session(screen) ?: return
        if (follow) { setRoute(s); freezeSegment(screen, root, null) } // (a back gesture's preview: still on its route)
        val waiting = s.unparkSegment(root)
        val owner = s.owningIsland(parent)
        if (owner != null) { describeAgain(s, owner); return }
        if (waiting.isNotEmpty()) addIslands(screen, waiting) else if (follow) bootServerDocument(screen)
    }

    /** A parked segment the screen will never show again goes: its islands unmount (and the island whose server
     *  children it was parked from stops describing them). nn-core. */
    fun segmentFreed(screen: NNScreen, root: NNElement) {
        val s = session(screen) ?: return
        val owner = s.ownerOfParked(root)
        for (h in s.unmountSegment(root)) if (engine != null) callJS("__nnUnmountIsland", h.toDouble())
        owner?.let { describeAgain(s, it) }
    }

    /** A segment swapped inside `owner`'s server children: the island renders its new children (and their islands,
     *  portals of it), the ones described before keeping their state (iOS serverChildrenChangedIn). nn-core. */
    private fun describeAgain(s: NNIslandScreen, owner: NNElement) {
        if (engine == null) return
        val (handle, props) = s.refreshedProps(owner) ?: return
        callJS("__nnUpdateIsland", handle.toDouble(), NNJSONWriter.write(props))
        s.document.flush()
    }

    private fun setRoute(s: NNIslandScreen, recheck: Boolean = false) {
        if (engine == null) return
        // the same screen can show another route (dev: `navigate` and redirects render in place), or learn its params
        val table = dev.nextnative.nav.NNRoutes.of(s.screen.bundle.manifest)
        // the tab whose stack the screen is in (app tab mechanics; known once the screen rendered its bar: the islands'
        // mount sends the state again): next-native/tab-bar's islands parts highlight it (iOS NNRouter's `tab`)
        val tab = if (s.screen.tabs != null) NNNavigator.shownTab else null
        val key = s.screen.route + "\u0000" + table.proxy.version + "\u0000" + tab
        val same = routeScreen === s && routeSent == key
        if (same && !recheck) return
        val state = routeState(s, s.screen.route, tab)
        if (s.screen.ahead) { callJS("__nnSetRoute", state, s.id.toDouble(), false, true); return } // (not the page shown)
        if (same && state == routeStateSent) return
        routeScreen = s
        routeSent = key
        routeStateSent = state
        callJS("__nnSetRoute", state, s.id.toDouble())
    }

    /** next/navigation's route state for `route` shown in `s`'s screen (JSON). */
    private fun routeState(s: NNIslandScreen, url: String, tab: String? = if (s.screen.tabs != null) NNNavigator.shownTab else null): String {
        val table = dev.nextnative.nav.NNRoutes.of(s.screen.bundle.manifest)
        // what next/navigation's hooks report (iOS NNRouter.navigationState): the route table's params and segments for
        // the route, after the proxy rewrites learned from the server (`/polls` → `/[locale]/polls`, locale `en`)
        val route = url.split('?', limit = 2)
        val match = table.match(url)
        // a modal screen: the `children` chain is still the page under it (the slot shows the intercepting route)
        var segments = s.screen.modalUnder?.let { table.match(it)?.segments } ?: match?.segments ?: emptyList<String>()
        var params: Map<String, Any> = match?.params ?: emptyMap()
        // an interception outside a slot: the interception route's tree (next-conformance-2)
        s.screen.inPlaceInterception?.segments?.let { dev.nextnative.nav.NNIntercepts.hookState(it).let { (p, v) -> params = p; segments = v } }
        // useParams() also reports the params of what the screen's other parallel slots show (Next's getSelectedParams)
        s.screen.payload?.tree?.let { tree -> dev.nextnative.nav.NNIntercepts.slotParams(tree).let { if (it.isNotEmpty()) params = params + it } }
        // the screen's same-document entries when it has several (segment entries: their islands mount on this route
        // before the "route" event brings them; web/location.js counts them in history.length), or one with a fragment
        // (a deep link's `#…` at launch: no "route" event brings it)
        val d = s.screen.documents.takeIf { (it.urls.size > 1 || '#' in it.url) && it.routes.getOrNull(it.index)?.substringBefore('#') == url.substringBefore('#') }
        val state = mutableMapOf<String, Any?>("pathname" to dev.nextnative.nav.NNBasePath.pathname(route[0]), "search" to if (route.size > 1) "?" + route[1] else "",
            "params" to params, "segments" to segments, "screen" to s.id.toDouble(), "tab" to tab)
        if (d != null) { state["urls"] = d.urls; state["index"] = d.index.toDouble() }
        // A cold launch can first mount a client layout borrowed from another page.
        // Its slot hooks must read the real tree when it arrives, even for static
        // segments (no change to pathname or params). JS memoizes by route object.
        if (table.slotHosts != null && s.screen.source == "loading") state["pendingSlots"] = true
        return NNJSONWriter.write(state)
    }

    // ---- engine -----------------------------------------------------------------------------------------------------

    /** Creates the engine, evaluates the bundle and preloads `screen`'s client modules (nn-core, synchronously). */
    private fun startEngine(screen: NNScreen, shown: NNScreen? = null) {
        val b = bundle ?: screen.bundle
        val entry = b.manifest["islands"] as? String ?: run { startFailed = true; return }
        val t0 = SystemClock.elapsedRealtimeNanos()
        // debuggable builds: the engine's thread checks fail loudly (bridge-thread-audit)
        NNThreads.checking = (context?.applicationInfo?.flags ?: 0) and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
        timings["jsStart"] = NNBenchMarker.msSinceProcessStart()
        val e = NNJSEngine.create(b.assets, b.root, this, jit = jit) ?: run {
            Log.w(TAG, "no JavaScript engine: client components keep their server children")
            startFailed = true
            return
        }
        val t1 = SystemClock.elapsedRealtimeNanos()
        timings["engine"] = NNJSEngine.engineName
        if (jit) timings["jit"] = true
        timings["createMs"] = ms(t1 - t0)
        engine = e
        if (inspect) NNInspector.start(e)
        // (an answer the old runtime's bridge still gets after a restart, a dev reload or an adopted update, is dropped:
        // the new runtime's callback ids start again at 1, iOS: the engine it holds weakly)
        web = NNWebBridge(context, b) { name, args ->
            // Share layout within one delivery. Geometry reads still flush preceding commits.
            if (engine !== e) null
            else if (name == "__nnWebFrame" || name == "__nnWebFetchData" || name == "__nnWebSocket" ||
                name == "__nnWebEvent" && (args.firstOrNull() == "layout" || args.firstOrNull() == "scroll"))
                batched { callJS(name, *args) }
            else callJS(name, *args)
        }
        try {
            // built-ins the engine lacks (Hermes: change-array-by-copy & co.) and the Intl bridge (Hermes: the
            // constructors it lacks), both lazy or tiny; then the adapters for natives taking arrays
            timings["polyfills"] = e.boot(intl = false)
            timings["intl"] = e.boot(intl = true)
            e.call("eval", NNWebBridge.BOOT)
            val startupRoute = if (b.manifest["instrumentation"] == true) {
                session(shown ?: topScreen() ?: screen)?.let { routeState(it, it.screen.route) }
            } else null
            e.call("eval", dev.nextnative.app.NNRuntime.nativeBoot(modules.names, b, startupRoute)) // hasNative(), the deployment's data (SPEC §15)
            val t2 = SystemClock.elapsedRealtimeNanos()
            evalBundle(e, b, entry)
            val t3 = SystemClock.elapsedRealtimeNanos()
            timings["intlMs"] = ms(t2 - t1)
            timings["evalMs"] = ms(t3 - t2)
            val modules = screen.payload?.clientModules?.mapNotNull { ref -> if (ref.builtin == null) ref.modulePath ?: ref.id else null } ?: emptyList()
            e.call("__nnPreload", NNJSONWriter.write(modules))
            timings["preloadMs"] = ms(SystemClock.elapsedRealtimeNanos() - t3)
        } catch (x: NNJSException) {
            Log.e(TAG, "islands bundle failed: ${x.message}")
            timings["error"] = x.message
        }
        timings["jsReady"] = NNBenchMarker.msSinceProcessStart()
    }

    /** The bundle's islands.js: the engine's bytecode or source from the APK's assets, the file of a downloaded (dev)
     *  bundle, or a deployment's (SPEC §15): the APK's copy of the same blob (its bytecode) or the verified blob's
     *  source, and its chunks the same way (`resolver`). */
    private fun evalBundle(e: NNJSEngine, bundle: NNBundle, entry: String) {
        if (bundle.store != null) {
            e.resolver = { path -> bundle.file(path)?.let { ref -> ref.embeddedPath?.let { "asset:$it" } ?: ref.file?.let { "file:${it.path}" } } }
            val ref = bundle.file(entry) ?: throw NNJSException("next-native: the deployment's islands.js is missing or damaged")
            val asset = ref.embeddedPath
            if (asset != null) e.evalAsset(asset) else e.evalFile(ref.file!!.path, "next-native://$entry")
            return
        }
        // a dev bundle's file as it is: the companion's Hermes bytecode (dev/islands-bytecode.ts) or source
        if (bundle.dir == null) e.evalAsset(entry) else e.evalFile(java.io.File(bundle.dir, entry).path, "next-native://$entry")
    }

    private fun finishLaunch(s: NNIslandScreen, count: Int, t0: Long, t1: Long, up0: Long, ap0: Long) {
        launchDone = true
        val e = engine ?: return
        timings["mountMs"] = ms(t1 - t0)
        timings["mountJsMs"] = ms(t1 - t0 - (e.upcallNanos - up0))
        timings["applyMs"] = ms(applyNanos - ap0)
        timings["ops"] = s.opCount
        timings["flushMs"] = ms(SystemClock.elapsedRealtimeNanos() - t1)
        timings["islands"] = count
        if (NNLaunchSnapshot.shown > 0) timings["snapshotIslands"] = NNLaunchSnapshot.shown
        s.screen.afterApplied(Runnable {
            launchHold = LaunchFrameHold.SETTLED // (main: the first frame draws with them)
            Choreographer.getInstance().postFrameCallback {
                val ready = if (dev.nextnative.app.NNLaunch.bench) NNBenchMarker.markIslandsReady("home") else NNBenchMarker.msSinceProcessStart()
                timings["islandsReady"] = ready
                dev.nextnative.web.NNWebShell.settle(NNNavigator.activity) // web islands' pages and the warm: off the launch path
                NNCore.postDelayed({ keepLaunchRender() }, 5000) // launchSnapshot (js/NNLaunchSnapshot); also at onStop
                timings["contentReady"] = NNLaunch.markValue("contentReady")
                NNCore.post {
                    report()
                    bench?.let { NNJSBench.run(it, this) }
                    if (probe) engine?.let { NNJSProbe.run(it) }
                }
            }
        })
    }

    /** Writes a diagnostics file into the app's external files dir (`adb shell cat /sdcard/Android/data/<pkg>/files/…`):
     *  logcat cuts lines at about 4 KB. */
    fun writeFile(name: String, text: String) {
        try {
            val dir = context?.getExternalFilesDir(null) ?: context?.filesDir ?: return
            java.io.File(dir, name).writeText(text)
        } catch (e: Exception) {
            Log.w(TAG, "cannot write $name: $e")
        }
    }

    private fun report() {
        val e = engine ?: return
        timings["heap"] = JSONObject(e.stats())
        Log.i("NNJS", JSONObject(timings as Map<*, *>).toString())
    }

    /** A global JS function, errors logged (nn-core). */
    fun callJS(name: String, vararg args: Any?): Any? = try {
        engine?.call(name, *args)
    } catch (x: NNJSException) {
        Log.e(TAG, "$name: ${x.message}")
        onLog?.invoke(3, "[uncaught] ${x.message}")
        null
    }

    // ---- NNJSHost (nn-core) ------------------------------------------------------------------------------------

    var applyNanos = 0L
        private set

    /** console.log / info / debug reach logcat in debuggable builds, or after `adb shell setprop log.tag.next-native-js
     *  DEBUG` (`next-native preview`); a release build logs only warn / error, as an app or SDK may log a token: the
     *  browser keeps console output in its devtools (security-review F4; iOS: <private> in release). Web islands' console
     *  takes the same check (NNWebIslandView). */
    internal val verbose get() =
        (context?.applicationInfo?.flags ?: 0) and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0 || Log.isLoggable(TAG, Log.DEBUG)

    override fun log(level: Int, message: String) {
        onLog?.invoke(level, message)
        when (level) {
            3 -> { lastError = message; Log.e(TAG, message) }
            2 -> Log.w(TAG, message)
            else -> if (verbose) Log.println(if (level == 4) Log.DEBUG else Log.INFO, TAG, message)
        }
    }

    override fun commit(ops: ByteArray, root: Int) {
        val s = screens.firstOrNull { it.id == root } ?: return
        val t0 = SystemClock.elapsedRealtimeNanos()
        val needsLayout = s.applyCommit(ops, allowSkip = !holdFlush && batch.isNullOrEmpty())
        applyNanos += SystemClock.elapsedRealtimeNanos() - t0
        if (!needsLayout) return
        if (!launchDone && s === launchScreen && launchHold == LaunchFrameHold.STARTING) launchHold = LaunchFrameHold.COMMITTED
        val b = batch
        when {
            holdFlush -> {}
            b == null -> s.document.flush()
            else -> {
                s.document.commitPending = true // laid out at the batch's end, or by a geometry read before it (flushForRead)
                if (!b.contains(s)) b.add(s)
            }
        }
    }

    /** `block`'s commits are laid out once at its end, as a browser lays out once per frame after its rAF callbacks (a
     *  geometry read lays out before: NNDocument.flushForRead). A frame of base-ui-docs' /menu ran ~170 callbacks that
     *  each committed and each laid out the whole page: 3 s of nn-core, every web island's height waiting
     *  behind it. iOS: NNIslandsRuntime.batched (lockstep). nn-core. */
    fun <T> batched(live: Boolean = NNCore.inStream, block: () -> T): T {
        if (batch != null) return block()
        val dirty = ArrayList<NNIslandScreen>()
        batch = dirty
        try { return block() } finally {
            batch = null
            if (!holdFlush) for (d in dirty) d.document.finishFrame(live = live)
        }
    }

    private var savedSchedule: ((Runnable) -> Unit)? = null

    /** The bench ends: flushes are scheduled again (what it rendered stays unlaid-out). */
    fun releaseFlush() {
        holdFlush = false
        savedSchedule?.let { launchScreen?.document?.schedule = it }
        savedSchedule = null
    }

    /** A navigation JS asked for inside a transition (`nav`: its id) went to the navigator, which ends it (nn-core). */
    private fun navigationStarted(nav: Any?) {
        val id = (nav as? Number)?.toInt() ?: return
        if (id > 0) NNNavigator.navigationStarted(id)
    }

    /** A tap on a server-rendered link of `screen` (nn-core): the islands mounted inside it hear that its navigation
     *  started (useLinkStatus is pending until the navigator ends it: shims/next-link.js); its id, 0 when none listens. */
    /** glimm's <InterceptLinks> (shims/glimm.js) takes a link's navigation (`{href, replace, scroll}`) as a sweep: true
     *  when it did (it navigates from JS once its band covers the screen). nn-core. */
    fun glimmLink(json: String): Boolean = engine != null && callJS("__nnGlimmLink", json) == true

    fun linkNavigation(link: NNElement, screen: NNScreen): Int {
        val keys = session(screen)?.keysInside(link)?.takeIf { it.isNotEmpty() } ?: return 0
        return (callJS("__nnLinkNavigation", NNJSONWriter.write(keys)) as? Number)?.toInt() ?: 0
    }

    /** A fresh push showed `screen` again, a page the back/forward cache kept (its islands keep their state): their
     *  router.bfcacheId is new, as Next gives a pushed segment a new id (back / forward keep it). Any thread. */
    /** A segment Next's back/forward cache kept shown again by a fresh navigation: its islands get new bfcacheIds
     *  (the layouts' keep theirs). nn-core. */
    fun renewSegment(screen: NNScreen, root: NNElement) {
        val keys = session(screen)?.keysInside(root)?.takeIf { it.isNotEmpty() } ?: return
        if (engine != null) callJS("__nnRenewBfcache", NNJSONWriter.write(keys))
    }

    fun renewBfcache(screen: NNScreen) = NNCore.post {
        val keys = session(screen)?.handles()?.takeIf { it.isNotEmpty() } ?: return@post
        callJS("__nnRenewBfcache", NNJSONWriter.write(keys))
    }

    /** A redirect thrown at `el` (a Server Action's, redirect() in a render; a server-rendered form's action) is caught by
     *  Next's RedirectBoundary of the segment `el` is in, which renders that segment anew with the navigation: once the
     *  navigation ended, the segment's islands start over (but the one JS restarted, `except`: its placeholder's id) and
     *  its server-rendered fields have their defaults. Nothing for an element of a page parked for going back, or a
     *  segment the navigation left. iOS: NNIslandsRuntime.remountSegment. nn-core. */
    fun remountSegment(el: NNElement, screen: NNScreen, except: Int = 0) {
        val boundary = screen.redirectBoundary(el) ?: return
        NNNavigator.whenSettled {
            NNCore.post {
                val root = if (screen.isDetached) null else boundary()
                if (root != null) {
                    dev.nextnative.forms.NNForms.resetServerFields(root, screen.document)
                    val keys = session(screen)?.frozenKeys(root)
                    if (engine != null && !keys.isNullOrEmpty()) callJS("__nnRemount", NNJSONWriter.write(keys), except.toDouble())
                }
            }
        }
    }

    /** The prefetch cache was invalidated (NNPrefetch.invalidate): router.prefetch's `onInvalidate` callbacks run once. */
    fun prefetchInvalidated() = NNCore.post { if (engine != null) callJS("__nnPrefetchInvalidated") }

    /** Ends next/navigation's navigations up to `id` in JS: their transitions stop pending (isPending). Any thread. */
    fun navigationDone(id: Int) = NNCore.post { if (engine != null) callJS("__nnNavigationDone", id.toDouble()) }

    override fun nn(name: String, args: Array<Any?>): Any? {
        // A form operation can write native state without a React commit. Only carry a
        // measurement past known reads in the same synchronous frame.
        val dirty = batch
        if (!dirty.isNullOrEmpty()) {
            val op = if (name == "formOp") args.firstOrNull() else null
            when (op) {
                "rect", "rects", "sizes", "style", "customProperty" -> Unit
                else -> dirty.forEach { it.document.invalidateMeasuredFrame() }
            }
        }
        val screen = currentScreen?.screen
        when (name) {
            "navigate" -> {
                val url = args.getOrNull(0) as? String ?: return null
                val options = (args.getOrNull(1) as? String)?.let { try { NNJSON.asObject(NNJSON.parse(it)) } catch (e: Exception) { null } }
                // Link's transitionTypes, router.push's option (render/NNViewTransition)
                dev.nextnative.render.NNViewTransition.pendingTypes = (options?.get("transitionTypes") as? List<*>)?.filterIsInstance<String>()
                // (`screen`: the screen root of the island that called: a page's own call commits it first, NNNavigator.open)
                val caller = (options?.get("screen") as? Number)?.toInt()?.let { id -> screens.firstOrNull { it.id == id } }
                // (and the segment swap that ran before the call: React rendered that page, unless an island of it other
                // than the caller still waits outside every Suspense boundary)
                val ran = caller?.screen?.let { s -> s.ranSwap?.takeIf { s.heldIslands.isEmpty() || caller.rootId(options["island"]) in s.heldIslands } }
                // from an event's handler (a client Link's click): its link's data-native-presentation, as a server link's
                // (its own navigation only: a push from a handler inside it to another path is a bare push, NNNavigator.leadsTo)
                activeElement?.takeIf { activeScreen?.screen === screen }?.closest { it.tag == "a" }?.takeIf { NNNavigator.leadsTo(it, url, screen) }?.let {
                    NNNavigator.pendingPresentation = dev.nextnative.nav.NNRoutePresentation.ofLink(it.props).takeIf { p -> p.first }
                }
                NNNavigator.navigate(screen, url, replace = options?.get("replace") == true, kind = NNNavigator.SameDocument.NEXT, caller = caller?.screen, callerSwap = ran,
                    scroll = options?.get("scroll") != false, gesture = options?.get("gesture") == true) // Next's router (`scroll: false` keeps the offset; router.experimental_gesturePush)
                navigationStarted(options?.get("nav"))
            }
            "openURL" -> (args.getOrNull(0) as? String)?.let { NNNavigator.openExternal(it) }
            "back" -> { main.post { NNNavigator.back(system = false) }; navigationStarted(args.getOrNull(0)) } // (history.back(): no overlay closes)
            "refresh" -> screen?.let { main.post { NNNavigator.routerRefresh(it) } } // (after the navigations posted before it)
            "forward" -> { main.post { NNNavigator.forwardGuarded() }; navigationStarted(args.getOrNull(0)) } // the page's next same-document entry, else the page a back left
            // an island's first render waits outside every Suspense boundary (args[1]), or no longer does (islands.js):
            // args[0] its placeholder id, args[2] its screen (React root)
            "islandHeld" -> {
                val s = screens.firstOrNull { it.id == (args.getOrNull(2) as? Number)?.toInt() } ?: return null
                val at = (args.getOrNull(0) as? Number)?.toInt() ?: return null
                // under a kept server boundary (dom/NNSuspense) it does not hold its page: the boundary shows its
                // fallback while it waits, as React's does on the web
                val waits = args.getOrNull(1) == true
                if (at in s.suspended || waits && suspendsToBoundary(s, at)) {
                    if (waits) s.suspended.add(at) else s.suspended.remove(at)
                    if (!mounting) NNCore.post { syncSuspense(s, flush = true) }
                    return null
                }
                val changed = if (args.getOrNull(1) == true) s.screen.heldIslands.add(at) else s.screen.heldIslands.remove(at)
                if (changed) NNNavigator.holdsChanged(s.screen)
            }
            "reset" -> screen?.let { sc -> NNCore.post { (sc.beforeError ?: sc.payload)?.let { sc.render(it, patch = false) } } } // error.tsx reset(): render again
            // a client component threw while rendering or in an effect (its island's boundary, islands.js): the
            // error.tsx above it shows after this commit; the answer (is there one?) tells the dev shell it was handled.
            // args[3]: the island's screen (its React root, as commit's), else the current one; `at` is its id in JS,
            // an alias of the new placeholder once a re-render adopted it (NNIslandScreen.element)
            "islandError" -> {
                val root = (args.getOrNull(3) as? Number)?.toInt()
                val s = screens.firstOrNull { it.id == root } ?: currentScreen ?: return false
                val at = (args.getOrNull(0) as? Number)?.toInt() ?: return false
                val digest = (args.getOrNull(2) as? String)?.ifEmpty { null }
                val global = args.getOrNull(4) == true // without an error.tsx: global-error.js (islands.js segmentError)
                NNCore.post { s.element(at)?.let { s.screen.showClientError(it, args.getOrNull(1) as? String ?: "", digest, global) } }
                return s.screen.errorSegment(s.element(at), digest) != null
            }
            // what the segments between island args[0] and island args[1] (an app's own error boundary renders in it)
            // take from it (islands.js boundaryFor); args[2]: the screen, as islandError's
            "boundariesBetween" -> {
                val root = (args.getOrNull(2) as? Number)?.toInt()
                val s = screens.firstOrNull { it.id == root } ?: currentScreen ?: return ""
                val at = (args.getOrNull(0) as? Number)?.toInt() ?: return ""
                val above = (args.getOrNull(1) as? Number)?.toInt()
                return s.screen.boundariesBetween(s.element(at), above?.let { s.element(it) })
            }
            // island args[0] (its placeholder's id) of screen args[1] caught a redirect (islands.js `redirected`): its
            // segment renders anew, as Next's RedirectBoundary's
            "remountSegment" -> {
                val s = screens.firstOrNull { it.id == (args.getOrNull(1) as? Number)?.toInt() } ?: return null
                val at = (args.getOrNull(0) as? Number)?.toInt() ?: return null
                s.element(at)?.let { remountSegment(it, s.screen, at) }
            }
            // dev: a client module the loaded islands lack ("" = hold its island, else why: dev/NNDevClient.missingModule)
            "missingModule" -> return dev.nextnative.app.NNDevHooks.missingModule?.invoke(args.getOrNull(0) as? String ?: "")
            "prefetch" -> { // router.prefetch(href, {kind}): "full" (16.5: "prefetch", "navigation") asks for the per-link prefetch;
                // a third `true`: a web island's next/link in view (webview/next-link.js), a link as any other
                val href = args.getOrNull(0) as? String
                if (screen != null && href != null) NNNavigator.prefetch(screen, href, dev.nextnative.app.NNPrefetch.Kind.of(args.getOrNull(1) as? String), urgent = true,
                    link = args.getOrNull(2) == true)
            }
            "webReply" -> { // a web island's function prop answered (web-proxy.js `call`; web/NNWebIsland)
                val id = (args.getOrNull(0) as? Double)?.toInt() ?: return null
                lookup(id)?.first?.web?.reply((args.getOrNull(1) as? Double)?.toInt() ?: 0, args.getOrNull(2) == true, args.getOrNull(3) as? String ?: "null")
            }
            "formOp" -> return NNFormsBridge.formOp(args.getOrNull(0) as? String ?: "", (args.getOrNull(1) as? Double)?.toInt() ?: 0,
                args.getOrNull(2) as? String ?: "")
            "callServer" -> {
                val callId = args.getOrNull(0) as? Double ?: return null
                val owner = engine
                NNServerActions.call(screen, args.getOrNull(1) as? String ?: "{}") { ok, json -> if (engine === owner) callJS("__nnServerDone", callId, ok, json) }
            }
            else -> Log.i(TAG, "__nn.$name is not handled on Android")
        }
        return null
    }

    override fun web(name: String, args: Array<Any?>): Any? = web?.call(name, args)

    override fun callModule(args: Array<Any?>) {
        val module = args.getOrNull(0) as? String ?: return
        val method = args.getOrNull(1) as? String ?: return
        val json = args.getOrNull(2) as? String ?: "[]"
        val callback = args.getOrNull(3) as? Double ?: return
        val owner = engine
        main.post {
            modules.call(module, method, json) { ok, result -> NNCore.post { if (engine === owner) callJS("__nnResolve", callback, ok, result) } }
        }
    }

    override fun callModuleSync(args: Array<Any?>): Any? {
        val module = args.getOrNull(0) as? String ?: ""
        val method = args.getOrNull(1) as? String ?: ""
        return try {
            modules.callSync(module, method, args.getOrNull(2) as? String ?: "[]")
        } catch (e: NNModuleError) {
            throw NNJSError(e.code, "$module.$method: ${e.message}")
        }
    }

    override fun unhandledRejection(error: String) {
        lastRejection = error
        // Hermes's text is the reason and its stack, which starts with the same "Name: message" line: once is enough
        val lines = error.lines()
        onLog?.invoke(3, "[unhandled rejection] " + if (lines.size > 1 && lines[0] == lines[1]) lines.drop(1).joinToString("\n") else error)
        Log.e(TAG, "unhandled promise rejection: $error")
    }

    private fun ms(nanos: Long): Double = Math.round(nanos / 1e4) / 100.0

    /** What native modules see of the app (main thread). */
    private object ModuleContext : NNModuleContext {
        override val context: Context get() = NNIslands.context ?: throw IllegalStateException("no context")
        override val activity get() = NNNavigator.activity
        override fun startForResult(intent: Intent, done: (Int, Intent?) -> Unit): Boolean = NNActivityResults.start(intent, done)
        override fun requestPermissions(permissions: Array<String>, done: (Map<String, Boolean>) -> Unit) = dev.nextnative.app.NNPermissions.request(permissions, done)
    }
}

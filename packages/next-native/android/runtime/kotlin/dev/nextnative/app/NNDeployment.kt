// OTA by deployment, the app's side (SPEC §15, §6), the twin of
// ios/Runtime/App/NNDeployment.swift: which deployment the app runs, when it adopts a new one, and how its requests are
// pinned. The files and the rules are ota/NNDeploymentStore.kt (pure, JVM-tested over the shared vectors).
//
//   cold launch    the state is read before the first frame on nn-core (no network): a new binary starts from its
//                  embedded deployment, a deployment with a recorded crash while armed (its first render or 2 s after its
//                  first frame or a switch) is reverted (twice: not adopted again until the server moves on), a prepared
//                  (pending) one is adopted now, and a deployment whose files are not all on the device (a damaged initial
//                  shell included) gives way to the last complete one; the crash guard is armed before the first render
//                  of a deployment adopted over the air; the first frame shows the current deployment's initial shell,
//                  its holes filled from the server
//   first frame    the latest check: the route tree of the page shown, unpinned, with the app's cookies (~0.3 KB). Another
//                  key → prepare it (manifest, missing blobs, initial shell, the dry run) on one serial executor; done
//                  before the user's first input, with nothing presented, within 2 s → switch in place, else pending
//   resume         after more than `updates.resumeMinutes` (30) in the background (SystemClock.elapsedRealtime: it runs
//                  while the device sleeps): a pending deployment is adopted before the first input, then the same check
//   in a session   nothing changes by itself: requests are pinned to the current deployment (`x-deployment-id`, the
//                  `__vdpl` cookie) where the host can pin (a deploymentId); a payload another deployment rendered (no
//                  pinning, a pin past its max age) is never rendered and a Server Action the server does not know fails
//                  as on the web: that deployment is prepared and pending (`answered`, `actionNotFound`), and the user is
//                  asked ("A new version is available", Reload: `reload`). The web makes a hard navigation here.
//                  A tap or Server Action that needs the server while it no longer serves the session's deployment (G2 /
//                  G1, decided 2026-12-01): the tapped page opens from the new deployment when nothing holds input, else
//                  "Update to continue"; a deployment that sets `updates.requiredBefore` past the running one's `builtAt`
//                  switches at a safe point, else one "Update required" card.
// The app may draw any of this itself and defer it (`next-native/updates`, NNUpdatesModule below: contract §1.2 of
//): one reconcile (`changed`) shows or removes each built-in UI from the state.
// Every automatic switch in place goes through one predicate, `NNDeploymentPolicy.safePoint` (`switchNow`): the launch
// or resume window before the first input with nothing presented; the only other switch in place is the user's Reload.
// State lives on main; the store's work runs on `queue` (one thread with Flight's 16 MB stack), the launch's on nn-core.
//
// Android has no prewarmed or scene-less launches of this shell (no services, receivers or providers of its own besides
// the FileProvider its own activity shares through), so the crash guard arms at the launch's first render, on nn-core,
// whatever started the process; iOS arms when the foreground scene connects.

package dev.nextnative.app

import android.app.Activity
import android.content.Context
import android.content.res.AssetManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import dev.nextnative.flight.Flight
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.nav.NNPrefetchProtocol
import dev.nextnative.nav.NNRoutes
import dev.nextnative.ota.NNStartupFailure
import dev.nextnative.ota.NNDeploymentPolicy
import dev.nextnative.ota.NNDeploymentState
import dev.nextnative.ota.NNEmbeddedFiles
import dev.nextnative.ota.NNOTASigning
import dev.nextnative.ota.NNOTAStore
import dev.nextnative.ota.NNUpdates
import dev.nextnative.render.NNControlView
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

object NNDeployments {
    private const val TAG = "next-native"

    /** Which deployment answers (the latest check): its key; no answer (offline, a network error); or an answer without
     *  one (a redirect, an error page), which only the page itself can tell about. */
    sealed class Check {
        class Build(val key: String) : Check()
        object Unreachable : Check()
        object Unknown : Check()
    }

    /** Set by the launch (nn-core, before main reads it): null for dev bundles and bundles without a deployment. */
    @Volatile var store: NNOTAStore? = null
        private set
    /** The embedded bundle (its prerendered payloads are the binary's deployment). A launch that runs a deployment adopted
     *  over the air reads only its manifest ([embeddedManifest]): the rest (style table, module map, fonts) is read the
     *  first time it is asked for, on the store's executor after the first frame (`launched`), or by a switch to it. */
    val embedded: NNBundle?
        get() = embeddedBundle ?: synchronized(embeddedLock) { embeddedBundle ?: embeddedSource?.invoke()?.also { embeddedBundle = it } }
    private val embeddedLock = Any()
    @Volatile private var embeddedBundle: NNBundle? = null
    @Volatile private var embeddedSource: (() -> NNBundle?)? = null
    /** The embedded bundle's manifest (set by the launch, before main reads it). */
    @Volatile var embeddedManifest: Map<String, Any?>? = null
        private set
    /** What the launch did ("reset", "revert", "pending", "fallback", "unwritable", "none"), for the log. */
    @Volatile private var launchOutcome = "none"
    /** The key requests are pinned to; null when the current deployment cannot be pinned (a build id) or in dev. */
    @Volatile var pinnedKey: String? = null
        private set
    /** The deployment this cold launch armed (a healthy run then clears its strikes). */
    @Volatile private var armedLaunch: String? = null
    @Volatile private var launchArmed = false

    /** The store's serial executor: prepares, dry runs, eviction. Flight's stack (a deep shell parses there). */
    val queue: ExecutorService = Executors.newSingleThreadExecutor { r -> Thread(null, r, "nn-ota", 16L shl 20).apply { isDaemon = true } }

    private val main = Handler(Looper.getMainLooper())
    // main
    private var app: Context? = null
    /** The launch or resume window: started at the first frame / the return to the foreground (seconds, uptime). */
    private var windowStart: Double? = null
    private var firstInput: Double? = null
    /** When the app went to the background (ms, elapsedRealtime: it runs while the device sleeps). */
    private var backgroundAt: Long? = null
    /** The last latest check (whether its key came from the deployment id header, when, and the path the server
     *  redirected for this user: its bundled page loads from the server) and the callers waiting. */
    private class Latest(val check: Check, val pinnable: Boolean, val at: Double, val redirected: String?)
    private var latest: Latest? = null
    private val waiting = ArrayList<(Check) -> Unit>()
    /** Keys being prepared: per key the strongest reason a caller gave (`rank`: a Reload forces the switch, an answer or
     *  action asks the user when it is refused) and what to run if it cannot be adopted (a page with nothing to show: its
     *  error). */
    private class Adopting(var reason: String, val failures: MutableList<() -> Unit>)
    private val adopting = HashMap<String, Adopting>()
    /** Deployments refused for integrity (NNOTASigning, a blob not matching its name), by key: why, for the error page. */
    private val refusals = HashMap<String, String>()
    /** Why deployment `key` was refused for integrity, if it was (NNServerHints.unadoptable). Main thread. */
    fun refusal(key: String?): String? = key?.let { refusals[it] }
    /** The bundle a prepare's dry run built per key (the switch reuses it: no style table parsed on main). */
    private val prepared = HashMap<String, NNBundle>()
    /** "A new version is available — Reload": shown while a deployment the server answered with is pending. */
    private var prompt: NNReloadPrompt? = null
    private var armings = 0
    private var activityResumed = true
    /** The newer deployment this session must update to and why ("required": its `updates.requiredBefore`; "gone": G1),
     *  set when it could not switch; cleared by the switch. */
    private var mustUpdate: Pair<String, String>? = null
    /** The route of the last navigation another deployment answered (`answered`): G2 / G1 when its page still waits. */
    private var answerRoute: String? = null
    /** Main's rule for the banner held (the server answered with the deployment, or a resume kept a screen with input):
     *  shown while it is pending, not hidden by `updates.prompt`, the app or a deferral (`changed`). */
    private var promptWanted = false
    private var requiredCard: NNUpdateRequired? = null
    private var goneAlert: NNUpdateRequired? = null
    /** `Updates.configure` (nn-core writes, main reads): the cases the app draws itself and whether a screen defers. */
    @Volatile var handled: Set<String> = emptySet()
    @Volatile var deferred = false
    /** `--es NNResumeMinutes <m>` overrides the deployment's `updates.resumeMinutes` (tests). */
    @Volatile var resumeMinutesOverride: Double? = null
    /** `--ez NNBench true` (explicit bench run; skips first-launch splash hold). */
    @Volatile var benchLaunch = false
    /** `--es NNFirstLaunch <fallback|require-latest|embedded>` and `--es NNFirstLaunchTimeout <ms>` (tests). */
    @Volatile var firstLaunchOverride: String? = null
    @Volatile var firstLaunchTimeoutOverride: Double? = null
    private var holdingFirstLaunch = false
    private var firstLaunchGen = 0
    private var firstLaunchRoute: String? = null
    private var firstLaunchRetryCard: NNUpdateRequired? = null
    private var launchActivity: Activity? = null

    private fun now(): Double = SystemClock.uptimeMillis() / 1000.0
    private fun epoch(): Double = System.currentTimeMillis() / 1000.0

    // MARK: - launch (nn-core)

    /** The APK's `assets/<root>/` for the store (the embedded deployment's files). */
    private class AssetFiles(val assets: AssetManager, val root: String) : NNEmbeddedFiles {
        override fun page(path: String, limit: Int): ByteArray? {
            if (!path.endsWith(".rscz")) return super.page(path, limit)
            val file = NNPayloadFile.open(assets, "$root/$path") ?: return null
            return if (file.count <= limit) file.read(0, file.count) else null
        }
        override fun read(path: String): ByteArray? = try { assets.open("$root/$path").use { it.readBytes() } } catch (e: Exception) { null }
    }

    /** The bundle of the first frame: the embedded one, or the deployment the store says the app runs. */
    fun launchBundle(context: Context, assets: AssetManager, density: Float): NNBundle {
        val manifest = NNBundle.readManifest(assets)
        val key = manifest["deployment"] as? String ?: manifest["buildId"] as? String
        if (manifest["mode"] != "release" || key == null) return NNBundle(assets, density, manifest = manifest)
        embeddedManifest = manifest
        embeddedSource = { try { NNBundle(assets, density, manifest = manifest) } catch (e: Exception) { Log.w(TAG, "OTA: the embedded bundle: ${e.message}"); null } }
        NNLaunch.mark("embeddedRead")
        val s0 = NNOTAStore(File(context.noBackupFilesDir, "next-native/ota"), key, NNOTAStore.embeddedFilesOf(manifest), AssetFiles(assets, "nn"),
            NNOTASigning.Trust.of(manifest["signing"]), NNJSON.asDouble(manifest["seq"]) ?: 0.0, NNJSON.asStringList(manifest["nextSupported"]),
            embeddedRoutes = NNJSON.asObject(manifest["routes"]) ?: emptyMap())
        s0.configureHeaders(NNHttp.userAgent) { NNRuntime.identityHeaders }
        s0.http = NNOTAStore.Http { url, headers -> NNHttp.withoutCookies { NNOTAStore.Http.Default.get(url, headers) } }
        store = s0
        val s = s0.state
        val before = s.copy()
        NNStartupMonitor.init(context)
        launchOutcome = NNDeploymentPolicy.launch(s, binary(key), key, NNStartupMonitor.failedAttempt(s0.dir, s.attempt))
        if (NNDeploymentPolicy.fallback(s, key) { s0.runs(it) }) launchOutcome = "fallback"
        // rollback protection: never older than the deployment the APK embeds (`build --server-deployment` embeds a signed
        // one with its seq; a build of this machine's code has none)
        NNJSON.asDouble(manifest["seq"])?.let { seq -> if (seq > (s.seq ?: 0.0)) s.seq = seq }
        NNLaunch.mark("storeRead")
        // an adopted deployment's bundle from the APK's assets and the embedded manifest: the embedded style table, module
        // map and fonts are not read at this launch (the module map only for a deployment without pages of its own)
        val build = { k: String ->
            s0.manifest(k)?.let { m ->
                try {
                    NNBundle.deployment(assets, "nn", density, manifest, m, s0, (manifest["serverUrl"] as? String)?.trimEnd('/')) { NNBundle.readModuleMap(assets, "nn", null, manifest) }
                } catch (e: Exception) { Log.w(TAG, "OTA: deployment $k: ${e.message}"); null }
            }
        }
        var ota: NNBundle? = null
        val k = s.current
        if (k != null && k != key) {
            ota = build(k)
            if (ota == null) {
                // unreadable after all (a file damaged on disk: fetched again by the next prepare): the last one that reads
                s0.manifest(k)?.let { s0.discardDamaged(it) }
                val previous = s.previous
                if (previous != null && previous != k && previous != key && s0.runs(previous)) ota = build(previous)
                s.current = ota?.key ?: key
                s.previous = null
                s.pending = null
                s.switchedAt = null; s.attempt = null
                launchOutcome = "fallback"
            }
        }
        if (s != before) s0.state = s
        val current = if (ota != null) { NNBundle.registerApp(manifest); ota } else NNBundle(assets, density, manifest = manifest).also { embeddedBundle = it }
        pinnedKey = if (current.pinnable) current.key else null
        return current
    }

    /** The binary, for `state.binary`: versionName (versionCode) and the embedded deployment's key: any other binary
     *  starts from its own embedded deployment (Play takes a versionCode only once, an internal build may reuse it). */
    private fun binary(key: String) = "${NNRuntime.versionName} (${NNRuntime.build}) $key"

    /** The first frame's payload when the app runs a deployment adopted over the air: its initial route's static shell. */
    fun initialPayload(route: String, bundle: NNBundle): ByteArray? {
        val s = bundle.store ?: return null
        val key = bundle.key ?: return null
        if (route.substringBefore('?').substringBefore('#') != bundle.initialRoute.substringBefore('?').substringBefore('#')) return null
        return s.initialPayload(key)
    }

    /** nn-core: the first frame of `bundle`'s deployment could not be read (its stored shell does not parse, a file
     *  fails): the shell is deleted (fetched again by the next check) and the launch falls back to the last complete
     *  deployment (previous, else the embedded one). Stored OTA state never fails a launch. */
    fun fallBack(bundle: NNBundle, error: Throwable): NNBundle {
        val s0 = store ?: return bundle
        val e = embedded ?: return bundle
        val key = bundle.key
        Log.w(TAG, "OTA: the launch could not read deployment $key (${error.message}): falling back")
        if (key != null) { s0.discardShell(key); s0.manifest(key)?.let { s0.discardDamaged(it) } }
        val s = s0.state
        NNDeploymentPolicy.fallback(s, e.key ?: return e) { it == e.key || (it != key && s0.runs(it)) }
        var current = e
        val k = s.current
        if (k != null && k != e.key) s0.manifest(k)?.let { m -> try { current = NNBundle.deployment(e, m, s0) } catch (x: Exception) {} }
        s.current = current.key
        s0.state = s
        launchOutcome = "fallback"
        pinnedKey = if (current.pinnable) current.key else null
        return current
    }

    /** nn-core: the launch's first render of `bundle`'s deployment (adopted over the air) threw: it is reverted with a
     *  strike, as the crash guard records a death in that render at the next launch (`NNDeploymentPolicy.launch`), and
     *  the launch goes on with the deployment it reverted to. */
    fun renderFailed(bundle: NNBundle, error: Throwable): NNBundle {
        val s0 = store ?: return bundle
        val e = embedded ?: return bundle
        Log.w(TAG, "OTA: the first render of deployment ${bundle.key} failed (${error.message}): reverted")
        NNStartupFailure.disarm()
        var back: String? = null
        s0.update { s ->
            val current = s.current ?: return@update
            back = s.previous ?: e.key
            s.bad = s.bad + current
            s.current = back
            s.previous = null
            s.pending = null
            s.switchedAt = null; s.attempt = null
        }
        armedLaunch = null
        launchOutcome = "revert"
        val k = back
        val next = if (k == null || k == e.key) e else s0.manifest(k)?.let { m -> try { NNBundle.deployment(e, m, s0) } catch (x: Exception) { null } } ?: e
        if (next === e && k != e.key) s0.update { it.current = e.key }
        pinnedKey = if (next.pinnable) next.key else null
        return next
    }

    /** nn-core, before the launch's first render: from here a crash counts against a deployment adopted at this launch or
     *  over the air (`NNDeploymentPolicy.arm`). Returns false when the guard could not be written (a full disk): a crash
     *  could not be recorded, so the launch runs the embedded deployment instead (`runEmbedded`). */
    fun armLaunch(): Boolean {
        val s0 = store ?: return true
        if (launchArmed) return true
        launchArmed = true
        var armed = false
        val id = java.util.UUID.randomUUID().toString()
        val saved = s0.update { armed = NNDeploymentPolicy.arm(it, s0.embeddedKey, epoch(), id) }
        if (armed && saved) NNStartupMonitor.watch(s0.dir, id)
        if (armed) armedLaunch = s0.state.current
        return !armed || saved
    }

    /** The crash guard could not be armed (`armLaunch`): this launch runs the binary's own deployment, which needs no
     *  guard. In memory only: state.json keeps what it has for a launch that can write it, and nothing is adopted
     *  meanwhile (`switchNow` needs the guard on disk too). */
    fun runEmbedded(): NNBundle? {
        val s0 = store ?: return null
        val e = embedded ?: return null
        s0.update { it.current = s0.embeddedKey; it.pending = null; it.switchedAt = null; it.attempt = null }
        armedLaunch = null
        launchOutcome = "unwritable"
        pinnedKey = if (e.pinnable) e.key else null
        return e
    }

    // MARK: - requests (any thread)

    /** The deployment the app runs, as payloads name it: its key and whether its host has deployment ids. Null in dev
     *  (the dev server's payloads are the deployment) and for bundles without a deployment. */
    fun running(bundle: NNBundle?): Pair<String, Boolean>? {
        val b = bundle ?: return null
        if (b.manifest["mode"] != "release" || NNDevHooks.load != null) return null
        return (b.key ?: return null) to b.pinnable
    }

    /** SPEC §15.1, the one check every payload from the server passes before it renders (a navigation, a refresh, the
     *  holes of a shell, a 404 page, a prefetch, a Server Action's tree): it names the deployment the app runs
     *  (`running`; null: dev, no check). Returns null when it renders, else the deployment it names (`key` null: none). */
    fun other(header: String?, payload: NNRoutePayload, running: Pair<String, Boolean>?): Other? {
        val r = running ?: return null
        val key = NNDeploymentPolicy.payloadDeployment(header, payload.buildId, payload.deploymentId, r.second)
        return if (key == r.first) null else Other(key, header != null || payload.deploymentId != null)
    }

    /** A payload another deployment rendered: the key it names (null: none) and whether a deployment id named it. */
    class Other(val key: String?, val pinnable: Boolean)

    /** The `__vdpl` cookie pins what does not carry `x-deployment-id` (islands' fetch(), form posts) on hosts that read
     *  it; the shared cookie store keeps it for the app's server. */
    private fun pinCookie(bundle: NNBundle) {
        val origin = NNHttp.origin(bundle) ?: return
        try {
            val uri = java.net.URI(origin.trimEnd('/') + "/")
            NNHttp.cookies.remove(uri, "__vdpl")
            pinnedKey?.let { key -> NNHttp.cookies.put(uri, listOf("__vdpl=$key; Path=/"), deploymentPin = true) }
        } catch (e: Exception) {
            Log.w(TAG, "OTA: __vdpl: $e")
        }
    }

    // MARK: - checks (main)

    /** The binary's own `updates.firstLaunch` / `firstLaunchTimeout` (tests: `--es NNFirstLaunch`, `NNFirstLaunchTimeout`). */
    private fun firstLaunchMode(): String? = firstLaunchOverride ?: NNUpdates.of(embeddedManifest).firstLaunch
    private fun firstLaunchTimeoutMs(): Double? = firstLaunchTimeoutOverride ?: NNUpdates.of(embeddedManifest).firstLaunchTimeout

    /** Before the first frame (NNSplash.install, or MainActivity's bind when the preload ended after onCreate): this
     *  launch holds the splash for the first launch's check (docs/guides/updates.md "just installed"). `launched` holds
     *  only when the splash does. */
    fun willHoldFirstLaunch(): Boolean {
        val s0 = store ?: return false
        val e = embeddedManifest ?: return false // (the manifest: the embedded bundle may not be built at this launch)
        if (NNDevHooks.load != null || e["mode"] != "release" || (NNHttp.origin(NNNavigator.bundle) ?: e["serverUrl"] as? String) == null) return false
        if (holdingFirstLaunch) return true // (an activity made again meanwhile)
        if (launchActivity != null) return false // once per process
        return NNDeploymentPolicy.holdsFirstLaunch(launchOutcome, firstLaunchMode(), s0.state.firstLaunchPending, true, benchLaunch, firstLaunchTimeoutMs())
    }

    /** The hold's one deadline from its start (`updates.firstLaunchTimeout`, default 1.5 s): the check and the download
     *  both fit in it or the app shows what it has. require-latest: while the check or a prepare runs at the deadline,
     *  the hold (spinner, or the busy card after Try again) continues until it ends ("wait"). */
    private fun scheduleFirstLaunchTimer() {
        firstLaunchGen++
        val gen = firstLaunchGen
        main.postDelayed({
            if (!holdingFirstLaunch || firstLaunchGen != gen) return@postDelayed
            endFirstLaunch("timeout")
        }, (NNDeploymentPolicy.firstLaunchWait(firstLaunchTimeoutMs()) * 1000).toLong())
    }

    /** The splash's 30 s cap (NNSplash, main thread): whether it may leave. A hold the cap ends reveals (fallback: the
     *  launch window closes, as at the deadline); require-latest's never shows the embedded UI: the splash stays while
     *  the check or a prepare runs, else under the retry card. */
    fun splashCapReached(): Boolean {
        if (!holdingFirstLaunch) return true
        endFirstLaunch("cap")
        return !holdingFirstLaunch
    }

    private fun endFirstLaunch(reason: String) {
        if (!holdingFirstLaunch) return
        val action = NNDeploymentPolicy.firstLaunchEnd(firstLaunchMode(), reason, working = waiting.isNotEmpty() || adopting.isNotEmpty())
        log("first-launch-end", "\"reason\":\"$reason\",\"action\":\"$action\"")
        if (action == "wait") {
            if (reason == "timeout") scheduleFirstLaunchTimer()
            return
        }
        firstLaunchGen++
        if (action == "retry") {
            val existing = firstLaunchRetryCard
            if (existing != null && existing.isShowing) {
                existing.busy = false
            } else {
                val a = (NNNavigator.activity ?: launchActivity)?.takeIf { !it.isFinishing && !it.isDestroyed }
                if (a != null) {
                    val appName = (NNJSON.asObject(embeddedManifest?.get("app"))?.get("name") as? String)
                        ?: a.applicationInfo.loadLabel(a.packageManager)?.toString() ?: "this app"
                    val card = NNUpdateRequired(a,
                        titleText = "Connect to the internet",
                        bodyText = "An internet connection is needed to finish setting up $appName.",
                        buttonText = "Try again", failureText = "Still no connection. Check your network and try again.",
                        cover = true, busyOnTap = false) { retryFirstLaunch() }
                    firstLaunchRetryCard = card
                    card.show()
                }
            }
            return
        }
        holdingFirstLaunch = false
        store?.update { if (it.firstLaunchPending) it.firstLaunchPending = false }
        val card = firstLaunchRetryCard
        firstLaunchRetryCard = null
        // the launch window is over: a deployment ready after the reveal pends for the next cold launch or resume window,
        // never swapped in under the user's eyes (no prompt either: a launch check's arrival never asks); 0: a window long
        // closed (null would be an open one: `safePoint`)
        windowStart = 0.0
        if (reason == "adopted") {
            // the adopted screen's first mount transaction committed (1 s at the latest): the card (after Try again) and
            // the splash leave then, never uncovering the embedded UI for a frame
            var released = false
            val release = { if (!released) { released = true; card?.dismiss(); NNSplash.resolveFirstLaunch() } }
            main.postDelayed(release, 1000)
            NNCore.post {
                val screen = NNNavigator.top
                if (screen != null) screen.afterApplied(Runnable { main.post(release) }) else main.post(release)
            }
        } else {
            card?.dismiss()
            NNSplash.resolveFirstLaunch()
        }
    }

    private fun retryFirstLaunch() {
        if (!holdingFirstLaunch) return
        firstLaunchRetryCard?.busy = true
        scheduleFirstLaunchTimer()
        check("launch", firstLaunchRoute)
    }

    /** After the launch's first frame (release, with a server). `route`: the route the app opened (a launch redirect may
     *  have moved the screen since: the check asks what the app asked, as a browser's document request did). */
    fun launched(activity: Activity, screen: NNScreen, route: String) {
        val s0 = store ?: return
        val bundle = screen.bundle
        if (NNDevHooks.load != null || NNHttp.origin(bundle) == null || bundle.manifest["mode"] != "release") return
        app = activity.applicationContext
        launchActivity = activity
        windowStart = now()
        firstInput = null
        pinCookie(bundle)
        val state = s0.state
        var fields = "\"outcome\":\"$launchOutcome\",\"current\":\"${bundle.key ?: ""}\",\"embedded\":\"${s0.embeddedKey}\",\"armed\":${num(state.switchedAt ?: -1.0)}"
        if (launchOutcome == "revert") state.bad.lastOrNull()?.let { key ->
            fields += ",\"reverted\":${NNDeploymentState.quote(key)},\"strikes\":${state.bad.count { it == key }}"
        }
        log("launch", fields)
        if (state.switchedAt != null) markHealthySoon()
        // off the main thread, before the check's prepare: the stored blobs are checked against their names (one damaged
        // on disk is deleted: a launch falls back, a prepare fetches it again); after a new binary's reset the old
        // deployments' files are evicted
        val reset = launchOutcome == "reset"
        queue.execute {
            val damaged = s0.discardDamaged()
            if (reset) s0.evict()
            if (damaged > 0) main.post { log("damaged", "\"blobs\":$damaged") }
            embedded // a launch on an adopted deployment read only its manifest: built here, not by a switch on main
        }
        if (NNSplash.holdsFirstLaunch) {
            holdingFirstLaunch = true
            firstLaunchRoute = route
            if (firstLaunchMode() == "require-latest" && !s0.state.firstLaunchPending) s0.update { it.firstLaunchPending = true }
            log("first-launch-hold", "\"mode\":\"${firstLaunchMode() ?: "fallback"}\",\"waitMs\":${(NNDeploymentPolicy.firstLaunchWait(firstLaunchTimeoutMs()) * 1000).toInt()}")
            scheduleFirstLaunchTimer()
        }
        check("launch", route)
    }

    /** The user touched, scrolled, pressed a key or a back gesture began, or the keyboard showed (MainActivity's
     *  dispatch, NNNavigator's back, the IME inset): the window for an automatic switch in place is over. Main. */
    fun userInput() {
        if (holdingFirstLaunch) return
        if (windowStart != null && firstInput == null) firstInput = now()
    }

    /** The deployment that answers this app's requests: the pinned one, else what the server runs now (the latest check,
     *  shared with a running one and reused for Next's static stale time). For a bundled page's revalidation. Main. */
    fun answering(route: String, done: (Check) -> Unit) {
        pinnedKey?.let { return done(Check.Build(it)) }
        // a route the server redirected for this user: Unknown, so its page loads from the server, which redirects
        latest(route) { check -> done(if (latest?.redirected == checkPath(route)) Check.Unknown else check) }
    }

    private fun checkPath(route: String) = route.takeWhile { it != '?' && it != '#' }.ifEmpty { "/" }

    /** The latest check: `GET <route>?_rsc` for the route tree, unpinned, with the app's cookies for the server but not
     *  the pin (NNOTAStore.latestCookieHeader): the server answers as it answers this user. The key is
     *  `x-nextjs-deployment-id`, else the payload's build id (Next's own rule). An answer is reused for 5 min. */
    private fun latest(route: String, done: (Check) -> Unit) {
        latest?.let { if (now() - it.at < 300) return done(it.check) }
        waiting.add(done)
        if (waiting.size == 1) askLatest(route)
    }

    private fun askLatest(route: String) {
        val origin = NNHttp.origin(NNNavigator.bundle) ?: return answered(Check.Unreachable, false)
        val path = checkPath(route)
        // a static export's host: the route's `.txt` file (it answers `?_rsc` with the HTML, which names no build)
        val export = NNOTAStore.exportOf(NNNavigator.bundle?.manifest)
        val url = NNHttp.resolve(origin, if (export != null) NNOTAStore.latestExportCheckUrlPath(path, export)
            else NNOTAStore.latestCheckUrlPath(path, NNPrefetchProtocol.cacheBustingParam("1", "/_tree", null, null)))
        val headers = listOf("User-Agent" to NNHttp.userAgent, "Accept-Language" to NNHttp.acceptLanguage) + NNRuntime.identityHeaders +
            (if (export != null) emptyList() else listOf("RSC" to "1", "Next-Router-Prefetch" to "1", "Next-Router-Segment-Prefetch" to "/_tree")) // a locale proxy sees the page's
        NNHttp.pool.execute {
            // outside the shared CookieHandler (nothing kept); the jar's cookies for this URL go as a header (the server's
            // only: they match its host)
            val cookie = try { NNOTAStore.latestCookieHeader(NNHttp.cookies.matching(java.net.URI(url))) } catch (e: Exception) { null }
            val r = try { NNHttp.withoutCookies { NNOTAStore.Http.Default.get(url, if (cookie == null) headers else headers + ("Cookie" to cookie)) } } catch (e: Exception) { null }
            val a = r?.let { NNOTAStore.latestAnswer(it.status, it.body) { name -> it.header(name) } }
            val check = when {
                a == null -> Check.Unreachable
                a.first != null -> Check.Build(a.first!!)
                else -> Check.Unknown
            }
            main.post { answered(check, a?.second ?: false, if (a?.third == true) path else null) }
        }
    }

    private fun answered(check: Check, pinnable: Boolean, redirected: String? = null) {
        latest = Latest(check, pinnable, now(), redirected)
        val callers = ArrayList(waiting)
        waiting.clear()
        callers.forEach { it(check) }
    }

    /** On the store's executor: `key`'s files on the device (downloaded when missing), the dry run, and `key` pending,
     *  before an eviction can run. Null when nothing had to be downloaded. */
    private fun ready(key: String, s0: NNOTAStore, origin: String, pinnable: Boolean): NNOTAStore.Prepared? {
        var p = if (s0.runs(key) && s0.admits(key)) null else s0.prepare(key, origin, pinnable)
        val e = embedded
        if (key != s0.embeddedKey && e != null) {
            val m = s0.manifest(key) ?: throw NNOTAStore.Failure("$key: manifest unreadable")
            // every stored file checked against its name: one damaged on disk (also when another deployment shares it) is
            // fetched again
            if (s0.discardDamaged(m) > 0) p = s0.prepare(key, origin, pinnable)
            // the dry run: what a launch on it runs before its crash guard is armed (its bundle: style table, module map,
            // islands.js; the first frame's payload, its fonts: NNLaunch.firstFrame). One that fails is never pending;
            // one that crashes the app does so in a prepare, never in an unguarded launch
            try {
                val b = NNBundle.deployment(e, m, s0)
                NNLaunch.firstFrame(b, b.initialRoute)
                main.post { prepared[key] = b }
            } catch (x: Throwable) {
                s0.discardDamaged(m)
                throw x
            }
        }
        val seq = s0.manifest(key)?.let { NNJSON.asDouble(it["seq"]) } ?: 0.0
        s0.update {
            if (it.current != key) it.pending = key
            if (seq > (it.seq ?: 0.0)) it.seq = seq // (rollback protection: nothing signed earlier is taken from now on)
        }
        return p
    }

    /** A launch or resume check: adopt the latest deployment, now if it is ready inside the window, else when the app
     *  next launches (or resumes after the threshold). */
    private fun check(reason: String, route: String? = null) {
        if (store == null) return
        val top = NNNavigator.top ?: return
        if (waiting.isEmpty()) latest = null
        latest(route ?: top.route) { answer ->
            if (answer !is Check.Build) {
                val kind = if (answer === Check.Unreachable) "unreachable" else "unknown"
                log("check", "\"reason\":\"$reason\",\"latest\":\"$kind\"")
                if (reason == "launch" && holdingFirstLaunch) endFirstLaunch(kind)
                return@latest
            }
            adopt(answer.key, reason, latest?.pinnable ?: false)
        }
    }

    /** A payload the navigator did not render because another deployment than the app runs rendered it (a host without
     *  pinning, a pin past its max age; SPEC §15.1). The page keeps what it shows and that deployment is prepared:
     *  switched to in the launch or resume window (`safePoint`), else pending, and the user is asked to Reload.
     *  `failed`: it cannot be adopted (it names no deployment, it is kept out, its prepare fails or it cannot run here).
     *  Main. */
    fun answered(other: Other, route: String, failed: () -> Unit) {
        val key = other.key
        if (key == null || !NNOTAStore.isValidKey(key)) {
            log("answer", "\"route\":${NNDeploymentState.quote(route)},\"key\":null")
            return failed()
        }
        answerRoute = route
        adopt(key, "answer", other.pinnable, failed)
    }

    /** Adopts deployment `key`, which answered the app (the latest check, a payload from another deployment, a Server
     *  Action it does not know): unless it is the current one, kept out (`bad`) or for another runtime, it is prepared on
     *  the store's executor and becomes pending; then it is switched to if this is a safe point (`switchNow`), else it
     *  waits (and, when the server answered with it, the user is asked). `failed` runs when it cannot be adopted. */
    private fun adopt(key: String, reason: String, pinnable: Boolean, failed: (() -> Unit)? = null) {
        val s0 = store
        val bundle = NNNavigator.bundle
        val origin = NNHttp.origin(bundle)
        if (s0 == null || bundle == null || origin == null) { failed?.invoke(); return }
        var decision = ""
        val waited = s0.state.pending != null || mustUpdate != null
        s0.update { decision = NNDeploymentPolicy.latest(it, key, true) }
        log(if (reason == "launch" || reason == "resume") "check" else "answer",
            "\"reason\":\"$reason\",\"latest\":\"$key\",\"current\":\"${s0.state.current ?: ""}\",\"decision\":\"$decision\"")
        NNUpdateGate.check(app, bundle, latestRuns = true)
        if (decision == "same" && waited) {
            promptWanted = false
            mustUpdate = null
            goneAlert?.dismiss()
            changed()
        }
        if (decision == "same" && key != s0.embeddedKey) {
            // the deployment the app runs: a file of it found damaged (the launch's check) is fetched again
            queue.execute {
                if (s0.runs(key)) return@execute
                val p = try { s0.prepare(key, origin, pinnable) } catch (e: Exception) { return@execute }
                main.post { log("repaired", "\"key\":\"$key\",\"blobs\":${p.blobs},\"initialBytes\":${p.initialBytes}") }
            }
            fetchPages(key, s0, origin, pinnable) // (those an earlier launch did not get)
        }
        if (decision != "prepare" && decision != "prepared") {
            if (holdingFirstLaunch) endFirstLaunch(decision)
            failed?.invoke()
            return
        }
        // already pending (prepared and dry-run): no new prepare, no dry run beside the user's screen at every answer
        if (decision == "prepared" && adopting[key] == null && s0.runs(key)) return switchNow(key, reason, force = reason == "reload")
        adopting[key]?.let { joined -> // its prepare runs: this caller is told if it fails, and its reason counts when it ends
            joined.failures.add(failed ?: {})
            if (rank(reason) > rank(joined.reason)) joined.reason = reason
            return
        }
        adopting[key] = Adopting(reason, arrayListOf(failed ?: {}))
        queue.execute {
            val t0 = SystemClock.elapsedRealtime()
            val result = try { Result.success(ready(key, s0, origin, pinnable)) } catch (e: Throwable) { Result.failure(e) }
            main.post {
                val joined = adopting.remove(key) ?: Adopting(reason, ArrayList())
                val failures = joined.failures
                result.onSuccess { p ->
                    log("prepared", "\"key\":\"$key\",\"manifestBytes\":${p?.manifestBytes ?: 0},\"blobs\":${p?.blobs ?: 0},\"blobBytes\":${p?.blobBytes ?: 0}," +
                        "\"initialBytes\":${p?.initialBytes ?: 0},\"ms\":${SystemClock.elapsedRealtime() - t0}")
                    switchNow(key, joined.reason, force = joined.reason == "reload")
                    fetchPages(key, s0, origin, pinnable)
                }.onFailure { e ->
                    log("prepare-failed", "\"key\":\"$key\",\"error\":${NNDeploymentState.quote(e.message ?: e.toString())}")
                    // refused for integrity (a signature, rollback protection, a changed blob): the error page says why
                    if (e is NNOTAStore.Failure && e.refused) refusals[key] = e.message ?: ""
                    // a deployment this binary cannot run: the update gate may block
                    val incompatible = e.message?.endsWith("native runtime") == true
                    if (incompatible) NNUpdateGate.check(app, bundle, latestRuns = false)
                    if (holdingFirstLaunch) endFirstLaunch(if (incompatible) "incompatible" else "failed")
                    failures.forEach { it() }
                }
            }
        }
    }

    /** The deployment's built-in pages the device lacks (`prerenders`), after everything that decides whether it runs: a few
     *  at a time on the store's executor, so a prepare or an eviction never waits for them all. A page shows from its blob
     *  once it is there (`NNBundle.payload`). */
    private fun fetchPages(key: String, s0: NNOTAStore, origin: String, pinnable: Boolean, asked: Set<String> = emptySet(), pages: Int = 0,
                           bytes: Int = 0, failed: Int = 0, error: String? = null) {
        queue.execute {
            val got = try { Result.success(s0.preparePages(key, origin, pinnable, asked)) } catch (e: Throwable) { Result.failure(e) }
            main.post {
                val r = got.getOrNull()
                val e = error ?: (got.exceptionOrNull() ?: r?.failure)?.let { it.message ?: it.toString() }
                // a batch asked some: the next one, past them (a lost blob does not hold back the others)
                if (r != null && r.asked.isNotEmpty())
                    return@post fetchPages(key, s0, origin, pinnable, asked + r.asked, pages + r.stored, bytes + r.bytes, failed + r.asked.size - r.stored, e)
                val tail = if (e != null) ",\"failed\":$failed,\"error\":" + NNDeploymentState.quote(e) else ""
                if (pages > 0 || e != null) log("pages", "\"key\":\"$key\",\"pages\":$pages,\"bytes\":$bytes$tail")
            }
        }
    }

    /** A caller's reason for adopting: the user's Reload (the switch runs), the server answering with the deployment (an
     *  answer, an unknown action: the user is asked when the switch is refused), a launch or resume check. */
    private fun rank(reason: String) = if (reason == "reload") 2 else if (reason == "answer" || reason == "action") 1 else 0

    // MARK: - switching (main)

    /** Something is presented over the screen: a sheet, a menu, a dialog (a document overlay), a modal route (its sheet,
     *  or inline), a `<select>`'s list (a framework dialog), another activity over the app's (a share chooser, a native
     *  module's), the update gate, alert()/confirm()/prompt() (js/NNWebDialog). */
    private val presenting: Boolean get() = !activityResumed || NNNavigator.isPresenting() || NNUpdateGate.isShowing ||
        NNControlView.pickerShowing || dev.nextnative.js.NNWebDialog.isOpen || goneAlert?.isShowing == true || requiredCard?.isShowing == true

    /** The screen holds the user's input (a focused field, a field the user edited that is not empty: a draft): a switch
     *  in place would rebuild it, so the resume window does not switch (`switchNow`). */
    private val holdsInput: Boolean get() = NNNavigator.top?.let { dev.nextnative.forms.NNForms.holdsInput(it.document) } ?: false

    /** Adopts the prepared deployment `key` now if this is the safe point (`NNDeploymentPolicy.safePoint`) or the user
     *  asked (`force`: Reload): a new bundle, a new JS context, the screen re-rendered from it. Else it stays pending for
     *  the next cold launch or resume window, and when the server answered with it (`answer`, `action`) the user is
     *  asked to Reload. */
    private fun switchNow(key: String, reason: String, force: Boolean = false) {
        val before = switches
        // a Reload that could not switch: the prompt asks again, the update cards (G1's page) say so under their button
        try { switchIn(key, reason, force) } finally { if (force) { prompt?.busy = false; if (switches == before) reloadFailed() } }
    }

    /** Switches run (`switchNow`: whether a Reload switched). */
    private var switches = 0

    private fun reloadFailed() {
        requiredCard?.busy = false
        goneAlert?.busy = false
        NNNavigator.topPage?.screen?.let { NNNavigator.showUpdateError(it, failed = true) }
    }

    private fun switchIn(key: String, reason: String, forced: Boolean) {
        val s0 = store ?: return
        val e = embedded ?: return
        val old = NNNavigator.bundle ?: return
        var force = forced
        var via = if (forced) "forced" else "" // what let it switch (the switch event's `via`: safe, g2, first-launch, forced)
        if (!force && holdingFirstLaunch) {
            force = true
            via = "first-launch"
        } else if (!force) {
            // Decided: keep. A screen
            // that holds the user's input (a typed draft, a focused field) is never switched in place by the launch or
            // resume window; the deployment pends and the user is asked.
            val input = holdsInput
            val held = presenting || input
            val required = NNDeploymentPolicy.required(NNUpdates.of(manifestOf(key)).requiredBefore, NNUpdates.builtAt(old.manifest))
            val safe = NNDeploymentPolicy.safePoint(now(), windowStart, firstInput, held)
            // the server no longer serves the session's deployment and the user waits for it: the page on top waits for
            // this navigation's answer with nothing complete of its own, or a Server Action ran (the user's input in flight)
            val action = reason == "action"
            val waiting = reason == "answer" && waitsForAnswer()
            // G2 rebuilds every page: input on any of them (a form below the tapped page) holds it
            val anyInput = (waiting || action) && NNNavigator.holdsInput()
            when (NNDeploymentPolicy.arrival(safe, deferred, required, waiting, action, anyInput, presenting)) {
                "switch" -> via = "safe"
                "g2" -> { force = true; via = "g2" } // nothing to lose: the tapped page opens from the new deployment
                "required" -> return requireUpdate(key, reason)
                "g1" -> return gone(key, reason, anyInput)
                else -> {
                    val why = if (firstInput != null) "the user's input" else if (presenting) "a presentation" else if (input) "input on the screen"
                        else if (safe && deferred) "deferred" else "not ready within 2 s"
                    log("pending", "\"key\":\"$key\",\"reason\":\"$reason\",\"why\":\"$why\"")
                    if (reason == "answer" || reason == "resume" && (input || deferred && safe)) promptWanted = true
                    return changed()
                }
            }
        }
        val bundle = if (key == s0.embeddedKey) e else prepared.remove(key) ?: s0.manifest(key)?.let { m ->
            try { NNBundle.deployment(e, m, s0) } catch (x: Exception) { log("switch-failed", "\"key\":\"$key\",\"error\":${NNDeploymentState.quote(x.message ?: "")}"); null }
        } ?: return
        bundle.origin = old.origin
        // the crash guard must be on disk before the deployment runs (a full disk: the app stays on what it runs)
        val before = s0.state
        val id = java.util.UUID.randomUUID().toString()
        if (!s0.update { NNDeploymentPolicy.switchTo(it, key, epoch(), id) }) {
            s0.state = before
            log("switch-refused", "\"key\":\"$key\",\"why\":\"state.json cannot be written\"")
            return
        }
        NNStartupMonitor.watch(s0.dir, id)
        pinnedKey = if (bundle.pinnable) bundle.key else null
        pinCookie(bundle)
        // a screen whose pages' client files this deployment changed (their chunks and all they require, the layouts'
        // too, the runtime, the style table; a modal route's page: the intercepting route and the page under it) is
        // replaced, never re-rendered with the new code (Q20). Reload replaces every one.
        val oldTable = NNRoutes.of(old.manifest)
        val changed = { page: NNNavigator.Page ->
            val shown = NNNavigator.shownPages(page)
            force || !NNDeploymentPolicy.sameScreen(shown.first, shown.second, old.manifest, bundle.manifest, oldTable)
        }
        // a kept screen: the deployment's initial shell when it is the whole page; with holes, it is refetched from it
        var initial: NNRoutePayload? = null
        val top = NNNavigator.topPage
        if (top != null && !changed(top) && top.screen.interception == null) {
            initialPayload(top.screen.route, bundle)?.let { data ->
                try { Flight.parse(data, bundle.moduleMap).takeIf { it.isComplete && it.isPartial != true } } catch (x: Exception) { null }
            }?.let { initial = it }
        }
        armedLaunch = null // a switch in place that runs does not clear strikes
        promptWanted = false
        mustUpdate = null
        answerRoute = null
        hidePrompt()
        goneAlert?.dismiss()
        val replaced = top?.let(changed) ?: false
        NNNavigator.adopt(bundle, initial, changed, rebuild = force)
        switches++
        log("switch", "\"from\":\"${old.key ?: ""}\",\"to\":\"$key\",\"reason\":\"$reason\",\"via\":\"$via\",\"replaced\":$replaced")
        if (holdingFirstLaunch) endFirstLaunch("adopted")
        changed()
        markHealthySoon()
    }

    /** A deployment's manifest: the store's, or the embedded bundle's own (the same deployment: a manifest of it the store keeps is one signed again for a rollback). */
    private fun manifestOf(key: String): Map<String, Any?>? = if (key == store?.embeddedKey) embeddedManifest else store?.manifest(key)

    /** Whether the page on top still waits for the navigation another deployment answered (`answerRoute`): it shows
     *  nothing complete of its own (its waiting or loading state, a shell with holes, an error page). */
    private fun waitsForAnswer(): Boolean {
        val route = answerRoute ?: return false
        val s = NNNavigator.topPage?.screen ?: return false
        if (s.route != route) return false
        val p = s.payload
        return s.source == "none" || s.source == "loading" || s.source == "error" || p == null || !p.isComplete || p.isPartial == true
    }

    /** G1: the user's tap or action needs a deployment the server no longer serves and the screen holds input (or is
     *  presented, deferred, an action): nothing switches under the user. Built-in, unless the app handles `required`: a
     *  navigation's page says "Update to continue" (its button updates), an action asks in an alert (the form keeps its
     *  input until the user chooses). */
    private fun gone(key: String, reason: String, input: Boolean) {
        mustUpdate = key to "gone"
        val custom = "required" in handled
        log("gone", "\"key\":\"$key\",\"reason\":\"$reason\",\"holdsInput\":$input,\"custom\":$custom")
        if (!custom) {
            if (reason == "action") showGoneAlert()
            else NNNavigator.topPage?.screen?.let { NNNavigator.showUpdateError(it) }
        }
        changed()
    }

    private fun showGoneAlert() {
        val a = NNNavigator.activity ?: return
        if (goneAlert?.isShowing == true || a.isFinishing) return
        goneAlert = NNUpdateRequired(a, titleText = "Update to continue", bodyText = "What you entered stays on this screen until you update.",
            secondary = "Not now" to {}) { reload() }.apply {
            setOnDismissListener { d -> if (goneAlert === d) goneAlert = null }
            show()
        }
    }

    /** A required deployment (its `updates.requiredBefore` past the running one's `builtAt`) that could not switch at a
     *  safe point: state `required`, and the built-in card unless the app handles `required` (`changed`). */
    private fun requireUpdate(key: String, reason: String) {
        if (mustUpdate != key to "required") log("required", "\"key\":\"$key\",\"reason\":\"$reason\",\"custom\":${"required" in handled}")
        mustUpdate = key to "required"
        changed()
    }

    // MARK: - the update state and the built-in UI (main)

    /** `Updates.state` (contract §1.2) without its version: store > required > ready > downloading > none. */
    fun updatesState(): Map<String, Any?> {
        val st = store?.state
        val pending = st?.pending?.takeIf { it != st.current }
        val downloading = adopting.keys.firstOrNull { it != st?.current }
        val must = mustUpdate
        val (state, reason) = NNDeploymentPolicy.updateState(NNUpdateGate.blocks, must?.second, pending != null, downloading != null)
        return mapOf("state" to state, "reason" to reason,
            "deployment" to (must?.first ?: pending ?: downloading ?: ""),
            "current" to (NNNavigator.bundle?.key ?: ""), "storeUrl" to (if (state == "store") NNUpdateGate.storeUrl else null))
    }

    /** The one reconcile (contract §1.3.5): each built-in UI shown or removed from the state and what the app handles,
     *  then the state published (`Updates.wait`). Banner: main's rule held, pending, `updates.prompt` not false, `ready`
     *  not handled, nothing deferred; the required card: `required` / "required" not handled; G1's alert goes when the
     *  app handles `required`; the store dialog: NNUpdateGate. Main. */
    fun changed() {
        val s0 = store
        val st = s0?.state
        val pending = st?.pending?.takeIf { it != st.current }
        val must = mustUpdate
        // `updates.prompt`: the running deployment's word (its code is the one that would draw the app's own UI), as iOS
        val allowed = pending != null && NNUpdates.of(NNNavigator.bundle?.manifest).prompt != false
        if (promptWanted && must == null && allowed && "ready" !in handled && !deferred) showPrompt()
        else if (prompt?.busy != true) hidePrompt()
        if (must?.second == "required" && "required" !in handled) showRequiredCard()
        else requiredCard?.let { requiredCard = null; it.dismiss() }
        if ("required" in handled) goneAlert?.dismiss()
        NNUpdateGate.reconcile()
        NNUpdatesModule.publish(updatesState())
    }

    private fun showRequiredCard() {
        if (requiredCard != null) return
        val a = NNNavigator.activity ?: return
        if (a.isFinishing) return
        requiredCard = NNUpdateRequired(a) { reload() }.also { it.show() }
    }

    /** Test hooks (NNTestScript's snapshot `updates`): the state and which built-in UI shows. Main. */
    fun updatesForTests(): Map<String, Any?> = updatesState().let { u ->
        mapOf("state" to u["state"], "reason" to u["reason"], "banner" to (prompt != null), "card" to (requiredCard?.isShowing == true),
            "alert" to (goneAlert?.isShowing == true), "handle" to handled.sorted(), "deferred" to deferred)
    }

    /** Test hooks: the built-in update dialogs' windows (the card, G1's alert, the store's), for a tap on their buttons. */
    val dialogViewsForTests: List<android.view.View> get() =
        listOfNotNull(requiredCard?.takeIf { it.isShowing }?.window?.decorView, goneAlert?.takeIf { it.isShowing }?.window?.decorView, NNUpdateGate.dialogViewForTests)

    /** `Updates.apply()`: `ready` / `required` the user's Reload, `store` the store page; nothing else. Main. */
    fun applyUpdate() {
        when (updatesState()["state"]) {
            "ready", "required" -> reload()
            "store" -> NNUpdateGate.openStore()
        }
    }

    /** "A new version is available — Reload" over the screen (the user decides; nothing switches by itself). */
    private fun showPrompt() {
        if (prompt != null) return
        val activity = NNNavigator.activity ?: return
        val p = NNReloadPrompt(activity, onReload = { reload() }, onDismiss = {
            promptWanted = false // dismissed: not now (the state stays `ready`; the next answer asks again)
            changed()
        })
        if (!NNNavigator.showPrompt(p)) return
        prompt = p
        log("prompt", "\"key\":\"${store?.state?.pending ?: ""}\"")
    }

    private fun hidePrompt() {
        prompt?.let { NNNavigator.hidePrompt(it) }
        prompt = null
    }

    /** The user tapped Reload: the newest deployment now, as a cold launch of the route shown would run it (every page
     *  from it, their island state gone: the user's choice). Newest: what the latest check names (one ~0.3 KB request),
     *  prepared first when it is not the pending one (deployed after the prompt appeared: the pending one's code could
     *  not render its answers), the deployment the app runs when it names that one (a rollback behind the prompt: the
     *  screen reloaded from it, the pending one dropped); the pending one when the check names none or that one cannot
     *  be adopted. From the tap to the switch (the check, a prepare: seconds on a slow network) the prompt stays, busy. */
    fun reload() {
        val s0 = store
        val top = NNNavigator.top
        if (s0 == null || top == null) { hidePrompt(); reloadFailed(); return }
        // A withdrawal can leave G1's page without a pending update. Only an explicit answer can reload current.
        val pending = s0.state.pending
        fun fallback() {
            if (pending != null && pending == s0.state.pending && pending != s0.state.current) switchNow(pending, "reload", force = true)
            else { prompt?.busy = false; reloadFailed() }
        }
        prompt?.busy = true
        requiredCard?.busy = true
        if (waiting.isEmpty()) latest = null
        latest(top.route) { answer ->
            if (answer !is Check.Build) return@latest fallback()
            if (answer.key == s0.state.current || answer.key == pending && pending == s0.state.pending) return@latest switchNow(answer.key, "reload", force = true)
            adopt(answer.key, "reload", latest?.pinnable ?: false, ::fallback)
        }
    }

    /** A deployment that ran 2 s after its first frame or a switch (or left the foreground) is kept; then the store is
     *  evicted. */
    private fun markHealthySoon() {
        armings++
        val arming = armings
        main.postDelayed({ if (armings == arming) markHealthy() }, 2000)
    }

    private fun markHealthy(interrupted: Boolean = false) {
        val s0 = store ?: return
        if (s0.state.switchedAt == null) return
        NNStartupFailure.disarm()
        val launch = !interrupted && armedLaunch != null && armedLaunch == s0.state.current
        s0.update { NNDeploymentPolicy.healthy(it, launch) }
        armedLaunch = null
        queue.execute { s0.evict() } // after any prepare in flight, whose key is pending by then
    }

    // MARK: - lifecycle (MainActivity, main)

    fun paused() {
        activityResumed = false
        markHealthy(interrupted = true) // it left the foreground normally (the app switcher, home, another activity): not a crash
    }

    fun resumedActivity() { activityResumed = true }

    fun backgrounded() { backgroundAt = SystemClock.elapsedRealtime() }

    fun foregrounded() {
        val s0 = store ?: return
        val at = backgroundAt ?: return
        backgroundAt = null
        val minutes = resumeMinutesOverride ?: NNUpdates.of(NNNavigator.bundle?.manifest).resumeMinutes
        val seconds = (SystemClock.elapsedRealtime() - at) / 1000.0
        NNUpdateGate.resumed()
        if (!NNDeploymentPolicy.checksOnResume(seconds, minutes)) return
        windowStart = now()
        firstInput = null
        val pending = s0.state.pending
        if (pending != null && pending != s0.state.current) switchNow(pending, "resume")
        check("resume")
    }

    // MARK: - Server Actions

    /** The server did not know a Server Action of `screen` (another deployment answered: no pinning, a pin past its max
     *  age). It did not run, and is never run on another deployment's code with this one's arguments; the call fails as
     *  on the web (`UnrecognizedActionError`) and the page keeps what it shows, the user's input included. The deployment
     *  that answers (the latest check) is prepared and pending, and the user is asked to Reload. Main. */
    fun actionNotFound(screen: NNScreen) {
        if (store == null) return
        if (waiting.isEmpty()) latest = null
        latest(screen.route) { answer -> if (answer is Check.Build) adopt(answer.key, "action", latest?.pinnable ?: false) }
    }

    // MARK: - log

    /** `noBackupFilesDir/next-native/ota/events.log` (JSON lines, the last ~64 KB) and logcat. `fields`: the event's other
     *  members as JSON text. */
    fun log(event: String, fields: String) {
        val s0 = store ?: return
        val text = "{\"event\":\"$event\",$fields}"
        Log.i("next-native OTA", text)
        main.post { NNUpdatesModule.publish(updatesState()) } // every change of the update state logs: `Updates.wait` hears it
        synchronized(this) {
            try {
                s0.dir.mkdirs()
                val f = File(s0.dir, "events.log")
                if (f.length() > 64 * 1024) f.writeText("")
                f.appendText(text + "\n")
            } catch (e: Exception) {}
        }
    }

    private fun num(d: Double): String = NNDeploymentState.number(d)
}

/** `Updates` (`next-native/updates`, contract §1.2), the twin of iOS's NNUpdatesModule: the update state, a long poll
 *  for its changes (`wait`: one per JS context, an event without an event channel), what the app draws itself and
 *  defers (`configure`), and the user's choice (`apply`). The state is NNDeployments' (main); `version` counts its
 *  changes, so the synchronous `state` (nn-core) reads the last published copy instead of main's fields. */
object NNUpdatesModule : dev.nextnative.modules.NNModule {
    private val main = Handler(Looper.getMainLooper())
    /** The last published state and its version (main writes, nn-core reads). */
    @Volatile private var published: Map<String, Any?>? = null
    @Volatile private var version = 0
    /** `wait(version)` calls not answered yet. Main. */
    private val waiters = ArrayList<dev.nextnative.modules.NNPromise>()

    private fun snapshot(): Map<String, Any?> = (published ?: mapOf("state" to "none", "reason" to null, "deployment" to "",
        "current" to (NNNavigator.bundle?.key ?: ""), "storeUrl" to null)) + ("version" to version)

    /** NNDeployments' state now (`updatesState`): a change bumps the version and answers every waiter. Main. */
    fun publish(state: Map<String, Any?>) {
        if (state == published) return
        published = state
        version++
        val answered = ArrayList(waiters)
        waiters.clear()
        val s = snapshot()
        for (p in answered) p.resolve(s)
    }

    /** A new JS context (a switch in place, a reload: NNIslands.restart): what the old one configured goes (the new one's
     *  components register again when they mount), and so do its waiters (nothing to answer them in). nn-core. */
    fun reset() {
        val was = NNDeployments.handled.isNotEmpty() || NNDeployments.deferred
        NNDeployments.handled = emptySet()
        NNDeployments.deferred = false
        main.post {
            waiters.clear()
            if (was) NNDeployments.changed()
        }
    }

    override fun call(method: String, args: List<Any?>, promise: dev.nextnative.modules.NNPromise) {
        when (method) {
            "state" -> { publish(NNDeployments.updatesState()); promise.resolve(snapshot()) }
            "wait" -> {
                val seen = dev.nextnative.model.NNJSON.asDouble(args.firstOrNull())
                publish(NNDeployments.updatesState())
                if (seen == null || seen != version.toDouble()) promise.resolve(snapshot()) else waiters.add(promise)
            }
            "apply" -> { NNDeployments.applyUpdate(); promise.resolve(null) }
            "configure" -> { configure(args); promise.resolve(null) }
            else -> promise.reject("E_NO_METHOD", "Updates.$method does not exist")
        }
    }

    override fun callSync(method: String, args: List<Any?>): Any? = when (method) {
        "state" -> { main.post { publish(NNDeployments.updatesState()) }; snapshot() }
        "configure" -> { configure(args); null }
        else -> throw dev.nextnative.modules.NNModuleError("E_NO_SYNC", "Updates.$method has no synchronous variant")
    }

    /** `{handle: ["ready" | "required" | "store"], deferred}`: the union of what the app's mounted components ask. */
    private fun configure(args: List<Any?>) {
        val o = dev.nextnative.model.NNJSON.asObject(args.firstOrNull())
        NNDeployments.handled = (o?.get("handle") as? List<*>)?.filterIsInstance<String>()?.toSet() ?: emptySet()
        NNDeployments.deferred = o?.get("deferred") == true
        main.post { NNDeployments.changed() }
    }
}

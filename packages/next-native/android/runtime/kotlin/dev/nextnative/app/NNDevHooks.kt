// The seam between the runtime and the dev layer (`dev.nextnative.dev`, `dev.nextnative.automation`: the dev client,
// error overlay and agent automation of SPEC §4.5/§4.10), the Android twin of iOS's `#if DEBUG`. Only debug builds
// contain the dev layer: build-direct.mjs leaves those packages out of release builds, and nothing in the runtime
// names their classes. The Application boots it by name when the app is debuggable (one flags check on the launch
// path of a release build); it fills these hooks, which release builds never set.

package dev.nextnative.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.res.AssetManager
import android.util.Log

object NNDevHooks {
    /** Next Native Go (dev/NNGo.kt): the open project's storage folder under filesDir / noBackupFilesDir (`nn-go/<key>`),
     *  null otherwise. localStorage, IndexedDB and OPFS live in it (read when an islands engine starts). */
    @Volatile var storageScope: String? = null
    fun scoped(base: java.io.File): java.io.File = storageScope?.let { java.io.File(base, it).apply { mkdirs() } } ?: base

    /** Next Native Go: the launch has no app bundle of its own (Go's home first): nn-core does not look for one. */
    @Volatile var noEmbeddedBundle = false

    /** nn-core, at launch: the bundle to start from instead of the embedded one (the last dev session's), or null. */
    @Volatile var bundle: ((AssetManager, Float) -> NNBundle?)? = null
    /** main: the activity was created or got a new intent (the dev extras, a `connect` deep link). */
    @Volatile var activity: ((Activity, Intent?, Boolean) -> Unit)? = null
    /** main: the launch has no bundle to show (a dev shell before its first dev session): true when dev mode shows its
     *  own state instead of the error screen. */
    @Volatile var noBundle: ((Activity) -> Boolean)? = null
    /** nn-core: a screen the navigator pushed (an in-app link) loads its route through the dev layer (live from
     *  `next dev`, streamed, one request at a time with the agent's `navigate`); true when it took it. */
    @Volatile var load: ((NNScreen) -> Boolean)? = null
    /** main: a web island's view joined or left the window (the dev button lists the screen's, dev/NNDevOverlay). */
    @Volatile var webIslandsChanged: (() -> Unit)? = null
    /** Any thread: what a failed load's page says instead of the request's error (the cause and the fix when next dev is
     *  unreachable), or null; release builds show the error as it is. */
    @Volatile var describeError: ((String) -> String?)? = null
    /** Off main: a dev bundle's Server Action name ("<module key>#<export>": next dev assigns ids as it compiles routes)
     *  -> its id from next dev's server reference manifest, or null (iOS NNServerActions.resolve). */
    @Volatile var actionId: ((String) -> String?)? = null
    /** Any thread: a client module the loaded dev islands lack (islands.js `load`): "" holds its island until the islands
     *  reload with it, else why it will not come (iOS NNIslandsRuntime.onMissingModule); release builds: null. */
    @Volatile var missingModule: ((String) -> String?)? = null
    /** nn-core: a payload a push's swap is about to render links stylesheets the dev style table has not converted, or
     *  uses client modules the loaded islands lack (both asked for now): true keeps the swap waiting, the page left shown
     *  (NNScreen.render, retryHeldRender), as Chrome keeps the old page until the new one can render (iOS
     *  NNRouterDevHooks.isMissingPartsOf). Release builds: null. */
    @Volatile var missingParts: ((dev.nextnative.model.NNRoutePayload) -> Boolean)? = null
    /** Any thread: a line for the dev log (level, message), which the CLI's terminal shows (web/NNWebIslands.devFirstRender). */
    @Volatile var log: ((String, String) -> Unit)? = null
    /** Any thread: a problem the dev overlay shows (title, message): a provider refusing the sign-in panel (NNAuthSheet). */
    @Volatile var notice: ((String, String) -> Unit)? = null
    /** main: a push held with nothing to show (the spinner over the page left: NNNavigator.watchPending) showed its first
     *  content `ms` after the navigation (route, page pattern, its segments, the depth it swapped at; 0: a new screen):
     *  the dev client asks the CLI whether the route lacks a loading.tsx (the dev button's hint, V0 item 2). */
    @Volatile var heldTap: ((route: String, page: String, segments: List<String>, depth: Int, ms: Long) -> Unit)? = null
    /** main: the dev button says what a navigation waits for (its compiling pill): no pending spinner meanwhile
     *  (NNNavigator.showPending; iOS NNScreenController.loadingQuiet). */
    @Volatile var quietPending: (() -> Boolean)? = null
    /** main: the activity's `NNTestScript` extra (test hooks only: testing/NNTestScript, the OTA scenarios). */
    @Volatile var testScript: ((Activity, String) -> Unit)? = null
    /** main: the activity's `NNKeyboardTrace` extra (test hooks only: testing/NNKeyboardTrace, per-frame keyboard log). */
    @Volatile var keyboardTraceStart: ((String) -> Unit)? = null
    /** main: a keyboard step for that trace, with the IME's height this frame (px; -1: unchanged). */
    @Volatile var keyboardTrace: ((String, Int) -> Unit)? = null

    /** Application.attachBaseContext: starts the dev layer of a debuggable app, before the bundle loads. */
    fun boot(context: Context) {
        if ((context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) == 0) return
        try { // the test hooks (build-direct.mjs NN_TEST_HOOKS=1): a debuggable twin of a release build, its NNTestScript
            Class.forName("dev.nextnative.testing.NNTestScript").getMethod("boot").invoke(null)
        } catch (e: Throwable) {}
        try {
            Class.forName("dev.nextnative.dev.NNDev").getMethod("boot", Context::class.java).invoke(null, context)
        } catch (e: ClassNotFoundException) {
            // a debuggable build without the dev layer
        } catch (e: Throwable) {
            Log.w("next-native", "dev layer: ${e.cause ?: e}")
        }
    }
}

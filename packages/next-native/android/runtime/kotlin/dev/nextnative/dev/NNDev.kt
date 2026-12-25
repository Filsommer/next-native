// The dev layer's entry point (debug builds only; app/NNDevHooks.kt boots it by name from the Application). At boot,
// before nn-core loads the bundle: when the last dev session left a bundle in the dev cache, the launch shows it (and
// that session's payload of the initial route) instead of the APK's, as iOS launches from its dev cache. When the
// activity exists, a launch with dev extras, a `connect` deep link, or the remembered servers starts the dev client.

package dev.nextnative.dev

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.util.Log
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNDevHooks
import dev.nextnative.js.NNIslands

object NNDev {
    @JvmStatic
    fun boot(context: Context) {
        NNDevCache.init(context)
        NNDevLog.captureLogcat()
        NNIslands.onLog = { level, msg ->
            NNDevLog.addJS(level, msg)
            NNDevClient.shared?.jsLogged(level, msg)
        }
        NNGo.init(context)
        NNDevHooks.noEmbeddedBundle = NNGo.enabled // Go has no app bundle of its own: its home, then a session's
        val remembered = if (NNGo.enabled) null else NNDevConfig.remembered(context) // Go starts on its home
        if (remembered != null && NNDevCache.hasBundle) {
            NNDevHooks.bundle = { assets, density ->
                NNDevClient.requestLaunchRoute(remembered.server)
                try {
                    NNBundle(assets, density, "nn", NNDevCache.root).also { it.origin = remembered.server }
                } catch (e: Exception) {
                    Log.w(NNDevLog.TAG, "dev cache: ${e.message}")
                    null
                }
            }
        }
        NNDevHooks.activity = { activity, intent, isNew -> activityCreated(activity, intent, isNew) }
        // a dev shell launched before its first dev session has no bundle: the dev client shows "connecting" instead
        // (Go's project activity: its own loading screen says what happens)
        NNDevHooks.noBundle = { a -> a is NNGoProject || NNDevClient.shared?.let { it.noBundle(); true } ?: (NNGo.enabled && NNGo.showHome(a)) }
        // in-app links push screens on the navigator: the dev client streams their routes live from `next dev`
        NNDevHooks.load = { screen -> NNDevClient.shared?.loadPushed(screen) ?: false }
        NNDevHooks.webIslandsChanged = { NNDevClient.shared?.webIslandsChanged() }
        NNDevHooks.log = { level, msg -> NNDevLog.add(level, msg) }
        NNDevHooks.notice = { title, message -> NNDevLog.add("warn", "$title: $message"); NNDevClient.shared?.let { c -> dev.nextnative.app.NNNavigator.onMain { c.overlay.show(NNDevOverlay.Kind.FETCH, title, message) } } }
        NNDevHooks.actionId = { name -> NNDevClient.shared?.actionId(name) }
        NNDevHooks.missingModule = { ref -> NNDevClient.shared?.missingModule(ref) }
        NNDevHooks.missingParts = { payload -> NNDevClient.shared?.missingParts(payload) == true }
        NNDevHooks.describeError = { error -> NNDevClient.shared?.let { NNDevClient.unreachable(error, it.config.server) } }
    }

    private fun activityCreated(activity: Activity, intent: Intent?, isNew: Boolean) {
        if (NNGo.enabled && !isNew && NNGo.projectCreated(activity)) return // a project's activity (pushed over Go's home)
        if (NNGo.enabled && NNGo.link(activity, intent)) return // a session's QR code (nngo://), scanned with the camera app
        val config = NNDevConfig.from(intent) ?: (if (isNew || NNGo.enabled) null else NNDevConfig.remembered(activity)) ?: return
        config.persist(activity)
        val current = NNDevClient.shared
        if (current != null && current.config == config && current.activity === activity) return
        NNDevClient.start(config, activity)
    }
}

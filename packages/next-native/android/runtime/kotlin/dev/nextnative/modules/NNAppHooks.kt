// The app's lifecycle for native modules (SPEC §4.9.1), the twin of ios/Runtime/Modules/NNAppHooks.swift: a module
// class whose companion object implements NNAppHooks gets these callbacks (its instances are made on first use from JS,
// too late for launch). The build lists those companions in NNGeneratedHooks.appHooks (src/compiler/native.ts), found by
// name as the module table is, and generated only when a module has hooks: an app without them runs no hook code (one
// class lookup that fails at launch). Main thread. NNModuleEvents.emit fires a DOM event on
// the page's `window` (JS: a CustomEvent, `detail` the JSON value) through the web runtime's __nnWebEvent channel.

package dev.nextnative.modules

import android.app.Activity
import android.content.Intent
import android.util.Log
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.js.NNIslands

interface NNAppHooks {
    /** The activity is created (a cold launch, or again after the system ended it), before the first screen;
     *  `intent` is the one that started it. */
    fun onLaunch(activity: Activity, intent: Intent?) {}
    /** onLaunch, knowing whether the system made the activity again from its saved state (`restored`: savedInstanceState
     *  != null, the app reopened from Recents or its icon after the system ended its process): `intent` is then the
     *  task's first intent again, not a new one (Android 37 restores it without FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY).
     *  Default: onLaunch(activity, intent). */
    fun onLaunch(activity: Activity, intent: Intent?, restored: Boolean) = onLaunch(activity, intent)
    /** An intent reaches the running app (MainActivity.onNewIntent: a deep link, a notification's tap), or the launch
     *  intent carries a URL (after onLaunch, as iOS's open(_:) gets a cold launch's URL); true when the module handled
     *  it (the navigator then ignores it). */
    fun onNewIntent(activity: Activity, intent: Intent): Boolean = false
    /** The activity comes to the foreground (onStart; also at launch). */
    fun onForeground(activity: Activity) {}
    /** The activity went to the background (onStop). */
    fun onBackground(activity: Activity) {}
}

object NNAppHookRegistry {
    private val hooks: List<NNAppHooks> by lazy {
        try {
            val c = Class.forName("dev.nextnative.generated.NNGeneratedHooks")
            @Suppress("UNCHECKED_CAST")
            (c.getMethod("getAppHooks").invoke(c.getField("INSTANCE").get(null)) as? List<NNAppHooks>) ?: emptyList()
        } catch (e: ClassNotFoundException) {
            emptyList() // no module has hooks
        } catch (e: Throwable) {
            Log.w("next-native", "NNGeneratedHooks: $e")
            emptyList()
        }
    }

    fun launch(activity: Activity, intent: Intent?, restored: Boolean) {
        NNAppLinks.app = activity.packageName
        hooks.forEach { it.onLaunch(activity, intent, restored) }
    }
    /** True when a module handled `intent`. */
    fun newIntent(activity: Activity, intent: Intent): Boolean = hooks.any { it.onNewIntent(activity, intent) }
    fun foreground(activity: Activity) = hooks.forEach { it.onForeground(activity) }
    fun background(activity: Activity) = hooks.forEach { it.onBackground(activity) }
}

/** Native → page JS for modules. */
object NNModuleEvents {
    /** Fires `type` as a CustomEvent on the page's `window` with `detail` (a JSON value: null, String, Number, Boolean,
     *  List, Map). Any thread. Dropped when no page JS runs yet (keep state in the module for JS to read); a detail that
     *  is not JSON is dropped with a log line, as on iOS (a module result's rule: E_RESULT). */
    fun emit(type: String, detail: Any? = null) {
        val json = NNModuleRegistry.jsonOrNull(mapOf("type" to type, "detail" to detail))
            ?: return run { Log.w("next-native", "NNModuleEvents.emit($type): its detail is not a JSON value; not sent") }
        NNCore.post { NNIslands.web?.emitModule(json) }
    }
}

/** Module → app navigation: the route a notification's tap opens, for instance (iOS NNAppLinks). */
object NNAppLinks {
    internal var app: String? = null // the application id (NNAppHookRegistry.launch)
    private var pending: String? = null

    /** Opens `href` in the app: a route path (`/orders/42?x`) or a URL of the app's scheme (`nn-<application id>://orders/42`).
     *  Before the first screen (a hook's onLaunch / onNewIntent for the launch intent: a notification's tap that started
     *  the app) it becomes the first screen's route, as a cold launch's deep link; later it opens as a deep link does (in
     *  the tab it belongs to). False for any other URL (a module opens those itself). Main thread. */
    fun open(href: String): Boolean {
        val app = app ?: return false
        val path = href.startsWith("/") && !href.startsWith("//") && !href.startsWith("/\\")
        // a route path as a link's (iOS: not through `nn-<id>://`, where its first segment would be the URL's authority)
        val route = (if (path) NNNavigator.route(dev.nextnative.nav.NNBasePath.routeIfBelow(href.substringBefore('#')), "/")
                     else NNNavigator.deepLinkRoute(android.net.Uri.parse(href), app)) ?: return false
        if (NNNavigator.started) NNNavigator.openDeepLink(route) else pending = route
        return true
    }

    /** The pending route, once (MainActivity's first screen; NNNavigator.start for one opened after it took its route). */
    fun takePending(): String? = pending.also { pending = null }
}

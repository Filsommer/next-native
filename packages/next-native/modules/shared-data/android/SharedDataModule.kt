// `next-native/shared-data` on Android (the twin of ../ios/SharedDataModule.swift; src/compiler/extension-targets.ts):
// values the app shares with its targets in native/android/targets (a home-screen widget's AppWidgetProvider runs in
// the app's process, so it reads the same SharedPreferences, "nn-shared-data": each value the JSON text JS passed;
// NNSharedData decodes it). `reloadWidgets` sends the app's providers ACTION_APPWIDGET_UPDATE (their onUpdate).
// A share target (kind "share": an <activity-alias> of the app's activity with an ACTION_SEND filter and the route in
// its meta-data) opens its route with the shared text as the query, as iOS's built-in share extension does
// (ios/Targets/NNShareViewController.swift). Compiled into an app only when it has Android targets.

package dev.nextnative.modules.shareddata

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import dev.nextnative.modules.NNAppHooks
import dev.nextnative.modules.NNAppLinks
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNModuleError
import dev.nextnative.modules.NNPromise
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** The app's shared values for its own Kotlin (a widget's provider): what JS stored with `set(key, value)`. */
object NNSharedData {
    fun prefs(context: Context) = context.getSharedPreferences("nn-shared-data", Context.MODE_PRIVATE)

    /** The JSON value under `key` (String, Int / Long / Double, Boolean, JSONObject, JSONArray, JSONObject.NULL), null
     *  when there is none. */
    fun value(context: Context, key: String): Any? = prefs(context).getString(key, null)?.let { runCatching { JSONTokener(it).nextValue() }.getOrNull() }
    fun string(context: Context, key: String): String? = value(context, key) as? String
    fun number(context: Context, key: String): Double? = (value(context, key) as? Number)?.toDouble()

    /** Stores a JSON value (String, Number, Boolean, Map, List, null removes it) for JS's `get`. */
    fun set(context: Context, key: String, value: Any?) {
        if (value == null) return prefs(context).edit().remove(key).apply()
        val text = JSONArray().put(JSONObject.wrap(value)).toString()
        prefs(context).edit().putString(key, text.substring(1, text.length - 1)).apply()
    }

    /** ACTION_APPWIDGET_UPDATE to the app's widget providers that have widgets on a home screen (`provider`: one class,
     *  by its simple or full name; null: all). */
    fun reloadWidgets(context: Context, provider: String? = null) {
        val manager = AppWidgetManager.getInstance(context) ?: return
        for (info in manager.getInstalledProvidersForPackage(context.packageName, null)) {
            val c = info.provider
            if (provider != null && c.className != provider && c.className.substringAfterLast('.') != provider) continue
            val ids = manager.getAppWidgetIds(c)
            if (ids.isEmpty()) continue
            context.sendBroadcast(Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE).setComponent(c).putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids))
        }
    }

    /** A share target's intent (ACTION_SEND to an <activity-alias> with the route in its meta-data) → its route, with
     *  `url`, `text` and `title` as the query (the shared text is the URL when it is one), kept under "share" too. */
    internal fun shareRoute(activity: Activity, intent: Intent): String? {
        if (intent.action != Intent.ACTION_SEND) return null
        val component = intent.component ?: return null
        val route = try {
            activity.packageManager.getActivityInfo(component, PackageManager.GET_META_DATA).metaData?.getString("dev.nextnative.share.route")
        } catch (e: PackageManager.NameNotFoundException) { null } ?: return null
        var text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        val title = (intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT) ?: intent.getCharSequenceExtra(Intent.EXTRA_TITLE))?.toString()?.takeIf { it.isNotEmpty() }
        var url: String? = null
        val trimmed = text?.trim()
        if (trimmed != null && Regex("^https?://\\S+$").matches(trimmed)) { url = trimmed; text = null }
        val shared = sortedMapOf<String, String>().apply { url?.let { put("url", it) }; text?.let { put("text", it) }; title?.let { put("title", it) } }
        set(activity, "share", shared)
        return route + if (shared.isEmpty()) "" else shared.entries.joinToString("&", "?") { "${it.key}=${Uri.encode(it.value)}" }
    }
}

class SharedDataModule(private val context: NNModuleContext) : NNModule {
    companion object : NNAppHooks {
        const val moduleName = "SharedData"

        // a share that started the app: only for a fresh activity. One the system makes again from its saved state (the
        // app reopened from Recents or its icon after its process ended) gets the task's first intent, the old share,
        // again, without FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY (Android 37: flg=0x10000000)
        override fun onLaunch(activity: Activity, intent: Intent?, restored: Boolean) {
            if (intent == null || restored) return
            NNSharedData.shareRoute(activity, intent)?.let { NNAppLinks.open(it) }
        }

        override fun onNewIntent(activity: Activity, intent: Intent): Boolean =
            NNSharedData.shareRoute(activity, intent)?.let { NNAppLinks.open(it) } ?: false
    }

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        val key = args.getOrNull(0) as? String
        val app = context.context
        when (method) {
            "get" -> promise.resolve(NNSharedData.prefs(app).getString(key ?: throw NNModuleError("E_ARGS", "SharedData.get: expected a string key"), null))
            "set" -> {
                val json = args.getOrNull(1) as? String
                if (key == null || json == null) throw NNModuleError("E_ARGS", "SharedData.set: expected a key and a JSON text")
                NNSharedData.prefs(app).edit().putString(key, json).apply()
                promise.resolve(null)
            }
            "remove" -> {
                NNSharedData.prefs(app).edit().remove(key ?: throw NNModuleError("E_ARGS", "SharedData.remove: expected a string key")).apply()
                promise.resolve(null)
            }
            "reloadWidgets" -> { NNSharedData.reloadWidgets(app, key); promise.resolve(null) }
            "group" -> promise.resolve(null) // (iOS: the App Group; Android's targets are the app itself)
            else -> throw NNModuleError("E_NO_METHOD", "SharedData.$method does not exist")
        }
    }
}

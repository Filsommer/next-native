// @next-native/push on Android (the Kotlin twin of native/ios/PushModule.swift; the same JS contract,
// src/client.native.js): the POST_NOTIFICATIONS permission (Android 13+), the FCM registration token, foreground
// display, a tap → the message's `navigate` route (cold and running). Built only on the framework's public package
// mechanism (SPEC §4.9.1): an NNModule whose companion is NNAppHooks (launch / new intents carry FCM's tap extras),
// NNModuleContext.requestPermissions, NNModuleEvents (→ CustomEvents on `window`), NNAppLinks.open.
//
// Firebase's options come from string resources `next-native-push android` generates from google-services.json into the
// app's native/android/res (nn_push_app_id, _sender_id, _api_key, _project_id, _storage_bucket). They are not the
// google-services plugin's names on purpose: FirebaseInitProvider (firebase-common's manifest) finds no google_app_id
// and returns at once, so Firebase is not initialized at every launch (its eager components cost 150-400 ms on a loaded
// emulator); the module builds FirebaseOptions and initializes Firebase on first use: subscribe / getSubscription once
// subscribed, and PushService when a message or a token arrives (a process FCM starts). Auto-init is off (the manifest
// fragment): an app that never subscribed makes no Firebase call.
//
// Message (the sender's src/server/fcm.js): `notification` {title, body}, `data` {navigate, data (JSON text), title,
// body}: FCM shows `notification` itself while the app is in the background (the default channel below); in the
// foreground FCM calls onMessageReceived and the module shows it.
//
// A tap reaches PushTapActivity, which is not exported: the module's notifications point there, and PushService sets
// FCM's click_action to it for the ones FCM shows. It checks the tap's extras, keeps the tap, and brings MainActivity up,
// whose hooks open it. MainActivity itself is exported with a BROWSABLE filter: a tap's extras there could come from any
// app or web page (an `intent:` link with S.nn.push.id / S.navigate forged a click and opened any URL in the browser;
// review-2 #6), so the module no longer reads them there. A `navigate` URL of another site opens nothing by itself (the
// click event has it with `opened: false`; the app may open it), as on iOS.
package dev.nextnative.push

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FcmBroadcastProcessor
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import dev.nextnative.modules.NNAppHooks
import dev.nextnative.modules.NNAppLinks
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNModuleError
import dev.nextnative.modules.NNModuleEvents
import dev.nextnative.modules.NNPromise
import org.json.JSONArray
import org.json.JSONObject

class PushModule(private val ctx: NNModuleContext) : NNModule {
    companion object : NNAppHooks {
        const val moduleName = "Push"

        override fun onLaunch(activity: Activity, intent: Intent?) {
            // a tap that started the app (PushTapActivity kept it): its route is the first screen (NNAppLinks.open before
            // the first screen)
            PushState.takeTap(activity)
        }
        override fun onNewIntent(activity: Activity, intent: Intent): Boolean = PushState.takeTap(activity)
    }

    override fun callSync(method: String, args: List<Any?>): Any? = when (method) {
        "permission" -> PushState.permission(ctx.context) // Notification.permission is synchronous on the web
        else -> throw NNModuleError("E_NO_SYNC", "Push.$method has no synchronous variant")
    }

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        val c = ctx.context
        val options = args.firstOrNull() as? Map<*, *> ?: emptyMap<String, Any?>()
        when (method) {
            "requestPermission" -> requestPermission { promise.resolve(it) }
            "queryPermission" -> promise.resolve(PushState.permission(c))
            "subscribe" -> {
                (options["origin"] as? String)?.let { PushState.prefs(c).edit().putString("origin", it).apply() }
                requestPermission { state ->
                    // the web's rule: a push subscription needs the notification permission (userVisibleOnly)
                    if (state != "granted") return@requestPermission promise.reject("NotAllowedError",
                        "push: notifications are ${if (state == "denied") "denied (Settings > Apps > Notifications)" else "not allowed"}")
                    val fcm = PushState.messaging(c) ?: return@requestPermission promise.reject("E_CONFIG", PushState.NO_CONFIG)
                    PushState.prefs(c).edit().putBoolean("subscribed", true).apply()
                    fcm.isAutoInitEnabled = true // FCM keeps the token fresh from now on (onNewToken)
                    PushState.token(c, fcm, promise)
                }
            }
            "getSubscription" -> {
                if (!PushState.prefs(c).getBoolean("subscribed", false)) return promise.resolve(null)
                val fcm = PushState.messaging(c) ?: return promise.resolve(null)
                PushState.token(c, fcm, promise)
            }
            "unsubscribe" -> {
                PushState.prefs(c).edit().putBoolean("subscribed", false).apply()
                val fcm = PushState.messaging(c) ?: return promise.resolve(true)
                fcm.isAutoInitEnabled = false
                fcm.deleteToken().addOnCompleteListener { t ->
                    PushState.lastToken = null
                    if (t.isSuccessful) promise.resolve(true) else promise.reject("E_UNSUBSCRIBE", "push: ${t.exception?.message}")
                }
            }
            "setForeground" -> { PushState.showInForeground = args.firstOrNull() != "hide"; promise.resolve(true) }
            // Android has no app badge count (launchers show a dot per notification): a no-op, false
            "setBadge" -> promise.resolve(false)
            "last" -> promise.resolve(mapOf("received" to PushState.lastReceived, "clicked" to PushState.lastClicked))
            "takeClick" -> promise.resolve(PushState.takeUnseenClick()) // a click no listener saw (a cold launch's)
            // Test builds only (a debuggable APK): hands an FCM message to FCM's own receiver path as Google Play
            // services would (FcmBroadcastProcessor → FirebaseMessagingService: shown by FCM in the background,
            // onMessageReceived in the foreground), after `delayMs` (time to send the app to the background).
            "testDeliver" -> {
                if (c.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) return promise.reject("E_NO_METHOD", "Push.testDeliver: debuggable builds only")
                val message = options["message"] as? Map<*, *> ?: emptyMap<String, Any?>()
                val delay = (options["delayMs"] as? Number)?.toLong() ?: 0L
                Handler(Looper.getMainLooper()).postDelayed({
                    val intent = Intent("com.google.android.c2dm.intent.RECEIVE").setPackage(c.packageName)
                    for ((k, v) in message) if (k is String && v != null) intent.putExtra(k, v.toString())
                    Log.i("next-native", "push: testDeliver ${intent.getStringExtra("google.message_id")}")
                    FcmBroadcastProcessor(c).process(intent)
                }, delay)
                promise.resolve(true)
            }
            else -> promise.reject("E_NO_METHOD", "Push.$method does not exist")
        }
    }

    private fun requestPermission(done: (String) -> Unit) {
        val c = ctx.context
        PushState.channel(c)
        if (Build.VERSION.SDK_INT < 33 || PushState.permission(c) == "granted") return done(PushState.permission(c))
        ctx.requestPermissions(arrayOf(PushState.POST)) {
            PushState.prefs(c).edit().putBoolean("asked", true).apply()
            val state = PushState.permission(c)
            NNModuleEvents.emit("nn-push:permissionchange", state)
            done(state)
        }
    }
}

/** FCM's entry point: declared in the package's manifest fragment with a priority above FirebaseMessagingService's own. */
class PushService : FirebaseMessagingService() {
    override fun onCreate() {
        PushState.firebase(applicationContext) // before FCM handles anything in a process it started
        super.onCreate()
    }

    /** A message, before FCM shows it: its tap opens PushTapActivity (click_action, which FCM resolves in this package),
     *  not the launcher activity (exported). A sender's own click_action is replaced: `navigate` says where a tap goes. */
    override fun handleIntent(intent: Intent) {
        if (intent.action == "com.google.android.c2dm.intent.RECEIVE" || intent.action == "com.google.firebase.messaging.RECEIVE_DIRECT_BOOT") {
            intent.removeExtra("gcm.notification.click_action")
            intent.putExtra("gcm.n.click_action", PushState.TAP)
        }
        super.handleIntent(intent)
    }

    override fun onNewToken(token: String) {
        Handler(Looper.getMainLooper()).post { PushState.newToken(applicationContext, token) }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        Handler(Looper.getMainLooper()).post { PushState.received(applicationContext, message) }
    }
}

/** A notification's tap, the only way a tap gets in: not exported (only this app's PendingIntents start it: FCM's, built
 *  in this process, and the module's). No window (Theme.NoDisplay): it keeps the tap and starts MainActivity. */
class PushTapActivity : Activity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        PushState.tapped(this, intent)
        // a new intent to the app's activity (an action of its own, so a running one gets onNewIntent, not just the front)
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            startActivity(Intent(PushState.OPEN).setComponent(launch.component).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }
}

/** The module's state (main thread), shared by the module, its hooks and the service. */
internal object PushState {
    const val POST = "android.permission.POST_NOTIFICATIONS"
    const val TAP = "dev.nextnative.push.TAP" // PushTapActivity's action (FCM's click_action)
    const val OPEN = "dev.nextnative.push.OPEN" // its intent to MainActivity
    const val CHANNEL = "default"
    const val NO_CONFIG = "push: this build has no Firebase configuration (run `npx next-native-push android` beside google-services.json, then rebuild)"

    var showInForeground = true
    var lastToken: String? = null
    var lastReceived: Map<String, Any?>? = null
    var lastClicked: Map<String, Any?>? = null
    private var clickSeen = true
    /** The tap PushTapActivity kept for MainActivity's hooks. */
    private var pendingTap: Map<String, Any?>? = null

    fun prefs(c: Context) = c.getSharedPreferences("nn-push", Context.MODE_PRIVATE)

    fun permission(c: Context): String {
        val enabled = c.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        if (enabled && (Build.VERSION.SDK_INT < 33 || c.checkSelfPermission(POST) == PackageManager.PERMISSION_GRANTED)) return "granted"
        // below 13 notifications are on unless turned off in Settings; 13+: off until the app asked
        return if (Build.VERSION.SDK_INT < 33 || prefs(c).getBoolean("asked", false)) "denied" else "default"
    }

    /** The app's default notification channel ("Notifications"; FCM's default_notification_channel_id too). */
    fun channel(c: Context) {
        val nm = c.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL) != null) return
        val name = c.resources.getIdentifier("nn_push_channel_name", "string", c.packageName).takeIf { it != 0 }?.let(c::getString) ?: "Notifications"
        nm.createNotificationChannel(NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_HIGH))
    }

    /** The default FirebaseApp, initialized here from the generated resources on first use; null without them. */
    fun firebase(c: Context): FirebaseApp? {
        FirebaseApp.getApps(c).firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }?.let { return it }
        val r = c.resources
        val v = { name: String -> r.getIdentifier("nn_push_$name", "string", c.packageName).takeIf { it != 0 }?.let(r::getString) }
        val options = FirebaseOptions.Builder().setApplicationId(v("app_id") ?: return null).setApiKey(v("api_key") ?: return null)
            .setProjectId(v("project_id") ?: return null).setGcmSenderId(v("sender_id")).setStorageBucket(v("storage_bucket")).build()
        return try { FirebaseApp.initializeApp(c, options) } catch (e: IllegalStateException) { FirebaseApp.getInstance() }
    }

    /** FirebaseMessaging, or null when the build has no Firebase configuration. */
    fun messaging(c: Context): FirebaseMessaging? =
        if (firebase(c) == null) null
        else try { FirebaseMessaging.getInstance() } catch (e: IllegalStateException) { Log.w("next-native", "push: $e"); null }

    fun token(c: Context, fcm: FirebaseMessaging, promise: NNPromise) {
        fcm.token.addOnCompleteListener { t ->
            // t.result throws for a failed task: read it only after isSuccessful (a bad configuration, no network)
            val token = (if (t.isSuccessful) t.result else null).takeIf { !it.isNullOrEmpty() }
                ?: return@addOnCompleteListener promise.reject("E_REGISTER", "push: no FCM token: ${t.exception?.message ?: "empty"}")
            lastToken = token
            promise.resolve(json(c, token))
        }
    }

    fun newToken(c: Context, token: String) {
        val changed = lastToken != null && lastToken != token
        lastToken = token
        if (changed && prefs(c).getBoolean("subscribed", false)) NNModuleEvents.emit("nn-push:subscriptionchange", json(c, token))
    }

    private fun json(c: Context, token: String): Map<String, Any?> {
        val project = FirebaseApp.getInstance().options.projectId ?: ""
        return mapOf("platform" to "android", "token" to token, "topic" to c.packageName, "environment" to "production",
            "endpoint" to "fcm://$project/$token?app=${c.packageName}")
    }

    // MARK: delivery

    fun received(c: Context, m: RemoteMessage) {
        val n = m.notification
        val data = m.data
        val info = describe(m.messageId, n?.title ?: data["title"], n?.body ?: data["body"], data["navigate"], data["data"], m.sentTime)
        lastReceived = info
        NNModuleEvents.emit("nn-push:notification", info)
        // FCM calls this for a notification message only while the app is in the foreground (in the background it shows
        // it itself); a data-only message is the app's to handle (onNotification), never shown
        val shown = n != null && showInForeground
        if (shown) show(c, m.messageId ?: "${System.currentTimeMillis()}", n!!.title, n.body, data, n.tag)
        Log.i("next-native", "push: received ${m.messageId} in the foreground, shown=$shown")
    }

    private fun show(c: Context, id: String, title: String?, body: String?, data: Map<String, String>, tag: String?) {
        channel(c)
        val launch = Intent(c, PushTapActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        for ((k, v) in data) launch.putExtra(k, v)
        launch.putExtra("nn.push.id", id)
        title?.let { launch.putExtra("title", it) }
        body?.let { launch.putExtra("body", it) }
        val pending = PendingIntent.getActivity(c, id.hashCode(), launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = Notification.Builder(c, CHANNEL).setSmallIcon(icon(c)).setContentTitle(title).setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body)).setAutoCancel(true).setContentIntent(pending).build()
        c.getSystemService(NotificationManager::class.java).notify(tag ?: id, 0, notification)
    }

    private fun icon(c: Context): Int =
        c.resources.getIdentifier("nn_push_icon", "drawable", c.packageName).takeIf { it != 0 } ?: c.applicationInfo.icon

    /** PushTapActivity's intent (FCM's: the message's data as extras and google.message_id; the module's own: nn.push.id):
     *  checked (strings of a message's size) and kept for MainActivity's hooks (takeTap). */
    fun tapped(c: Context, intent: Intent) {
        val extras = try { intent.extras } catch (e: RuntimeException) { null } ?: return // a Parcelable not of this app's
        val text = { k: String, max: Int -> (extras.get(k) as? String)?.takeIf { it.length <= max } }
        val id = text("nn.push.id", 256) ?: text("google.message_id", 256) ?: return
        if (!firstTap(c, id)) return // a tap is handled once
        val info = describe(id, text("title", 4096), text("body", 4096), text("navigate", 4096), text("data", 4096),
            extras.get("google.sent_time")?.toString()?.toLongOrNull() ?: 0L).toMutableMap()
        info["action"] = "default"
        pendingTap = info
    }

    /** The tap PushTapActivity kept: its route opens, the click event goes out. True when there was one. */
    fun takeTap(activity: Activity): Boolean {
        val info = pendingTap?.toMutableMap() ?: return false
        pendingTap = null
        info["opened"] = (info["navigate"] as? String)?.let { open(activity, it) } ?: false
        lastClicked = info
        clickSeen = false
        // (the path only: a query or fragment may carry a token, an invite code; logcat keeps it)
        Log.i("next-native", "push: click ${(info["navigate"] as? String)?.substringBefore('?')?.substringBefore('#') ?: "-"} opened=${info["opened"]}")
        // a running page's listeners get it now; a cold launch's page asks for it (takeClick) when it adds one
        NNModuleEvents.emit("nn-push:click", info)
        return true
    }

    /** False when this message's tap was handled before, in this process or an earlier one (a notification's tap
     *  delivered twice). The last 32 ids, in the module's prefs. */
    private fun firstTap(c: Context, id: String): Boolean {
        val p = prefs(c)
        val ids = p.getString("handled", "")!!.split('\n').filter { it.isNotEmpty() }
        if (id in ids) return false
        // commit, not apply: the process may end right after the tap (HOME, the system reclaims it)
        p.edit().putString("handled", (ids.takeLast(31) + id).joinToString("\n")).commit()
        return true
    }

    fun takeUnseenClick(): Map<String, Any?>? {
        if (clickSeen) return null
        clickSeen = true
        return lastClicked
    }

    /** A route path, a URL of the page's origin or of the app's scheme → the app (NNAppLinks). Another URL opens nothing
     *  (no silent ACTION_VIEW of a payload's URL): the click event carries it, `opened: false`. */
    private fun open(activity: Activity, navigate: String): Boolean {
        var href = navigate
        val url = Uri.parse(navigate)
        val scheme = url.scheme?.lowercase()
        if (scheme == "http" || scheme == "https") {
            val origin = prefs(activity).getString("origin", null)?.let(Uri::parse)
            if (origin == null || !sameOrigin(url, origin)) return false
            href = (url.encodedPath?.takeIf { it.isNotEmpty() } ?: "/") + (url.encodedQuery?.let { "?$it" } ?: "")
        }
        return NNAppLinks.open(href)
    }

    private fun sameOrigin(a: Uri, b: Uri): Boolean {
        val port = { u: Uri -> if (u.port >= 0) u.port else if (u.scheme?.lowercase() == "https") 443 else 80 }
        return a.scheme?.lowercase() == b.scheme?.lowercase() && a.host?.lowercase() == b.host?.lowercase() && port(a) == port(b)
    }

    private fun describe(id: String?, title: String?, body: String?, navigate: String?, data: String?, sent: Long): Map<String, Any?> {
        val info = linkedMapOf<String, Any?>("id" to (id ?: ""), "title" to (title ?: ""), "body" to (body ?: ""), "timestamp" to sent)
        navigate?.let { info["navigate"] = it }
        // `data` travels as JSON text (FCM data values are strings): parsed back to the sender's value
        data?.let { text -> parse(text)?.let { info["data"] = it } }
        return info
    }

    private fun parse(text: String): Any? = try { plain(JSONArray("[$text]").get(0)) } catch (e: Exception) { null }

    private fun plain(v: Any?): Any? = when (v) {
        is JSONObject -> v.keys().asSequence().associateWith { plain(v.get(it)) }
        is JSONArray -> (0 until v.length()).map { plain(v.get(it)) }
        JSONObject.NULL -> null
        else -> v
    }
}

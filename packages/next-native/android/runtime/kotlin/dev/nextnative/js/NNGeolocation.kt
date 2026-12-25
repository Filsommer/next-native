// navigator.geolocation's native half on Android, the twin of ios/Runtime/JS/Web/iOS/NNGeolocation.swift (the request
// logic lives in src/runtime/web/geolocation.js). `__nnWeb.geo(op, highAccuracy)`: "state" → "granted" | "denied" |
// "prompt"; "start" asks for the permission when it was never asked (NNPermissions: FINE + COARSE, the user may pick
// approximate), then reports positions; "stop". Reports `__nnWebEvent("geo", …)`: {permission}, {position}, {error: 2}.
//
// Use framework LocationManager, without Play services. API 31+ prefers fused, API 29–30 network and/or GPS.
// An enabled network provider need not produce a fix. With precise access, race a quiet provider against a
// bounded GPS request for the first fix. A denial is remembered (the app does not
// prompt again; the system settings can grant it) until the permission is granted. No permission in the manifest
// (next-native.config.json `permissions.location`) = denied, with a log line. Web islands' WebViews follow the same
// permission (`islandChrome`), and their getUserMedia({audio}) the app's RECORD_AUDIO (`permissions.microphone`).

package dev.nextnative.js

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import dev.nextnative.app.NNActivityResults
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNPermissions
import dev.nextnative.runtime.NNFileProvider
import dev.nextnative.web.NNWebIslands

class NNGeolocation(private val context: Context?, private val callJS: (String, Array<Any?>) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private var wanted: Boolean? = null // main: the accuracy JS wants, null when stopped
    private var running: Boolean? = null // main: the accuracy updates run at
    private var listener: LocationListener? = null
    private var firstFix: Runnable? = null
    private var gpsListener: LocationListener? = null

    /** nn-core (NNWebBridge "geo"). */
    fun call(args: Array<Any?>): Any? {
        when (args.getOrNull(0)) {
            "start" -> { val high = args.getOrNull(1) == true; main.post { start(high) } }
            "stop" -> main.post { wanted = null; stopUpdates() }
        }
        return state(context)
    }

    private fun start(high: Boolean) {
        val c = context ?: return
        wanted = high
        when (state(c)) {
            "granted" -> startUpdates(c, high)
            "prompt" -> ask(c) { ok ->
                emit(mapOf("permission" to if (ok) "granted" else "denied"))
                wanted?.let { if (ok) startUpdates(c, it) }
            }
            else -> if (!declared(c)) Log.w(TAG, MISSING)
        }
    }

    private fun startUpdates(c: Context, high: Boolean) {
        if (running == high) return
        stopUpdates()
        val lm = c.getSystemService(LocationManager::class.java) ?: return emit(mapOf("error" to 2.0))
        val l = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                if (listener !== this) return // an update queued before stop or an accuracy change
                cancelFirstFix(lm)
                emit(mapOf("position" to position(location)))
            }
            // abstract on API 29 (default methods from API 30)
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
            @Deprecated("Deprecated in Java") override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        }
        var directGPS = false
        try {
            // no network location (an emulator, a phone without it): balanced would never get a fix, so GPS
            val gps = high || !lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
            if (Build.VERSION.SDK_INT >= 31 && lm.hasProvider(LocationManager.FUSED_PROVIDER)) {
                val quality = if (gps) LocationRequest.QUALITY_HIGH_ACCURACY else LocationRequest.QUALITY_BALANCED_POWER_ACCURACY
                lm.requestLocationUpdates(LocationManager.FUSED_PROVIDER, LocationRequest.Builder(1000L).setQuality(quality).build(), c.mainExecutor, l)
            } else {
                val fine = c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                val providers = lm.allProviders.filter { (it == LocationManager.NETWORK_PROVIDER && lm.isProviderEnabled(it)) || (it == LocationManager.GPS_PROVIDER && fine && gps) }
                if (providers.isEmpty()) return emit(mapOf("error" to 2.0))
                directGPS = LocationManager.GPS_PROVIDER in providers
                for (p in providers) lm.requestLocationUpdates(p, 1000L, 0f, l, Looper.getMainLooper())
            }
        } catch (e: SecurityException) { // revoked meanwhile
            lm.removeUpdates(l)
            return emit(mapOf("permission" to "denied"))
        } catch (e: IllegalArgumentException) {
            lm.removeUpdates(l)
            return emit(mapOf("error" to 2.0))
        }
        listener = l
        running = high
        // Keep the subscription for watches when the user turns location services back on.
        if (!lm.isLocationEnabled) return emit(mapOf("error" to 2.0))
        if (!directGPS && c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            firstFix = Runnable {
                if (listener !== l || !lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) return@Runnable
                // Leave the primary subscription in place. Drop GPS as soon as either source
                // answers, or after a bounded interval even for an indefinitely running watch.
                val once = object : LocationListener by l {
                    override fun onLocationChanged(location: Location) {
                        if (gpsListener === this) l.onLocationChanged(location)
                    }
                }
                try {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, once, Looper.getMainLooper())
                    gpsListener = once
                    firstFix = Runnable { cancelFirstFix(lm) }.also { main.postDelayed(it, 12_000) }
                } catch (_: SecurityException) {
                    if (state(c) == "denied") emit(mapOf("permission" to "denied"))
                } catch (_: IllegalArgumentException) { /* GPS disappeared. Keep the primary request. */ }
            }.also { main.postDelayed(it, 3_000) }
        }
    }

    private fun cancelFirstFix(lm: LocationManager) {
        firstFix?.let { main.removeCallbacks(it) }
        firstFix = null
        gpsListener?.let { lm.removeUpdates(it) }
        gpsListener = null
    }

    private fun stopUpdates() {
        val l = listener ?: return
        listener = null
        running = null
        context?.getSystemService(LocationManager::class.java)?.let { lm ->
            cancelFirstFix(lm)
            lm.removeUpdates(l)
        }
    }

    private fun emit(value: Map<String, Any?>) {
        val json = NNJSONWriter.write(value)
        NNCore.post { callJS("__nnWebEvent", arrayOf("geo", json)) }
    }

    companion object {
        private const val TAG = "next-native"
        private const val MISSING = "navigator.geolocation needs the location permission: add \"permissions\": {\"location\": \"<why the app needs it>\"} " +
            "to next-native.config.json and rebuild (none in the manifest: requests fail with PERMISSION_DENIED)"
        private val LOCATION = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        private const val PREFS = "nn-permissions"
        private const val DENIED = "location-denied"
        @Volatile private var declaredCache: Boolean? = null
        private var asking: MutableList<(Boolean) -> Unit>? = null

        /** Any thread. */
        fun state(c: Context?): String {
            c ?: return "denied"
            if (!declared(c)) return "denied"
            if (LOCATION.any { c.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) return "granted"
            return if (c.getSharedPreferences(PREFS, 0).getBoolean(DENIED, false)) "denied" else "prompt"
        }

        private fun declared(c: Context): Boolean = declaredCache ?: try {
            @Suppress("DEPRECATION")
            c.packageManager.getPackageInfo(c.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions?.contains(Manifest.permission.ACCESS_COARSE_LOCATION) == true
        } catch (e: Exception) { false }.also { declaredCache = it }

        /** Main: the system prompt (one at a time; callers that come meanwhile share its answer); remembers a denial. */
        fun ask(c: Context, done: (Boolean) -> Unit) {
            asking?.let { it.add(done); return }
            asking = mutableListOf(done)
            NNPermissions.request(LOCATION) { answers ->
                val ok = answers.values.any { it }
                // no answer (no activity, an interrupted prompt) is not a denial
                if (answers.isNotEmpty()) c.getSharedPreferences(PREFS, 0).edit().putBoolean(DENIED, !ok).apply()
                val callbacks = asking.orEmpty()
                asking = null
                callbacks.forEach { it(ok) }
            }
        }

        private fun position(l: Location): Map<String, Any?> = mapOf(
            "latitude" to l.latitude, "longitude" to l.longitude, "accuracy" to l.accuracy.toDouble(), // 0 when unknown, as Chrome
            "altitude" to if (l.hasAltitude()) l.altitude else null, // WGS 84 ellipsoid, as the spec
            "altitudeAccuracy" to if (l.hasVerticalAccuracy()) l.verticalAccuracyMeters.toDouble() else null,
            "heading" to if (l.hasBearing()) l.bearing.toDouble() else null,
            "speed" to if (l.hasSpeed()) l.speed.toDouble() else null,
            "timestamp" to l.time.toDouble(),
        )

        /** Web islands' WebViews (NNWebIslands.newPage): a page's geolocation follows the app's permission, prompting through
         *  the same path as a native page (WebView itself has no prompt); only the islands' own origin may ask. The page
         *  dialogs stay as without a client: alert/confirm/prompt/beforeunload answered as dismissed. */
        val islandChrome: WebChromeClient by lazy {
            object : WebChromeClient() {
                // WebView cancels file inputs by default. As in NNPickers, any app can answer the intent.
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                    if (!NNWebIslands.admits(view) || (params.mode != FileChooserParams.MODE_OPEN && params.mode != FileChooserParams.MODE_OPEN_MULTIPLE)) return false
                    return NNActivityResults.start(params.createIntent()) { code, data ->
                        val files = if (NNWebIslands.admits(view)) FileChooserParams.parseResult(code, data)
                            ?.filter { NNFileProvider.foreignDocument(view.context, it) } else null
                        callback.onReceiveValue(files?.takeIf { it.isNotEmpty() }?.toTypedArray())
                    }
                }
                override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
                    val c = dev.nextnative.app.NNNavigator.activity
                    val own = origin.trimEnd('/') == NNWebIslands.ORIGIN
                    when (if (own && c != null) state(c) else "denied") {
                        "granted" -> callback.invoke(origin, true, false)
                        "prompt" -> ask(c!!) { ok -> callback.invoke(origin, ok, false) }
                        else -> callback.invoke(origin, false, false)
                    }
                }
                /** getUserMedia: the microphone for the islands' own origin once the app holds RECORD_AUDIO (the system's
                 *  prompt when it was never asked; the manifest has it only with `permissions.microphone`), the twin of
                 *  NNWebIslands.swift mediaCapture. The camera, another origin, no permission: deny = NotAllowedError. */
                override fun onPermissionRequest(request: PermissionRequest) {
                    val c = dev.nextnative.app.NNNavigator.activity
                    val audio = arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    if (c == null || !request.resources.contentEquals(audio) || request.origin.toString().trimEnd('/') != NNWebIslands.ORIGIN) return request.deny()
                    val record = Manifest.permission.RECORD_AUDIO
                    if (c.checkSelfPermission(record) == PackageManager.PERMISSION_GRANTED) return request.grant(audio)
                    @Suppress("DEPRECATION")
                    val declared = try { c.packageManager.getPackageInfo(c.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions?.contains(record) == true } catch (e: Exception) { false }
                    if (!declared) {
                        Log.w(TAG, "getUserMedia({audio}) in a web island needs \"permissions\": {\"microphone\": \"<why the app records>\"} in next-native.config.json (no RECORD_AUDIO: NotAllowedError)")
                        return request.deny()
                    }
                    NNPermissions.request(arrayOf(record)) { answers -> if (answers[record] == true) request.grant(audio) else request.deny() }
                }
                override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
                override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
                override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean { result.cancel(); return true }
                override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
            }
        }
    }
}

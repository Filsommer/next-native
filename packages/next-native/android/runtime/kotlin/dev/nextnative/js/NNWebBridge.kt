// The platform half of `__nnWeb` (src/runtime/web), the twin of ios/Runtime/JS/Web/NNWebHost.swift and
// NNWebPlatformIOS.swift: what the C host (nn_js_host.c) does not answer itself (it does utf8Encode/utf8Decode/zlib/
// randomBytes/randomUUID). nn-core, where JS runs; platform services are reached on main and answer back on nn-core.
//   * fetch (NNFetch, HttpURLConnection), localStorage (one JSON file per app, like iOS), crypto.subtle.digest
//     (MessageDigest), Intl (NNIntl);
//   * viewport and preferences for matchMedia/innerWidth (the screen's laid-out viewport, CSS px; dark = night mode),
//     "env" events when they change;
//   * navigator: user agent and languages, onLine (ConnectivityManager's default network), clipboard (ClipboardManager),
//     share (an ACTION_SEND chooser, ACTION_SEND_MULTIPLE for files: resolved when a target is picked, AbortError when it is dismissed);
//   * the activity's lifecycle → focus/blur/visibilitychange/pagehide/pageshow;
//   * location/history: in-app navigation (NNNavigator), history.length, "route" events after a push or pop;
//   * requestAnimationFrame: one Choreographer frame on nn-core, then `__nnWebFrame(timestamp)` here;
//   * window.Image's natural size (NNImages.header);
//   * "layout" events for ResizeObserver/IntersectionObserver (element geometry: forms/NNFormsBridge "rect");
//   * "scroll" events: the shown page scrolled or came to rest (web/window.js: the window's scroll and scrollend).
// Native never calls into JS before the bundle ran: everything arrives through nn-core's queue, after evaluation.

package dev.nextnative.js

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import dev.nextnative.app.NNActivityResults
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNHttp
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNRuntime
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.model.NNJSON
import dev.nextnative.web.NNWebIslands
import dev.nextnative.web.NNWebShell
import java.io.File
import java.security.MessageDigest

class NNWebBridge(
    private val context: Context?,
    private val bundle: NNBundle,
    /** Calls a global JS function on nn-core (`__nnWebEvent`, `__nnWebFrame`, `__nnWebResolve`…). */
    private val callJS: (String, Array<Any?>) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var frameRequested = false
    private val storage: MutableMap<String, String> by lazy { loadStorage() }
    // (fixed for this bridge's engine: Next Native Go's next project writes its own folder, dev.nextnative.app.NNDevHooks.scoped)
    private val storageFile: File? = context?.filesDir?.let { File(dev.nextnative.app.NNDevHooks.scoped(it), "nn-local-storage.json") }
    private val fetcher = NNFetch(callJS, { context?.cacheDir }) { path ->
        if (NNHttp.origin(bundle) == null) bundle.readPublicDocument(path) else null
    }
    private val sockets = HashMap<Int, NNWebSocket>() // WebSocket (js/NNWebSocket.kt) by JS id, nn-core
    private val geolocationMade = lazy { NNGeolocation(context, callJS) }
    private val geolocation by geolocationMade // navigator.geolocation (js/NNGeolocation.kt)
    private var network: ConnectivityManager.NetworkCallback? = null // main
    private var sharing = false // main: a share sheet is open (navigator.share)
    private var motion: NNMotion? = null // devicemotion / deviceorientation (js/NNMotion.kt), made on first use
    private val observing = HashSet<String>()
    private var lastEnv: String? = null

    companion object {
        /** Runs before the bundle: natives that take or return arrays cross the engine contract as JSON. */
        const val BOOT = """(function (g) {
  var w = g.__nnWeb, f = w.fetch;
  w.fetch = function (id, method, url, headers, body, options) { return f(id, method, url, JSON.stringify(headers || []), body, options); };
  g.__nnWebFetchHeadJSON = function (id, status, url, redirected, headers) { return g.__nnWebFetchHead(id, status, url, redirected, JSON.parse(headers)); };
  var p = w.pageRequest;
  w.pageRequest = function (id, headers) { return p(id, headers ? JSON.stringify(headers) : null); };
  g.__nnPageRequestJSON = function (id, method, url, headers) { return g.__nnPageRequest(id, method, url, JSON.parse(headers)); };
  g.__nnPageResponseJSON = function (id, status, url, headers) { return g.__nnPageResponse(id, status, url, JSON.parse(headers)); };
})(globalThis)"""

        fun serializeOrigin(url: String): String {
            val m = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*)://([^/?#]+)").find(url) ?: return ""
            return "${m.groupValues[1]}://${m.groupValues[2]}"
        }

        /** The page's URL for its cookies: the server origin's root (document.cookie is the origin's, path "/"). */
        fun cookieURI(origin: String): java.net.URI? = try { java.net.URI(serializeOrigin(origin) + "/") } catch (e: Exception) { null }

        /** localStorage snapshots' numbers and the newest one on disk (under `storageLock`, across a restart's two
         *  bridges): the io pool's write of an older snapshot that runs after a newer one (flushStorage, dispose, the
         *  pool's other thread) is skipped. */
        private val storageLock = Any()
        private var snapshots = 0L
        private var written = 0L
        private fun nextSnapshot() = synchronized(storageLock) { ++snapshots }

        /** sessionStorage: the app process is the "tab" (a JS reload keeps it, a cold launch starts empty). */
        private val session = LinkedHashMap<String, String>()

        /** The activity's lifecycle as web events (main → nn-core). */
        fun lifecycle(event: String) = NNCore.post { NNIslands.web?.emitLifecycle(event) }

        /** Main: the open share sheet's activity and the share's settle as dismissed (navigator.share). */
        private var openShare: Pair<java.lang.ref.WeakReference<Activity>, () -> Unit>? = null

        /** MainActivity.onDestroy (main): an activity that finishes under its share sheet (its task cleared) gets no
         *  result: the share settles as dismissed, else `sharing` stayed set and every later share was rejected
         *  ("An earlier share has not yet completed"). An activity made again (a configuration, the system ending it)
         *  gets the result: the share settles then. */
        fun activityDestroyed(a: Activity) {
            val (ref, abort) = openShare ?: return
            if (ref.get() === a && a.isFinishing && !a.isChangingConfigurations) abort()
        }
    }

    /** The JS runtime is going (NNIslands.restart): its sockets and requests (an EventSource's stream too) close with it,
     *  no event (nobody would get it). nn-core. */
    fun dispose() {
        if (frameRequested) Choreographer.getInstance().removeFrameCallback(frame)
        // localStorage as it is now, on disk before the next runtime's bridge reads it (a write still in the io pool is older)
        if (storageChanged) { saveScheduled = false; writeStorage(NNJSONWriter.write(storage), nextSnapshot()) }
        for (ws in sockets.values) ws.abort()
        sockets.clear()
        fetcher.abortAll()
        main.post { NNRecorder.run(context, "stop", "", "", {}) { _, _ -> } } // (a recording of the old runtime ends: its file is dropped with it)
        main.post { NNAudioCapture.close() } // (and its microphone capture)
        // position updates, sensors and the network callback stop with it (their late events would reach no one)
        if (geolocationMade.isInitialized()) geolocation.call(arrayOf("stop"))
        motion?.call(arrayOf("stop"))
        main.post { dev.nextnative.app.NNWakeLock.hold(false) } // (the old runtime's screen lock goes with its sentinels)
        main.post { network?.let { context?.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(it) }; network = null }
        if ("layout" in observing) NNDocument.layoutObserver = null
        if ("scroll" in observing) NNDocument.pageScrollObserver = null
        NNPageFetch.dropped(callJS) // (the runtime's requests no longer ask this context's window.fetch)
        dev.nextnative.web.NNBodyMarkup.dropped(callJS) // (its <body> markup's page goes with it)
    }

    fun call(name: String, args: Array<Any?>): Any? = when (name) {
        "ready" -> null
        // alert/confirm/prompt (window.js): nn-core waits for the answer, as a browser's renderer does (NNWebDialog)
        "dialog" -> NNWebDialog.call(args.getOrNull(0) as? String ?: "alert", args.getOrNull(1) as? String ?: "", args.getOrNull(2) as? String ?: "")
        "origin" -> NNHttp.origin(bundle)?.let { serializeOrigin(it) } ?: ""
        "navigatorInfo" -> NNJSONWriter.write(mapOf(
            "userAgent" to NNHttp.userAgent,
            "platform" to "Linux armv8l",
            "languages" to languages(),
            "hardwareConcurrency" to Runtime.getRuntime().availableProcessors().toDouble(),
        ))
        "env" -> NNJSONWriter.write(environment())
        "historyLength" -> NNNavigator.historyLength.coerceAtLeast(1).toDouble()
        "sameDocument" -> { NNNavigator.sameDocumentFromJS(args.getOrNull(0) as? String ?: "/", args.getOrNull(1) as? String ?: "link", args.getOrNull(2) == true); null }
        "traverse" -> { NNNavigator.traverseFromJS((args.getOrNull(0) as? Double)?.toInt() ?: 0); null }
        // web/navigation.js: a navigate listener added / removed, the listeners' answer to a held traversal (NNNavigator)
        "navigateListen" -> { NNNavigator.navigateListenFromJS((args.getOrNull(0) as? Double)?.toInt() ?: 0, args.getOrNull(1) == true, NNIslands.scriptScreen); null }
        "navigateDone" -> { NNNavigator.navigateDoneFromJS(args.getOrNull(0) == true); null }
        "observe" -> { observe(args.getOrNull(0) as? String ?: ""); null }
        "unobserve" -> { // web/window.js: the last scroll/scrollend listener went (iOS NNWebPlatformIOS.unobserve)
            if (args.getOrNull(0) == "scroll" && observing.remove("scroll")) NNDocument.pageScrollObserver = null
            null
        }
        "requestFrame" -> { requestFrame(); null }
        // an object: what runtime JS from before storageEntries (adopted over the air) reads (iOS NNWebHost, lockstep)
        "storageLoad" -> area(args.getOrNull(0)).let { if (it.isNotEmpty()) NNJSONWriter.write(it) else "" }
        // [[key, value], …] in insertion order (an object would put integer-like keys first in JS: storage.js)
        "storageEntries" -> area(args.getOrNull(0)).let { if (it.isNotEmpty()) NNJSONWriter.write(it.map { (k, v) -> listOf(k, v) }) else "" }
        "storageSet" -> {
            val key = args.getOrNull(1) as? String
            if (key != null) {
                val value = args.getOrNull(2) as? String
                val area = area(args.getOrNull(0))
                if (value == null) area.remove(key) else area[key] = value
                if (area === storage) { saveStorage(); localWritten(key, value) } else sessionWritten(key, value)
            }
            null
        }
        "storageClear" -> { area(args.getOrNull(0)).let { it.clear(); if (it === storage) { saveStorage(); localWritten(null, null) } else sessionWritten(null, null) }; null }
        // the app's window event (src/runtime/window-events.js): the web island pages dispatch it too
        "windowEvent" -> { (args.getOrNull(0) as? String)?.takeIf { hasWebIslands() }?.let { json -> main.post { NNWebIslands.windowEvent(json, null) } }; null }
        // IndexedDB (web/indexeddb.js): SQL batches against the app's one SQLite file
        "idbExec" -> NNIndexedDB.exec(context, args.getOrNull(0) as? String ?: "")
        // the Origin Private File System (web/opfs.js): file operations under filesDir/nn-opfs (js/NNFileSystem.kt)
        "opfs" -> NNFileSystem.call(context, args)
        "digest" -> {
            val algorithm = when (args.getOrNull(0)) { "SHA-1" -> "SHA-1"; "SHA-384" -> "SHA-384"; "SHA-512" -> "SHA-512"; else -> "SHA-256" }
            MessageDigest.getInstance(algorithm).digest(args.getOrNull(1) as? ByteArray ?: ByteArray(0))
        }
        "intl" -> NNIntl.call(args.getOrNull(0) as? String ?: "", args.drop(1))
        // a picked file's / recorded clip's bytes (form-data.js nativeFile, media-recorder.js): only copies in
        // cache/nn-files (forms/NNPickers) and clips in cache/nn-rec (js/NNRecorder)
        "readFile" -> {
            val f = context?.let { NNBlobURLs.readable(it, args.getOrNull(0) as? String ?: "") }
            if (f != null) try { f.readBytes() } catch (e: Exception) { ByteArray(0) } else ByteArray(0)
        }
        // object URLs (web/file-reader.js): a picked file's / clip's path, or a Blob's bytes (its type, args[3]: iOS's)
        "blobURL" -> {
            val c = context
            if (c != null) NNBlobURLs.register(c, args.getOrNull(0) as? String ?: "", args.getOrNull(1) as? String ?: "",
                args.getOrNull(2) as? ByteArray ?: ByteArray(0))
            null
        }
        "revokeBlobURL" -> { NNBlobURLs.revoke(args.getOrNull(0) as? String ?: ""); null }
        "fetch" -> {
            fetcher.start(int(args, 0), args.getOrNull(1) as? String ?: "GET", args.getOrNull(2) as? String ?: "",
                args.getOrNull(3) as? String ?: "[]", args.getOrNull(4) as? ByteArray, args.getOrNull(5) as? String ?: "{}")
            null
        }
        // WebSocket (web/websocket.js): events posted to nn-core while the socket is still this runtime's
        "wsOpen" -> {
            val id = int(args, 0)
            NNHttp.cookies // installs the shared cookie store (the handshake's Cookie / Set-Cookie)
            lateinit var ws: NNWebSocket
            ws = NNWebSocket(args.getOrNull(1) as? String ?: "", args.getOrNull(2) as? String ?: "", args.getOrNull(3) as? String ?: "", NNHttp.userAgent, NNHttp.acceptLanguage,
                cleartextAllowed = { host -> android.security.NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(host) },
                // the app's server: X-Next-Native (docs/guides/web-and-app.md); ws(s): read as http(s) for the origin
                extraHeaders = NNHttp.origin(bundle)?.takeIf { o -> dev.nextnative.model.NNOrigin.pathOn((args.getOrNull(1) as? String ?: "").replaceFirst("ws", "http"), o) != null }
                    ?.let { NNRuntime.identityHeaders } ?: emptyList()) { kind, a, b, c ->
                val deliver = if (kind == "text" || kind == "binary") NNCore::postStream else NNCore::postNetwork
                deliver event@{
                    if (sockets[id] !== ws) return@event
                    if (kind == "close") sockets.remove(id)
                    callJS("__nnWebSocket", arrayOf(id.toDouble(), kind, a, b, c))
                }
            }
            sockets[id] = ws
            ws.start()
            null
        }
        "wsSend" -> { sockets[int(args, 0)]?.send(args.getOrNull(1)); null }
        "wsClose" -> {
            val id = int(args, 0)
            val code = (args.getOrNull(1) as? Double)?.toInt() ?: -2
            if (code == -1) sockets.remove(id)?.abort() else sockets[id]?.close(code, args.getOrNull(2) as? String ?: "")
            null
        }
        "fetchRead" -> { fetcher.read(int(args, 0), args.getOrNull(1) == true); null }
        "fetchAbort" -> { fetcher.abort(int(args, 0)); null }
        // the runtime's own requests through a page script's window.fetch (js/NNPageFetch.kt)
        "pageFetch" -> { NNPageFetch.host = if (args.getOrNull(0) == true) callJS else null; null }
        "pageRequest" -> { NNPageFetch.captured(int(args, 0), args.getOrNull(1) as? String); null }
        // a script's <body> markup over the screen (web/NNBodyMarkup.kt; src/runtime/web/body-markup.js)
        "bodyMarkup" -> { dev.nextnative.web.NNBodyMarkup.apply(args.getOrNull(0) as? String ?: "", callJS, NNHttp.origin(bundle)?.let { serializeOrigin(it) }); null }
        "navigate" -> {
            NNNavigator.navigate(NNNavigator.top, args.getOrNull(0) as? String ?: "/", replace = args.getOrNull(1) == true)
            null
        }
        // document.cookie (document.js): the app server's cookies in the store fetch(), Server Actions and route requests
        // share, HttpOnly ones hidden, as in a browser (iOS's NNWebHost)
        "cookies" -> NNHttp.origin(bundle)?.let { o -> cookieURI(o)?.let { NNHttp.cookies.header(it, script = true) } } ?: ""
        "setCookie" -> {
            val value = args.getOrNull(0) as? String
            NNHttp.origin(bundle)?.let { o -> cookieURI(o) }?.let { if (value != null) NNHttp.cookies.setFromScript(it, value) }
            null
        }
        "back" -> { main.post { NNNavigator.back(system = false) }; null } // (router.back(): a traversal, no overlay closes)
        "reload" -> { NNNavigator.top?.let { NNNavigator.reload(it) }; null } // (a new document of the page)
        "haptic" -> { dev.nextnative.app.NNHaptics.playJS(args.getOrNull(0) as? String ?: ""); null } // navigator.vibrate, next-native/haptics
        "clipboardWrite" -> {
            val text = args.getOrNull(0) as? String ?: ""
            main.post { clipboard()?.setPrimaryClip(ClipData.newPlainText("", text)) }
            null
        }
        "clipboardRead" -> {
            val callback = args.getOrNull(0) as? Double
            main.post {
                val text = try { clipboard()?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString() } catch (e: Exception) { null }
                NNCore.post { resolve(callback, if (text == null) "NotAllowedError" else null, text ?: "Read permission denied.") }
            }
            null
        }
        "share" -> { share(args.getOrNull(0) as? String ?: "{}", args.getOrNull(1) as? Double); null }
        // window.Image (web/image.js): the picture's natural size in image pixels from the image loader's header read
        // (a root-relative source from the bundle's public/ files, as an <img>), or EncodingError (iOS: NNWebHost imageSize)
        "imageSize" -> {
            val callback = args.getOrNull(1) as? Double
            val source = (args.getOrNull(0) as? String)?.let { bundle.resolveAsset(it) }
            if (source == null) resolve(callback, "EncodingError", "The source image cannot be decoded.")
            else dev.nextnative.render.NNImages.header(source, 1f) { w, h, _ ->
                NNCore.post {
                    if (w > 0f && h > 0f) resolve(callback, null, "${w.toInt()} ${h.toInt()}")
                    else resolve(callback, "EncodingError", "The source image cannot be decoded.")
                }
            }
            null
        }
        // next-themes (shims/next-themes.js) and `document.documentElement` (web/document.js): the theme class or attribute
        // on <html>, for every screen's styles
        // screen.orientation.lock(type) / unlock() (""): the page shown's lock (app/NNOrientation; web/window.js)
        "orientationLock" -> {
            val callback = (args.getOrNull(1) as? Double)?.takeIf { it > 0 }
            dev.nextnative.app.NNOrientation.lock(args.getOrNull(0) as? String ?: "") { error, value -> NNCore.post { resolve(callback, error, value) } }
            null
        }
        "setRootTheme" -> { NNDocument.setRootTheme(args.getOrNull(0) as? String ?: "class", args.getOrNull(1) as? String ?: ""); null }
        "geo" -> geolocation.call(args)
        // navigator.wakeLock (web/wake-lock.js): the screen kept on while a sentinel is held (app/NNWakeLock.kt)
        "wakeLock" -> { val on = args.getOrNull(0) == true; main.post { dev.nextnative.app.NNWakeLock.hold(on) }; null }
        "motion" -> (motion ?: NNMotion(context, callJS).also { motion = it }).call(args)
        // navigator.contacts (web/contacts.js): the system picker, the picked contact's fields (js/NNContactPicker.kt)
        "contacts" -> {
            val keys = (args.getOrNull(0) as? String ?: "").split(",").filter { it.isNotEmpty() }
            val callback = args.getOrNull(2) as? Double
            main.post { NNContactPicker.pick(keys) { error, value -> NNCore.post { resolve(callback, error, value) } } }
            null
        }
        // BarcodeDetector (web/barcode.js): ZXing where the shell links it (js/NNBarcode.kt)
        "barcode" -> when (args.getOrNull(0) as? String) {
            "formats" -> NNBarcode.formats()
            "detect" -> {
                val callback = args.getOrNull(3) as? Double
                NNBarcode.detect(context, bundle, args.getOrNull(1) as? String ?: "{}", args.getOrNull(2) as? ByteArray) { e, v -> NNCore.post { resolve(callback, e, v) } }
                null
            }
            else -> null
        }
        // navigator.credentials (web/credentials.js): passkeys through Credential Manager (js/NNWebAuthn.kt)
        "webauthn" -> when (val kind = args.getOrNull(0) as? String ?: "") {
            "supported" -> NNWebAuthn.supported
            "cancel" -> { main.post { NNWebAuthn.cancel() }; null }
            else -> {
                val json = args.getOrNull(1) as? String ?: ""
                val callback = args.getOrNull(2) as? Double
                main.post {
                    val done = { error: String?, value: String -> NNCore.post { resolve(callback, error, value) } }
                    if (kind == "available") done(null, NNWebAuthn.available(NNNavigator.activity).toString()) else NNWebAuthn.start(kind == "create", json) { e, v -> done(e, v) }
                }
                null
            }
        }
        // getUserMedia({audio}) + MediaRecorder (web/media-recorder.js): the framework recorder (js/NNRecorder.kt)
        "mic" -> {
            val op = args.getOrNull(0) as? String ?: ""
            val callback = args.getOrNull(2) as? Double
            if (op == "state") NNRecorder.state(context) else {
                main.post {
                    NNRecorder.run(context, op, args.getOrNull(1) as? String ?: "", callback?.toLong()?.toString() ?: "", { json -> NNCore.post { callJS("__nnWebEvent", arrayOf("mic", json)) } }) { error, value ->
                        if (callback != null && callback != 0.0) NNCore.post { resolve(callback, error, value) }
                    }
                }
                ""
            }
        }
        // Web Audio's analysers (web/web-audio.js): the microphone's samples (js/NNRecorder.kt NNAudioCapture)
        "audio" -> when (args.getOrNull(0) as? String ?: "") {
            "rate" -> NNAudioCapture.RATE.toDouble()
            "read" -> NNAudioCapture.read(int(args, 1))
            "open" -> { main.post { NNAudioCapture.open(context) }; null } // (main: as the recorder)
            "close" -> { main.post { NNAudioCapture.close() }; null }
            else -> null
        }
        "motionAbsolute" -> true // a marker: Chrome's deviceorientationabsolute exists here (web/window.js)
        else -> throw NNJSError("E_UNSUPPORTED", "next-native: __nnWeb.$name is not available on Android")
    }

    private fun int(args: Array<Any?>, i: Int) = (args.getOrNull(i) as? Double)?.toInt() ?: 0

    private fun resolve(callback: Double?, error: String?, value: Any?) {
        if (callback == null) return
        callJS("__nnWebResolve", arrayOf(callback, error, value))
    }

    /** Chrome on Android's list (language + country), the one its Accept-Language is built from (NNHttp). */
    private fun languages(): List<String> =
        dev.nextnative.model.NNAcceptLanguage.languages(android.os.LocaleList.getDefault().toLanguageTags().split(',')).ifEmpty { listOf("en-US") }

    /** The visible screen's viewport (CSS px: the one its styles resolve against, so matchMedia and innerWidth agree
     *  with its media queries, `viewport-fit=cover` included) and preferences, for matchMedia and innerWidth. */
    private fun environment(): Map<String, Any?> {
        val s = NNNavigator.top
        val v = s?.laidOutFor
        val env = s?.document?.env
        val d = bundle.fonts.density.toDouble()
        val res = context?.resources
        val screenW = (res?.displayMetrics?.widthPixels ?: 0) / d
        val screenH = (res?.displayMetrics?.heightPixels ?: 0) / d
        // a foldable's viewport segments and posture, as Chromium computes them for this viewport in the window
        val rail = s?.document?.rail?.let { it.shown && it.allowed } == true
        val cover = s?.cover == true
        val x0 = if (rail) (v?.left ?: 0) + Math.round(dev.nextnative.dom.NNTabRail.WIDTH * d).toInt() else if (cover) 0 else v?.left ?: 0
        val y0 = if (cover) 0 else v?.top ?: 0
        val (segments, posture) = dev.nextnative.app.NNDisplayFeatures.chromium(dev.nextnative.app.NNNavigator.folds, x0, y0,
            Math.round((env?.width ?: 0.0) * d).toInt(), Math.round((env?.height ?: 0.0) * d).toInt(), d.toFloat())
        return mapOf("width" to (env?.width ?: 0.0), "height" to (env?.height ?: 0.0), "dark" to (v?.dark ?: false), "canHover" to false,
            "gamut" to "srgb", // the views draw sRGB (render/NNColors.kt clips P3): media.js color-gamut
            "reduceMotion" to dev.nextnative.app.NNMotion.reduced, "contrastMore" to dev.nextnative.app.NNMotion.contrast,
            "reduceTransparency" to dev.nextnative.app.NNMotion.contrast, "scale" to d, "screenWidth" to screenW, "screenHeight" to screenH,
            "device" to NNRuntime.device,
            "segments" to segments?.map { r -> r.toList() }, "posture" to posture,
            // the visual viewport (web/window.js visualViewport): the keyboard's cover of the viewport and the pan
            "keyboard" to (env?.keyboard ?: 0.0), "pan" to (s?.visualPan ?: 0.0),
            "angle" to dev.nextnative.app.NNOrientation.angle()) // screen.orientation
    }

    /** A screen laid out for a new viewport or color scheme: "env" listeners hear about it. */
    fun environmentChanged() {
        if (!observing.contains("env")) return
        val json = NNJSONWriter.write(environment())
        if (json == lastEnv) return
        lastEnv = json
        callJS("__nnWebEvent", arrayOf("env", json))
    }

    private fun observe(kind: String) {
        if (!observing.add(kind)) return
        when (kind) {
            "env" -> {
                NNCore.post { lastEnv = null; environmentChanged() } // the current environment right away
                dev.nextnative.app.NNOrientation.watchTurns { NNCore.post { environmentChanged() } } // half turns: only the angle changes
            }
            "network" -> main.post { observeNetwork() }
            "layout" -> { // web/observers.js: once per nn-core turn after layout passes and scrolls (NNDocument)
                var pending = false
                var scrolled = false // a scroll since the last report (observers.js onAnyScroll)
                NNDocument.layoutObserver = { scroll ->
                    if (scroll) scrolled = true
                    if (!pending) {
                        pending = true
                        NNCore.post {
                            pending = false
                            val json = if (scrolled) "{\"scrolled\":true}" else "{}"
                            scrolled = false
                            callJS("__nnWebEvent", arrayOf("layout", json))
                        }
                    }
                }
            }
            // web/window.js: the shown page scrolled (once per nn-core turn: main's reports are coalesced) or came to rest
            "scroll" -> NNDocument.pageScrollObserver = { doc, end ->
                if (NNNavigator.top?.document === doc) callJS("__nnWebEvent", arrayOf("scroll", if (end) "{\"end\":true}" else "{}"))
            }
            "lifecycle", "route" -> {}
        }
    }

    /** A native module's event (modules/NNAppHooks.kt NNModuleEvents; nn-core): `{type, detail}`. */
    fun emitModule(json: String) = callJS("__nnWebEvent", arrayOf("module", json))

    // window events and localStorage across the web island pages (src/runtime/window-events.js; iOS NNWebHost)
    private fun hasWebIslands() = NNJSON.asObject(NNWebShell.bundle?.manifest?.get("web")) != null
    /** Native JS's localStorage write (key null: clear()) for the pages (NNWebIslands). nn-core. */
    private fun localWritten(key: String?, value: String?) {
        if (!hasWebIslands()) return
        val json = NNJSONWriter.write(mapOf("key" to key, "value" to value))
        main.post { NNWebIslands.nativeStorageWritten(key, json) }
    }
    /** A page's window event: dispatched in native JS. nn-core. */
    fun emitIslandEvent(json: String) = callJS("__nnWebEvent", arrayOf("island", json))
    /** A page's localStorage write ({key, oldValue, newValue}, key null: clear()): native's store takes it, and native JS
     *  gets its `storage` event. nn-core. */
    fun pageWroteStorage(body: Map<String, Any?>) {
        val key = body["key"] as? String
        val value = body["newValue"] as? String
        if (key == null) storage.clear() else if (value == null) storage.remove(key) else storage[key] = value
        saveStorage()
        callJS("__nnWebEvent", arrayOf("storage", NNJSONWriter.write(mapOf("key" to key, "oldValue" to body["oldValue"], "newValue" to value))))
    }

    /** A page's sessionStorage write ({area: "session", key, oldValue, newValue, n}, key null: clear()). Chrome has one
     *  sessionStorage per tab, for every script of the page; here each island has a page of its own, so the app's one
     *  area (native JS's sessionStorage) takes it in the order it comes, native JS reads it (no event: one document in
     *  Chrome), and every ready page gets the change, the writer as its own (n): it keeps writes native has not taken yet
     *  (window-events.js; iOS NNWebIslands.pageWroteSession, lockstep; edge-logged-in-fix). nn-core. */
    fun pageWroteSession(body: Map<String, Any?>, page: android.webkit.WebView?) {
        val key = body["key"] as? String
        val value = body["newValue"] as? String
        if (key == null) session.clear() else if (value == null) session.remove(key) else session[key] = value
        callJS("__nnWebEvent", arrayOf("storage", NNJSONWriter.write(mapOf("area" to "session", "key" to key, "oldValue" to body["oldValue"], "newValue" to value))))
        sessionWritten(key, value, page, (body["n"] as? Number)?.toInt() ?: 0)
    }
    /** A change to the app's session area (key null: clear()) for the pages (NNWebIslands.sessionChanged), taken here in
     *  native's order; `own`: the writer page and its write's n. nn-core. */
    private fun sessionWritten(key: String?, value: String?, own: android.webkit.WebView? = null, n: Int = 0) {
        if (!hasWebIslands()) return
        main.post { NNWebIslands.sessionChanged(key, value, own, n) }
    }

    fun emitLifecycle(event: String) {
        if (event == "stop") flushStorage() // backgrounded: localStorage on disk now (iOS: NNWebStorage.flushAll)
        motion?.lifecycle(event) // sensors paused while stopped
        if (!observing.contains("lifecycle")) return
        val events = when (event) {
            "resume" -> listOf(mapOf("event" to "focus"))
            "pause" -> listOf(mapOf("event" to "blur"))
            "stop" -> listOf(mapOf("event" to "visibilitychange", "state" to "hidden"), mapOf("event" to "pagehide", "persisted" to true))
            "start" -> listOf(mapOf("event" to "visibilitychange", "state" to "visible"), mapOf("event" to "pageshow", "persisted" to true))
            else -> emptyList()
        }
        for (e in events) callJS("__nnWebEvent", arrayOf("lifecycle", NNJSONWriter.write(e)))
    }

    /** The navigator showed screen `id` (nn-core). */
    fun routeShown(id: Int, route: String, depth: Int, pop: Boolean, documents: NNScreen.Documents, events: Boolean = true, traverse: Boolean = false) {
        if (!observing.contains("route")) return
        // the page's same-document entries (NNNavigator.sameDocument) and the one shown; `events` false: a page a
        // traversal passes (no popstate); `traverse`: a page forward() opened (a traversal, as a pop)
        callJS("__nnWebEvent", arrayOf("route", NNJSONWriter.write(mapOf("screen" to id.toDouble(), "route" to route, "depth" to depth.toDouble(), "pop" to pop,
            "urls" to documents.urls, "index" to documents.index.toDouble(), "events" to events, "traverse" to traverse))))
    }

    /** A same-document entry of screen `id` changed (NNIslands.documentChanged; nn-core). */
    fun documentShown(id: Int, op: String, documents: NNScreen.Documents, events: Boolean) {
        if (!observing.contains("route")) return
        callJS("__nnWebEvent", arrayOf("route", NNJSONWriter.write(mapOf("screen" to id.toDouble(), "op" to op, "url" to documents.url,
            "index" to documents.index.toDouble(), "events" to events))))
    }

    private fun observeNetwork() {
        val cm = context?.getSystemService(ConnectivityManager::class.java) ?: return
        fun emit(online: Boolean) = NNCore.post { callJS("__nnWebEvent", arrayOf("network", NNJSONWriter.write(mapOf("online" to online)))) }
        try {
            val now = cm.activeNetwork?.let { cm.getNetworkCapabilities(it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) } == true
            emit(now)
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = emit(true)
                override fun onLost(network: Network) = emit(false)
            }
            cm.registerDefaultNetworkCallback(callback)
            network = callback
        } catch (e: SecurityException) {
            android.util.Log.w("next-native", "navigator.onLine: $e")
        }
    }

    private fun clipboard(): ClipboardManager? = context?.getSystemService(ClipboardManager::class.java)

    /** navigator.share: a chooser; resolved when a target is picked, AbortError when it is dismissed. Main. */
    private fun share(json: String, callback: Double?) {
        val items = try { NNJSON.asObject(NNJSON.parse(json)) } catch (e: Exception) { null } ?: emptyMap()
        // navigator.share's files (web/share.js): each object URL's file, staged under its File.name (here: off main)
        val sources = (items["files"] as? List<*> ?: emptyList<Any?>()).map { f ->
            val o = f as? Map<*, *>
            Triple(NNBlobURLs.file(o?.get("url") as? String ?: ""), o?.get("name") as? String ?: "", o?.get("type") as? String ?: "")
        }
        val c = context
        val staged = if (sources.isEmpty()) emptyList() else if (c == null || sources.any { it.first == null }) null
            else dev.nextnative.model.NNShareFiles.stage(File(c.cacheDir, "nn-share"), sources.map { it.first!! to it.second })
        if (staged == null) { NNCore.post { resolve(callback, "AbortError", "Share failed.") }; return }
        main.post {
            val activity: Activity = NNNavigator.activity ?: return@post NNCore.post { resolve(callback, "InvalidStateError", "Share failed.") }
            // one share at a time (Web Share: an earlier one in progress rejects with InvalidStateError; iOS stacked sheets that never settled)
            if (sharing) return@post NNCore.post { resolve(callback, "InvalidStateError", "An earlier share has not yet completed.") }
            // an http(s) download link (no file to hand over): its URL, as iOS shares it (JS-17)
            val text = listOfNotNull(items["text"] as? String, items["url"] as? String).joinToString("\n")
                .ifEmpty { items["title"] as? String ?: items["file"] as? String ?: "" }
            // a download link's file (document-lite's <a download>): a data: URL written to the cache, shared as a stream
            val file = (items["file"] as? String)?.let { downloadFile(activity, it, items["name"] as? String ?: "") }
            val uris = staged.map { f -> dev.nextnative.runtime.NNFileProvider.uriFor(activity, "share", f.name, f.parentFile!!.name) }
            val send = Intent(if (uris.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND).apply {
                if (uris.isNotEmpty()) {
                    // the files as Chrome on Android hands them: content:// URIs read once granted, the files' common type
                    type = dev.nextnative.model.NNShareFiles.intentType(sources.map { it.third })
                    if (uris.size > 1) putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris)) else putExtra(Intent.EXTRA_STREAM, uris[0])
                    clipData = ClipData.newRawUri("", uris[0]).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    if (text.isNotEmpty() && (items["text"] != null || items["url"] != null)) putExtra(Intent.EXTRA_TEXT, text)
                } else if (file != null) {
                    type = file.second
                    putExtra(Intent.EXTRA_STREAM, file.first)
                    clipData = android.content.ClipData.newRawUri("", file.first)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } else {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                (items["title"] as? String)?.let { putExtra(Intent.EXTRA_SUBJECT, it); putExtra(Intent.EXTRA_TITLE, it) }
            }
            val action = "${activity.packageName}.NN_SHARE_CHOSEN.${System.nanoTime()}"
            // the picked target's broadcast on the application's context: it outlives the activity (registered on the
            // activity, the system unregistered it when the activity ended under the chooser: IntentReceiverLeaked)
            val app = activity.applicationContext
            var settled = false
            lateinit var receiver: BroadcastReceiver
            fun settle(error: String?, message: String?) {
                if (settled) return
                settled = true
                sharing = false
                openShare = null
                try { app.unregisterReceiver(receiver) } catch (e: Exception) {}
                NNCore.post { resolve(callback, error, message) }
            }
            receiver = object : BroadcastReceiver() {
                override fun onReceive(c: Context, intent: Intent) = settle(null, null)
            }
            val filter = IntentFilter(action)
            if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
            else app.registerReceiver(receiver, filter)
            val chosen = android.app.PendingIntent.getBroadcast(app, 0, Intent(action).setPackage(app.packageName),
                android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_MUTABLE)
            val chooser = Intent.createChooser(send, items["title"] as? String, chosen.intentSender)
            val started = NNActivityResults.start(chooser) { _, _ ->
                // a picked target sends its broadcast around the time the chooser returns
                main.postDelayed({ settle("AbortError", "Share canceled.") }, 600)
            }
            if (!started) settle("InvalidStateError", "Share failed.")
            else { sharing = true; openShare = java.lang.ref.WeakReference(activity) to { settle("AbortError", "Share canceled.") } }
        }
    }

    /** A data: URL written to `cacheDir/nn-downloads/<name>`: its content:// URI (NNFileProvider) and media type. */
    private fun downloadFile(context: Context, href: String, name: String): Pair<android.net.Uri, String>? {
        val comma = href.indexOf(',')
        if (!href.startsWith("data:", ignoreCase = true) || comma < 0) return null
        val header = href.substring(5, comma)
        val payload = href.substring(comma + 1)
        val bytes = try {
            if (header.endsWith(";base64")) android.util.Base64.decode(android.net.Uri.decode(payload), android.util.Base64.DEFAULT)
            else android.net.Uri.decode(payload).toByteArray(Charsets.UTF_8)
        } catch (e: Exception) { return null }
        // one name in our folder: no separator, NUL or control character, no leading dot (".." threw on main: the app
        // crashed; iOS NNWebPlatformIOS.fileName)
        val safe = name.map { if (it == '/' || it == '\\' || it == ':' || it.isISOControl()) '_' else it }.joinToString("")
            .trim().trimStart('.').take(200).ifEmpty { "download" }
        val dir = File(context.cacheDir, "nn-downloads").apply { mkdirs() }
        try { File(dir, safe).writeBytes(bytes) } catch (e: java.io.IOException) { return null }
        val type = header.substringBefore(';').ifEmpty { "application/octet-stream" }
        return Pair(dev.nextnative.runtime.NNFileProvider.uriFor(context, "downloads", safe), type)
    }

    /** Use the same Looper as NNScreen's frame callbacks. A busy UI must not delay the request. */
    private val frame = Choreographer.FrameCallback { nanos ->
        frameRequested = false
        callJS("__nnWebFrame", arrayOf(nanos / 1e6))
    }

    private fun requestFrame() {
        if (frameRequested) return
        frameRequested = true
        Choreographer.getInstance().postFrameCallback(frame)
    }

    private fun loadStorage(): MutableMap<String, String> {
        val out = LinkedHashMap<String, String>()
        try {
            val f = storageFile ?: return out
            if (!f.exists()) return out
            val m = NNJSON.asObject(NNJSON.parse(f.readBytes())) ?: return out
            for ((k, v) in m) if (v is String) out[k] = v
        } catch (e: Exception) {}
        return out
    }

    private fun area(name: Any?): MutableMap<String, String> = if (name == "session") session else storage

    private var saveScheduled = false
    private var saveGeneration = 0
    private var storageChanged = false

    /** Written a moment after the last change, atomically, off nn-core. */
    private fun saveStorage() {
        storageChanged = true
        if (saveScheduled) return
        saveScheduled = true
        val generation = ++saveGeneration
        Handler(Looper.myLooper()!!).postDelayed({
            if (!saveScheduled || generation != saveGeneration) return@postDelayed
            saveScheduled = false
            val text = NNJSONWriter.write(storage)
            val n = nextSnapshot()
            dev.nextnative.render.NNImages.io.execute { writeStorage(text, n) }
        }, 100)
    }

    /** A pending write now, on nn-core (the activity stopped: the process may be killed while in the background). */
    private fun flushStorage() {
        if (!saveScheduled) return
        saveScheduled = false
        writeStorage(NNJSONWriter.write(storage), nextSnapshot())
    }

    private fun writeStorage(text: String, n: Long) {
        val f = storageFile ?: return
        try {
            synchronized(storageLock) {
                if (n < written) return
                written = n
                val tmp = File(f.parentFile, f.name + ".tmp")
                tmp.writeText(text)
                tmp.renameTo(f)
            }
        } catch (e: Exception) {}
    }
}

package dev.nextnative.web

import android.annotation.SuppressLint
import android.graphics.Color
import android.graphics.RectF
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON

/** Elements a script in the islands' JS context built into <body> (src/runtime/web/body-markup.js: DataDome's tags.js
 *  challenge box, a fixed full-screen box with the captcha iframe), shown as Chrome shows them: over the app, in a page
 *  of the app server's origin (loadDataWithBaseURL with the server as base: the captcha frame posts its result to
 *  that window). The page is body-markup.js's PAGE; native applies the islands' ops in it (`__nnBody.apply`) so a frame
 *  never reloads, takes touches only in the rects the page reports it draws (a hidden device check takes none), and
 *  hands a `message` the page's frames posted back to the islands (`__nnBodyMessage`, the frame's origin), over a port
 *  posted to the page's main frame only (a frame cannot post as another origin). iOS: WebIslands/NNBodyMarkup.swift. */
object NNBodyMarkup {
    private val main = Handler(Looper.getMainLooper())
    private var frame: Frame? = null
    private var web: WebView? = null
    private var port: WebMessagePort? = null
    private var ready = false
    private val pending = ArrayList<String>() // ops (JSON arrays) that came before the page was ready
    private var host: ((String, Array<Any?>) -> Unit)? = null // the JS context's callJS (nn-core)

    /** nn-core (NNWebBridge "bodyMarkup"): `json` {ops, shown, page}; `origin` the app server's. */
    fun apply(json: String, callJS: (String, Array<Any?>) -> Unit, origin: String?) {
        val batch = runCatching { NNJSON.parse(json) as? Map<*, *> }.getOrNull() ?: return
        val ops = NNJSONWriter.write(batch["ops"] as? List<*> ?: return)
        val shown = batch["shown"] == true
        val page = batch["page"] as? String ?: ""
        main.post {
            if (host !== callJS) close() // another JS context (a dev reload): it starts without markup
            host = callJS
            if (!shown || origin == null || !(origin.startsWith("https://") || origin.startsWith("http://"))) return@post close()
            if (frame == null) open(page, origin)
            frame?.bringToFront()
            val w = web
            if (ready && w != null) w.evaluateJavascript("__nnBody.apply($ops)", null) else pending.add(ops)
        }
    }

    /** nn-core: that JS context went (NNWebBridge.dispose). */
    fun dropped(callJS: (String, Array<Any?>) -> Unit) { main.post { if (host === callJS) { close(); host = null } } }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(page: String, origin: String) {
        val activity = NNNavigator.activity ?: return
        val root = activity.window?.decorView as? ViewGroup ?: return
        val f = Frame(activity)
        val w = WebView(activity)
        w.setBackgroundColor(Color.TRANSPARENT)
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        w.settings.allowFileAccess = false
        w.settings.allowContentAccess = false
        w.webViewClient = object : WebViewClient() {
            // Only our bootstrap document receives the port. A child frame's navigation stays in the frame.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = request.isForMainFrame
            private var started = false
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                if (started && view === web) { view.stopLoading(); close(); return }
                started = true
            }
            override fun onPageFinished(view: WebView, url: String?) { if (view === web && port == null) connect(view, origin) }
        }
        f.addView(w, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(f, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        frame = f
        web = w
        w.loadDataWithBaseURL(origin, page, "text/html", "utf-8", null)
    }

    private fun connect(w: WebView, origin: String) {
        val (local, remote) = w.createWebMessageChannel()
        local.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(p: WebMessagePort, message: WebMessage?) { if (p === port) received(message?.data ?: return) }
        }, main)
        port = local
        // the main frame of this origin only (the captcha iframe is another origin: it never gets the port)
        w.postWebMessage(WebMessage("nn-body-port", arrayOf(remote)), Uri.parse(origin))
    }

    private fun close() {
        port?.close()
        frame?.let { (it.parent as? ViewGroup)?.removeView(it) }
        web?.destroy()
        frame = null; web = null; port = null; ready = false
        pending.clear()
    }

    private fun received(text: String) {
        val body = runCatching { NNJSON.parse(text) as? Map<*, *> }.getOrNull() ?: return
        val w = web ?: return
        when {
            body["ready"] != null -> {
                ready = true
                for (ops in pending) w.evaluateJavascript("__nnBody.apply($ops)", null)
                pending.clear()
            }
            body["rects"] is List<*> -> {
                val d = w.resources.displayMetrics.density // CSS px (width=device-width) → px
                frame?.rects = (body["rects"] as List<*>).mapNotNull { r ->
                    val v = (r as? List<*>)?.mapNotNull { (it as? Number)?.toFloat() }?.takeIf { it.size == 4 } ?: return@mapNotNull null
                    RectF(v[0] * d, v[1] * d, (v[0] + v[2]) * d, (v[1] + v[3]) * d)
                }
            }
            ready && body["message"] is Map<*, *> -> {
                val message = NNJSONWriter.write(body["message"])
                val origin = body["origin"] as? String ?: return
                val call = host ?: return
                NNCore.post { call("__nnBodyMessage", arrayOf(message, origin)) }
            }
        }
    }

    /** The page's place over the window: a touch that starts inside what it draws is its, elsewhere the app's below. */
    private class Frame(context: android.content.Context) : FrameLayout(context) {
        var rects: List<RectF> = emptyList()
        override fun dispatchTouchEvent(e: MotionEvent): Boolean {
            if (e.actionMasked == MotionEvent.ACTION_DOWN && rects.none { it.contains(e.x, e.y) }) return false
            return super.dispatchTouchEvent(e)
        }
    }
}

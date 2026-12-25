// Next's own dev error overlay in a web view, the twin of ios/Runtime/Dev/NNDevErrorWeb.swift
//: when `next dev` reports a build or server error, or JS of the app's client
// components throws in the islands runtime, a full-screen panel over the app loads the dev server's page for the route,
// where Next's dev client shows its overlay (title, file, code frame, call stack, copy, paging) as on mobile web, in the
// app's light/dark scheme (WebView's prefers-color-scheme follows the theme's isLightTheme). Errors thrown natively are
// rethrown in the page, so Next lists them there too. The dev client dismisses the panel when the error is fixed; the
// close button, back and a swipe down on its top bar dismiss it too (the dev button's panel then keeps the error, a
// tap on it reopens the panel). Main thread. Debug builds only.

package dev.nextnative.dev

import dev.nextnative.app.NNSystemBars
import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.os.SystemClock
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import dev.nextnative.app.NNHttp
import org.json.JSONObject
import java.net.URI

class NNDevErrorWeb(private val activity: Activity) {
    /** BUILD: next dev's compile errors (cleared by a clean build); ROUTE: the route's payload holds a thrown error or
     *  its fetch answered 5xx (cleared by a clean load); RUNTIME: the islands runtime threw (cleared by Fast Refresh). */
    enum class Kind { BUILD, ROUTE, RUNTIME }
    /** An error thrown natively, rethrown in the page. */
    class JSError(val name: String, val message: String, val stack: String?, val rejection: Boolean = false)
    private class Last(val kind: Kind, val url: String, val error: JSError?, val signature: String)

    /** The companion's `/__nn/stack-frames`: Next's overlay maps the islands bundle's frames there (the page script). */
    var stackFrames: String? = null
    var kind: Kind? = null
        private set
    /** The user closed the panel on this error: it does not come back by itself until another error arrives. */
    private var dismissed: String? = null
    private var last: Last? = null
    private var panel: Panel? = null
    private var url: String? = null
    private var ready = false
    private val queued = ArrayList<JSError>()
    private var t0 = 0L
    private var back: Any? = null
    private val density = activity.resources.displayMetrics.density

    /** Shows the dev server's page for `url` (or rethrows `error` in the one shown). `signature` names the error.
     *  `popUp = false` (an error the app's own boundary caught): only into the panel already shown, else kept for a tap in the dev button's panel. */
    fun show(kind: Kind, url: String, error: JSError?, signature: String, popUp: Boolean = true) {
        if (signature == dismissed) return
        dismissed = null
        last = Last(kind, url, error, signature)
        val p = panel
        if (p != null && url == this.url) {
            if (kind != Kind.RUNTIME || this.kind == Kind.RUNTIME) this.kind = kind // a runtime error does not hide a build error
            error?.let { forward(it) }
            return
        }
        if (!popUp) return
        this.kind = kind
        this.url = url
        t0 = SystemClock.elapsedRealtimeNanos()
        queued.clear()
        error?.let { queued.add(it) }
        load(url, (p ?: present()).web)
    }

    /** The panel is up (the dev button stays under it). */
    val isShown: Boolean get() = panel != null

    /** A tap on the error in the dev button's panel: the last error again, even one the user closed. */
    fun reopen() {
        val l = last ?: return
        if (panel != null) return
        dismissed = null
        show(l.kind, l.url, l.error, l.signature)
    }

    /** The error is fixed (only one of `kind`, when given): the panel goes away. */
    fun hide(kind: Kind? = null) {
        if (kind != null && kind != this.kind) return
        dismissed = null
        last = null
        teardown(animated = true)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun present(): Panel {
        val p = Panel()
        val web = p.web
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.addJavascriptInterface(Host(), "nnDevErrorHost")
        web.webViewClient = object : WebViewClient() {
            // the page script from the document's first paint (iOS: a document-end user script), not only from the
            // load event: an image or a third-party script that is late (a starved device: vela-android-sweep)
            // kept the page on screen without Next's dialog and without the script's "none" until it loaded
            override fun onPageCommitVisible(view: WebView, url: String) {
                if (view === panel?.web) view.evaluateJavascript(PAGE_SCRIPT, null)
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (view !== panel?.web) return
                view.evaluateJavascript(PAGE_SCRIPT, null) // (once per document: the script checks)
                NNDevLog.add("info", String.format("next-native: dev error overlay: page loaded in %.0f ms", (SystemClock.elapsedRealtimeNanos() - t0) / 1e6))
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame || view !== panel?.web) return
                NNDevLog.add("error", "next-native: dev error overlay: ${error.description}") // next dev is down: the dev button's panel says why
                hide()
            }
        }
        activity.addContentView(p, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        p.translationY = activity.window.decorView.height.toFloat()
        p.animate().translationY(0f).setDuration(250).start()
        if (Build.VERSION.SDK_INT >= 33) {
            val cb = OnBackInvokedCallback { closedByUser() }
            activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, cb)
            back = cb
        }
        panel = p
        return p
    }

    /** Loads the page with the app's cookies (a signed-in route renders as in the app). */
    private fun load(url: String, web: WebView) {
        ready = false
        val cookies = CookieManager.getInstance()
        try { for (c in NNHttp.cookies.matching(URI(url))) cookies.setCookie(url, "${c.name}=${c.value}") } catch (e: Exception) {}
        web.loadUrl(url)
    }

    private fun forward(e: JSError) {
        val web = panel?.web
        if (!ready || web == null) { queued.add(e); return }
        val args = listOf(e.name, e.message, e.stack ?: "${e.name}: ${e.message}", stackFrames ?: "").joinToString(",") { JSONObject.quote(it) } + ",${e.rejection}"
        web.evaluateJavascript("window.__nnDevError && __nnDevError.forward($args)", null)
    }

    private fun closedByUser() {
        dismissed = last?.signature
        NNDevLog.add("info", "next-native: dev error overlay closed (the dev button reopens it)")
        teardown(animated = true)
    }

    private fun teardown(animated: Boolean) {
        val p = panel ?: return
        panel = null
        kind = null
        url = null
        queued.clear()
        if (Build.VERSION.SDK_INT >= 33) (back as? OnBackInvokedCallback)?.let { activity.onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
        back = null
        val gone = { (p.parent as? ViewGroup)?.removeView(p); p.web.destroy() }
        if (animated) p.animate().translationY(p.height.toFloat()).setDuration(200).withEndAction(gone).start() else gone()
    }

    private inner class Host {
        @JavascriptInterface
        fun post(message: String) = activity.runOnUiThread {
            when (message) {
                "ready" -> { // the page script is in this document: errors queued so far are forwarded
                    ready = true
                    val pending = ArrayList(queued)
                    queued.clear()
                    pending.forEach { forward(it) }
                }
                "shown" -> NNDevLog.add("info", String.format("next-native: dev error overlay shown in %.0f ms", (SystemClock.elapsedRealtimeNanos() - t0) / 1e6))
                "none" -> { // the page has no error to show (fixed meanwhile): the dev button keeps what the app saw
                    NNDevLog.add("warn", "next-native: dev error overlay: the page shows no error")
                    hide()
                }
            }
        }
    }

    /** The panel: the page under a bar with the grabber and the close button; a downward drag on the bar moves it with
     *  the finger and dismisses it past a quarter of its height. */
    private inner class Panel : FrameLayout(activity) {
        val web = WebView(activity)
        private val bar = FrameLayout(activity)
        private val slop = ViewConfiguration.get(activity).scaledTouchSlop
        private var startY = 0f
        private var startX = 0f
        private var dragging = false

        init {
            val dark = (activity.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
            val background = if (dark) Color.rgb(10, 10, 10) else Color.rgb(250, 250, 250)
            tag = TAG
            setBackgroundColor(background)
            elevation = 24 * density
            isClickable = true // touches never reach the app below
            web.setBackgroundColor(background)
            val barHeight = (44 * density).toInt()
            bar.addView(View(activity).apply { // the grabber
                setBackgroundColor(if (dark) Color.argb(110, 255, 255, 255) else Color.argb(70, 0, 0, 0))
            }, LayoutParams((36 * density).toInt(), (5 * density).toInt(), Gravity.CENTER))
            bar.addView(android.widget.ImageView(activity).apply {
                setImageDrawable(NNDevIcon("close", (20 * density).toInt(), if (dark) Color.WHITE else Color.BLACK))
                scaleType = android.widget.ImageView.ScaleType.CENTER
                contentDescription = "Close"
                setOnClickListener { closedByUser() }
            }, LayoutParams(barHeight, barHeight, Gravity.END or Gravity.CENTER_VERTICAL))
            addView(bar, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, barHeight, Gravity.TOP))
            addView(web, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply { topMargin = barHeight })
            setOnApplyWindowInsetsListener { _, insets ->
                val i = NNSystemBars.insets(insets)
                (bar.layoutParams as LayoutParams).topMargin = i.top
                (web.layoutParams as LayoutParams).let { it.topMargin = i.top + barHeight; it.bottomMargin = i.bottom }
                requestLayout()
                insets
            }
        }

        /** A drag starts on a downward move from the bar (not from the page: Next's dialog scrolls inside an element,
         *  so a drag down there scrolls it). */
        private fun track(e: MotionEvent) {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { startX = e.rawX; startY = e.rawY; dragging = false }
                MotionEvent.ACTION_MOVE -> {
                    val dy = e.rawY - startY
                    val onBar = startY < bar.bottom + top
                    if (dy > slop && dy > 2 * kotlin.math.abs(e.rawX - startX) && onBar) dragging = true
                }
            }
        }

        override fun onInterceptTouchEvent(e: MotionEvent): Boolean {
            track(e)
            return dragging
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(e: MotionEvent): Boolean {
            if (!dragging) track(e) // touches no child took (the bar) come here directly
            if (!dragging) return super.onTouchEvent(e)
            when (e.actionMasked) {
                MotionEvent.ACTION_MOVE -> translationY = (e.rawY - startY).coerceAtLeast(0f)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    dragging = false
                    if (e.actionMasked == MotionEvent.ACTION_UP && translationY > height / 4f) closedByUser()
                    else animate().translationY(0f).setDuration(150).start()
                }
            }
            return true
        }
    }

    companion object {
        private const val TAG = "nn-dev-error"

        /** The panels on screen, one sliding away too (a picture of the element leaves them out). */
        fun panels(activity: Activity): List<View> {
            val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return emptyList()
            return (0 until content.childCount).map(content::getChildAt).filter { it.tag == TAG }
        }

        /** Opens Next's dialog (an error that only raised the issues badge, as an uncaught handler error does) and
         *  tells the app when it is on screen; `forward` reports an error of the app's JS in the page. The same script
         *  as NNDevErrorWeb.swift's. */
        const val PAGE_SCRIPT = """
(() => {
  if (window.__nnDevError) return;
  const post = (m) => { try { window.webkit ? webkit.messageHandlers.nnDevError.postMessage(m) : nnDevErrorHost.post(m); } catch (_) {} };
  // The issues badge toggles Next's overlay: a click while the dialog is still rendering (a starved device) closes it.
  // So one loop (the forwarded error's open beside the script's own clicked twice in one tick) and a click at most every
  // 2 s (Next keeps a closed dialog mounted, hidden: its presence says nothing); a later call restarts the countdown
  let n = 0, t = 0, clicked = 0;
  const open = () => {
    n = 0;
    if (t) return;
    t = setInterval(() => {
      const r = document.querySelector("nextjs-portal")?.shadowRoot, d = r?.querySelector("[data-nextjs-dialog]");
      if (d && d.getBoundingClientRect().height > 0) { clearInterval(t); t = 0; post("shown"); return; }
      if (++n > 200) { clearInterval(t); t = 0; post("none"); return; }
      const b = n >= 4 && Date.now() - clicked > 2000 && r?.querySelector("[data-issues-open]");
      if (b) { clicked = Date.now(); b.click(); }
    }, 50);
  };
  // Next's dev client listens for errors once the app hydrated: its overlay's host is on the page by then
  const ready = (f) => { let n = 0; const t = setInterval(() => { if (document.querySelector("nextjs-portal") || ++n > 200) { clearInterval(t); f(); } }, 50); };
  window.__nnDevError = {
    forward(name, message, stack, frames, rejection) {
      if (frames) this.frames = frames;
      const e = new Error(message);
      e.name = name;
      e.stack = stack;
      // an event, not a throw: errors of evaluated scripts reach onerror muted ("Script error.", no error object);
      // a rejection nothing handled as the browser reports one (its promise handled here, so the page adds none)
      const event = () => {
        if (!rejection) return new ErrorEvent("error", { error: e, message: e.message });
        const promise = Promise.reject(e);
        promise.catch(() => {});
        return new PromiseRejectionEvent("unhandledrejection", { promise, reason: e });
      };
      ready(() => { window.dispatchEvent(event()); open(); });
    },
  };
  // Next's overlay asks next dev to map an error's frames: those in the islands bundle (next-native://…) go to the
  // companion instead, which has the bundle's source map and answers with Next's code frames (cli/dev/stack-frames.ts)
  const fetch0 = window.fetch;
  window.fetch = function (input, init) {
    const to = window.__nnDevError.frames;
    if (to && input === "/__nextjs_original-stack-frames" && typeof init?.body === "string" && init.body.includes("next-native://"))
      return fetch0.call(this, to, { method: "POST", body: init.body });
    return fetch0.apply(this, arguments);
  };
  post("ready");
  // the "none" countdown from when Next's dev client is on the page, not from the script's start (hydration
  // can take longer than 10 s on a starved device)
  ready(open);
})();
"""
    }
}

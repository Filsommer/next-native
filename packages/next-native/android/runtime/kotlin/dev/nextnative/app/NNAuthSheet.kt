// Sign-in flows that leave the app's origin and come back to it (SPEC §14 "OAuth sign-in";
// iOS: Navigation/NNAuthSheet.swift, lockstep).
//
// Auth.js's signIn(), Supabase's signInWithOAuth() or a provider link send the user to another site whose URL names the
// way back to the app's origin: OAuth 2.0's `redirect_uri`, Supabase's `redirect_to` (`RETURN_PARAMETERS`). A browser
// follows that in the tab and comes back to the app's callback with the cookies the sign-in request set there (state,
// PKCE verifier). Chrome has none of the app's cookies (the app's are in the runtime's own jar, NNCookies), so such a
// URL opens here instead: a full-screen panel with a WebView for the provider's pages. The panel never loads the app's
// origin: the first navigation back to it (the provider's redirect to the callback) closes the panel, and the app
// navigates to that URL itself, with its own cookies, so the session cookie the callback sets lands in the app's jar
// and the page it redirects to renders natively. Provider cookies stay in the WebView's CookieManager, as a browser
// keeps them. Back or ✕ cancels the flow: the page stays. Providers that refuse embedded web views (Google, Facebook)
// open in the system's browser instead (NNSystemSignIn, next-native.config.json `signIn.systemBrowser`); one that
// refuses the panel anyway (its page says `disallowed_useragent`) gets a log line and a dev-overlay hint with the fix.

package dev.nextnative.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import dev.nextnative.forms.NNServerActions
import dev.nextnative.forms.showDocument
import java.net.URI

object NNAuthSheet {
    /** Query parameters naming where a flow returns: OAuth 2.0 / OIDC, Supabase, Clerk, common return URLs. */
    val RETURN_PARAMETERS = setOf("redirect_uri", "redirect_to", "redirect_url", "return_to", "returnTo")
    private var current: Sheet? = null

    /** Whether `url` (http(s), another origin) names a way back to `origin` in one of RETURN_PARAMETERS. */
    fun returnsToApp(url: String, origin: String) = returnPaths(url, origin).isNotEmpty()

    /** The paths (decoded) of the ways back to `origin` that `url` (http(s), another origin) names in RETURN_PARAMETERS:
     *  the flow's callbacks, the only paths of the app's origin the panel hands back (iOS NNAuthSheet.returnPaths). */
    fun returnPaths(url: String, origin: String): Set<String> {
        val u = try { URI(url) } catch (e: Exception) { return emptySet() }
        if (u.scheme?.lowercase() !in setOf("http", "https") || sameOrigin(url, origin)) return emptySet()
        val decode = { s: String -> try { java.net.URLDecoder.decode(s.replace("+", "%20"), "UTF-8") } catch (e: IllegalArgumentException) { null } }
        return (u.rawQuery ?: return emptySet()).split('&').mapNotNull { pair ->
            val i = pair.indexOf('=')
            val back = if (i > 0 && decode(pair.substring(0, i)) in RETURN_PARAMETERS) decode(pair.substring(i + 1)) else null
            back?.takeIf { sameOrigin(it, origin) }?.let(::callbackPath)
        }.toSet()
    }

    fun callbackPath(url: String): String? = try { URI(url).path?.ifEmpty { null } ?: "/" } catch (e: Exception) { null }

    fun sameOrigin(a: String, b: String): Boolean {
        val x = try { URI(a) } catch (e: Exception) { return false }
        val y = try { URI(b) } catch (e: Exception) { return false }
        val port = { u: URI -> if (u.port >= 0) u.port else if (u.scheme?.lowercase() == "https") 443 else 80 }
        return x.scheme != null && x.scheme.equals(y.scheme, true) && x.host != null && x.host.equals(y.host, true) && port(x) == port(y)
    }

    /** Main: opens `url` in the panel when it starts a flow that returns to the app (true), else leaves it to the caller. */
    fun open(activity: Activity, url: String, origin: String?): Boolean {
        if (NNSystemSignIn.open(activity, url, origin)) return true // Google, Facebook, the app's `signIn.systemBrowser`
        if (origin == null || !returnsToApp(url, origin)) return false
        val sheet = current ?: Sheet(activity, origin, url).also { current = it }
        sheet.callbacks += returnPaths(url, origin) // (a second flow while one shows: it takes the panel)
        sheet.load(url)
        return true
    }

    /** Main: back while the panel shows cancels the flow (API 29–32; 33+ registers its own callback). */
    fun cancelIfShown(): Boolean {
        val sheet = current ?: return false
        sheet.close()
        return true
    }

    /** The hand-back (the panel's and the system browser's, NNSystemSignIn): the app requests the callback `url` with
     *  its own cookies and shows what it answers (Sheet.finish). Main. */
    fun handBack(url: String, key: String? = null) {
        // an activity made again in a new process (NNSystemSignIn.restore): the hand-back waits for its first screen
        if (NNNavigator.top == null) { waiting = url to key; return }
        NNNavigator.markOthersStale(null)
        step(url, key, 0)
    }

    /** One request of the hand-back; a redirect to another route handler of the app (Better Auth's form_post POST →
     *  its GET callback, its error route) is requested here too, as the browser follows it (iOS handBack's loop). With
     *  `key` (a sealed form_post), a POST of the sealed answer (`nn-sealed=…`, off the URL) with the key in a header
     *  (src/auth/server.ts). */
    private fun step(handBackUrl: String, key: String?, hops: Int) {
        val pairs = if (key == null) emptyList() else (URI(handBackUrl).rawQuery ?: "").split('&').filter { it.isNotEmpty() }
        val sealed = pairs.firstOrNull { it.startsWith("${NNSystemSignIn.SEALED_PARAM}=") }
        val rest = pairs.filter { it !== sealed }.joinToString("&")
        val url = if (sealed == null) handBackUrl else handBackUrl.substringBefore('?').substringBefore('#') + (if (rest.isEmpty()) "" else "?$rest")
        val body = sealed?.toByteArray() // (base64url: form-safe as it is)
        val headers = listOf("Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8") + NNRuntime.serverHeaders +
            (if (body != null) listOf(NNSystemSignIn.KEY_HEADER to key!!, "Content-Type" to "application/x-www-form-urlencoded") else emptyList())
        NNHttp.request(if (body != null) "POST" else "GET", url, headers, body, followRedirects = false) { res, error ->
            NNCore.post {
                if (res == null) { // the path, never the query (the one-time code)
                    val query = URI(url).rawQuery
                    val why = if (query.isNullOrEmpty()) error else error?.replace(query, "…")
                    Log.w("next-native", "sign-in: the callback ${URI(url).rawPath} failed: $why"); return@post
                }
                val screen = NNNavigator.top ?: return@post
                val location = res.header("Location")
                val target = if (res.status in 300..399 && location != null) NNHttp.resolve(url, location) else url
                val route = NNNavigator.route(target, screen.route)
                val isPage = route != null && dev.nextnative.nav.NNRoutes.of(screen.bundle.manifest).let { !it.hasPages || it.match(route) != null }
                if (location != null && !isPage && sameOrigin(target, url) && hops < 4) return@post step(target, null, hops + 1)
                if (location == null && !isPage) return@post NNServerActions.showDocument(url, res)
                if (route == screen.route) {
                    NNNavigator.refresh(screen)
                    // (a new document on the web: its islands start over too)
                    NNNavigator.onMain { if (dev.nextnative.web.NNWebShell.pages) dev.nextnative.web.NNWebIslands.reloadPages(screen) }
                } else NNNavigator.navigate(screen, target, replace = true)
            }
        }
    }

    private var waiting: Pair<String, String?>? = null

    /** Main, NNNavigator.start: the launch screen is on the stack; a hand-back that came before it goes now. */
    fun screenShown() { waiting?.let { waiting = null; handBack(it.first, it.second) } }

    /** A provider that refuses embedded web views (Google's `Error 403: disallowed_useragent`, also when reached through
     *  another site in the panel): the fix, in the log and on the dev overlay (iOS NNAuthSheet.refused). */
    fun refused(host: String) {
        val message = "$host refuses sign-in in an embedded web view (disallowed_useragent): open it in the system browser. " +
            "Add \"$host\" to signIn.systemBrowser in next-native.config.json (Google and Facebook are there by default) and " +
            "withNativeSignIn (@next-native/core/auth) to the app's callback route (docs/guides/sign-in-with-google.md)."
        Log.w("next-native", "sign-in: $message")
        NNDevHooks.notice?.invoke("Sign-in refused", message)
    }

    private class Sheet(private val activity: Activity, private val origin: String, first: String) {
        /** the flows' callbacks (returnPaths) */
        val callbacks = HashSet<String>()
        private val density = activity.resources.displayMetrics.density
        private val title = TextView(activity)
        private val web = WebView(activity)
        private val panel = FrameLayout(activity)
        private var back: Any? = null
        /** The views beside the panel and their accessibility importance before it came up. */
        private val covered = ArrayList<Pair<android.view.View, Int>>()

        init {
            val dark = (activity.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
            val background = if (dark) Color.rgb(18, 18, 18) else Color.WHITE
            val foreground = if (dark) Color.WHITE else Color.BLACK
            panel.setBackgroundColor(background)
            panel.elevation = 24 * density
            panel.isClickable = true // touches never reach the app below
            // TalkBack: a pane named by its title (announced when it appears), not a stop of its own (it acts on nothing);
            // the test id as its resource id (iOS: accessibilityIdentifier)
            panel.accessibilityDelegate = object : android.view.View.AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: android.view.View, info: android.view.accessibility.AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.viewIdResourceName = "nn-auth-sheet"
                    info.isClickable = false
                    info.removeAction(android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
                }
            }
            val barHeight = (52 * density).toInt()
            val bar = FrameLayout(activity)
            bar.addView(TextView(activity).apply {
                text = "✕"
                textSize = 20f
                setTextColor(foreground)
                gravity = Gravity.CENTER
                contentDescription = "Cancel"
                setOnClickListener { close() }
                nnButtonRole(this)
            }, FrameLayout.LayoutParams(barHeight, barHeight, Gravity.START or Gravity.CENTER_VERTICAL))
            title.textSize = 16f
            title.setTextColor(foreground)
            title.gravity = Gravity.CENTER
            bar.addView(title, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
            panel.addView(bar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, barHeight, Gravity.TOP))
            panel.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply { topMargin = barHeight })
            panel.setOnApplyWindowInsetsListener { _, insets ->
                val i = NNSystemBars.insets(insets, keyboard = true)
                (bar.layoutParams as FrameLayout.LayoutParams).topMargin = i.top
                (web.layoutParams as FrameLayout.LayoutParams).let { it.topMargin = i.top + barHeight; it.bottomMargin = i.bottom }
                panel.requestLayout()
                insets
            }
            configure()
            title.text = Uri.parse(first).host ?: ""
            if (Build.VERSION.SDK_INT >= 28) panel.accessibilityPaneTitle = title.text // before it is attached: PANE_APPEARED
            activity.addContentView(panel, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            // the app below is out of TalkBack's tree while the panel covers it, as a route sheet's page below
            // (NNNavigator.applyVisibility); its focus goes back to where it was when the panel goes
            NNNavigator.top?.view?.accessibility?.covered(true) // (first: hiding clears the reader's focus)
            (panel.parent as? ViewGroup)?.let { content ->
                for (i in 0 until content.childCount) content.getChildAt(i).takeIf { it !== panel }?.let {
                    covered.add(it to it.importantForAccessibility)
                    it.importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                }
            }
            panel.translationY = activity.window.decorView.height.toFloat()
            panel.animate().translationY(0f).setDuration(250).withEndAction { web.requestFocus() }.start() // TalkBack follows into the page
            if (Build.VERSION.SDK_INT >= 33) {
                val cb = OnBackInvokedCallback { close() }
                activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, cb)
                back = cb
            }
        }

        /** Another app (a custom scheme) opens only once the user says so, as Chrome asks before an external app: a
         *  page in the panel must not launch apps by itself (iOS NNAuthSheet.confirmOpen). */
        private fun confirmOpen(uri: Uri) {
            android.app.AlertDialog.Builder(activity)
                .setTitle("Open in another app?")
                .setMessage("This page wants to open a “${uri.scheme}:” link.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Open") { _, _ ->
                    try { activity.startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (e: Exception) { Log.w("next-native", "sign-in: cannot open ${uri.scheme}://${uri.host ?: ""}${uri.path ?: ""}: ${e.javaClass.simpleName}") /* never the query (a code; also in the exception's Intent) */ }
                }
                .show()
        }

        @SuppressLint("SetJavaScriptEnabled")
        private fun configure() {
            web.settings.allowFileAccess = false // (a provider's page reads no device files or content: URIs)
            web.settings.allowContentAccess = false
            web.settings.javaScriptEnabled = true
            web.settings.domStorageEnabled = true
            web.settings.setSupportMultipleWindows(false) // a provider page's window.open loads here
            web.webChromeClient = WebChromeClient()
            web.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (!request.isForMainFrame) return false
                    val url = request.url.toString()
                    val scheme = request.url.scheme?.lowercase()
                    if ((scheme == "http" || scheme == "https") && sameOrigin(url, origin)) {
                        // only the flow's callback, as NNSystemSignIn: a link on a page in the panel to another path of the
                        // app's origin does not make the app request it with its cookies (antigravity-security M7)
                        if (callbackPath(url) !in callbacks) { Log.w("next-native", "sign-in: a page in the panel went to ${request.url.path}, not the flow's callback: not followed"); return true }
                        // (WebView asks for GET navigations and redirects only: a callback POSTed with response_mode=form_post
                        // never reaches here and would load in the panel without the app's cookies: the design's ⬜)
                        finish(url)
                        return true
                    }
                    if (scheme !in setOf("http", "https", "about", "blob", "data")) { // a provider's own app or another scheme
                        if (scheme != "file" && scheme != "content" && scheme != "intent") confirmOpen(request.url) // (never the device's files / providers)
                        return true
                    }
                    return false
                }

                override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                    title.text = Uri.parse(url).host ?: ""
                }

                override fun onPageFinished(view: WebView, url: String) {
                    val host = Uri.parse(url).host ?: "the provider"
                    view.evaluateJavascript("!!document.body && document.body.innerText.indexOf('disallowed_useragent') >= 0") { r -> if (r == "true") refused(host) }
                }
            }
        }

        fun load(url: String) {
            title.text = Uri.parse(url).host ?: ""
            web.loadUrl(url)
        }

        /** The flow came back to the app's origin: the panel closes and the app requests `url` (the callback) with its
         *  own cookies, redirects not followed, as the browser tab would have loaded it. Every entry loads again when
         *  shown (signed in or out, pages may differ). The callback's redirect (Auth.js's, to the page the user wanted)
         *  takes the place of the page the flow left (that page loads again when it is the target); an app page's answer
         *  is that page; any other answer (a route handler's error text) shows as a document, as a form post's does.
         *  iOS NNAuthSheet.finish. */
        private fun finish(url: String) {
            close()
            handBack(url)
        }

        fun close() {
            if (current === this) current = null
            if (Build.VERSION.SDK_INT >= 33) (back as? OnBackInvokedCallback)?.let { activity.onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            back = null
            for ((v, was) in covered) v.importantForAccessibility = was
            if (covered.isNotEmpty()) NNNavigator.top?.view?.accessibility?.covered(false)
            covered.clear()
            web.stopLoading()
            panel.animate().translationY(panel.height.toFloat()).setDuration(200).withEndAction {
                (panel.parent as? ViewGroup)?.removeView(panel)
                web.destroy()
            }.start()
        }
    }
}

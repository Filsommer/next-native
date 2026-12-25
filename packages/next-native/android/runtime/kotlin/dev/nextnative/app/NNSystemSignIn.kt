// Sign-in flows that must run in the system's browser (SPEC §14 "OAuth sign-in", docs/guides/sign-in-with-google.md,
// iOS: Navigation/NNSystemSignIn.swift, lockstep).
//
// Google and Facebook refuse embedded web views (the in-app panel, NNAuthSheet): a flow to them opens in Chrome's Auth
// Tab (Chrome 137+; a Custom Tab where the browser has no Auth Tab), driven by its intent extras (no AndroidX), whose
// cookies are the browser's, not the app's. The flow is marked: `~nn-sign-in` appended to the authorize URL's `state`
// (OAuth's `redirect_uri` returns to the app), or `nn-sign-in=1` added to a broker's return URL (Supabase's
// `redirect_to`). The provider redirects to the app's callback in that browser; the server's helper (next-native/auth)
// answers a marked request with a redirect to `<scheme>:/<callback path>?<its query, the mark off>`: the Auth Tab
// returns it as the activity result, a Custom Tab as an intent to the app's filter (the manifest's VIEW filter for the
// scheme; MainActivity.onNewIntent). The app then requests the callback with its own cookie jar (NNAuthSheet.handBack,
// as after the panel): the library's checks run unchanged and the session cookie lands in NNCookies. Closing the tab
// (the result RESULT_CANCELED, or back in the app without an answer) leaves the page as it was. next-native.config.json
// `signIn` (src/cli/sign-in.ts) arrives as the manifest's meta-data `dev.nextnative.signIn`; without it the defaults.
// A provider that answers with a POST (`response_mode=form_post`: Sign in with Apple's web flow) always opens here (the
// panel cannot hand a POST back): the mark carries a random key per flow (`~nn-sign-in.<key>`); the helper seals the
// POSTed form with it and answers `<scheme>:/<path>?nn-sealed=…`; the hand-back sends the key in a header and the
// helper gives the form to the library's POST handler. `openFor` runs a flow whose
// answer goes to a callback instead (signInWithApple's web flow, modules/apple-sign-in).

package dev.nextnative.app

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.util.Log
import java.net.URI

object NNSystemSignIn {
    const val STATE_MARK = "~nn-sign-in"
    const val RETURN_PARAM = "nn-sign-in"
    val DEFAULT_HOSTS = listOf("accounts.google.com", "facebook.com", "appleid.apple.com", "provider=google", "provider=facebook", "provider=apple")
    const val KEY_HEADER = "X-Next-Native-Sign-In"
    const val SEALED_PARAM = "nn-sealed"
    /** The outcome's window event (next-native/auth onSystemSignInEnd): detail `{type: "success" | "cancel" | "error",
     *  message?}`. The page's visibilitychange / pagehide / pageshow come from the activity stopping behind the tab
     *  and starting again (NNWebBridge.emitLifecycle; iOS posts them around its sheet). juno-native-apis. */
    const val END_EVENT = "nn-system-sign-in"

    /** A flow's key: 32 random bytes, base64url (43 characters, unreserved in a URL). */
    fun newKey(): String {
        val b = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
        return android.util.Base64.encodeToString(b, android.util.Base64.URL_SAFE or android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP)
    }

    /** Whether the flow asks the provider to answer with a POST (`response_mode=form_post`). */
    fun formPost(url: String): Boolean = (try { URI(url).rawQuery } catch (e: Exception) { null } ?: "").split('&').any { it == "response_mode=form_post" }

    /** `systemBrowser` null = every sign-in flow. */
    data class Config(val systemBrowser: List<String>?, val scheme: String, val ephemeral: Boolean, val https: Boolean)

    @Volatile private var loaded: Config? = null

    fun config(activity: Activity): Config {
        loaded?.let { return it }
        val own = "nn-${activity.packageName}".lowercase()
        val json = try {
            @Suppress("DEPRECATION")
            activity.packageManager.getApplicationInfo(activity.packageName, PackageManager.GET_META_DATA).metaData?.getString("dev.nextnative.signIn")
        } catch (e: Exception) { null }
        val d = json?.let { try { dev.nextnative.model.NNJSON.asObject(dev.nextnative.model.NNJSON.parse(it)) } catch (e: Exception) { null } }
        val list = d?.get("systemBrowser")
        val c = Config(
            systemBrowser = if (list == "all") null else (list as? List<*>)?.mapNotNull { (it as? String)?.lowercase() } ?: DEFAULT_HOSTS,
            scheme = (d?.get("scheme") as? String)?.lowercase()?.ifEmpty { null } ?: own,
            ephemeral = d?.get("ephemeral") == true,
            https = d?.get("callback") == "https")
        loaded = c
        return c
    }

    /** The way back to `origin` that `url` names (a NNAuthSheet.RETURN_PARAMETERS query item): (name, URL), if a flow. */
    fun returnItem(url: String, origin: String): Pair<String, String>? {
        val u = try { URI(url) } catch (e: Exception) { return null }
        if (u.scheme?.lowercase() !in setOf("http", "https") || NNAuthSheet.sameOrigin(url, origin)) return null
        for (pair in (u.rawQuery ?: return null).split('&')) {
            val i = pair.indexOf('=')
            if (i <= 0) continue
            val name = Uri.decode(pair.substring(0, i))
            val value = Uri.decode(pair.substring(i + 1).replace("+", "%20"))
            if (name in NNAuthSheet.RETURN_PARAMETERS && NNAuthSheet.sameOrigin(value, origin)) return name to value
        }
        return null
    }

    /** Whether the flow `url` opens in the system browser: its host is an entry or below one, one of its query
     *  parameters is an entry `name=value`, or the app said "all". */
    fun wants(url: String, list: List<String>?): Boolean {
        if (list == null) return true
        val u = try { URI(url) } catch (e: Exception) { return false }
        val host = u.host?.lowercase() ?: ""
        val items = (u.rawQuery ?: "").split('&').mapNotNull { p ->
            val i = p.indexOf('=')
            if (i <= 0) null else Uri.decode(p.substring(0, i)).lowercase() to Uri.decode(p.substring(i + 1).replace("+", "%20")).lowercase()
        }
        return list.any { entry ->
            val eq = entry.indexOf('=')
            if (eq >= 0) items.any { it.first == entry.substring(0, eq) && it.second == entry.substring(eq + 1) }
            else host == entry || host.endsWith(".$entry")
        }
    }

    /** `url` with the mark: `state` + `~nn-sign-in.<key>` when the way back is OAuth's `redirect_uri` (a `state` of its
     *  own when there is none), else `nn-sign-in=1` added to the return URL in `returnName`. The rest keeps its bytes. */
    fun marked(url: String, returnName: String, key: String): String {
        val q = url.indexOf('?')
        if (q < 0) return url
        val hash = url.indexOf('#', q).let { if (it < 0) url.length else it }
        val pairs = url.substring(q + 1, hash).split('&').toMutableList()
        if (returnName == "redirect_uri") {
            val i = pairs.indexOfFirst { it.startsWith("state=") }
            if (i >= 0) pairs[i] = pairs[i] + "$STATE_MARK.$key" else pairs.add("state=$STATE_MARK.$key")
        } else {
            val i = pairs.indexOfFirst { p -> p.indexOf('=') > 0 && Uri.decode(p.substring(0, p.indexOf('='))) == returnName }
            if (i >= 0) {
                val raw = Uri.decode(pairs[i].substring(pairs[i].indexOf('=') + 1).replace("+", "%20"))
                val back = raw + (if ('?' in raw) "&" else "?") + "$RETURN_PARAM=1"
                pairs[i] = pairs[i].substring(0, pairs[i].indexOf('=') + 1) + Uri.encode(back, "-._~")
            }
        }
        return url.substring(0, q + 1) + pairs.joinToString("&") + url.substring(hash)
    }

    /** The callback URL on the app's origin for the browser's answer `answer`, when it is the flow's way back `back`:
     *  `<scheme>:/<path>?<query>` (the helper's) or, with `signIn.callback` https, the callback itself. */
    fun callback(answer: String, back: String, scheme: String): String? {
        val a = try { URI(answer) } catch (e: Exception) { return null }
        val b = try { URI(back) } catch (e: Exception) { return null }
        if (a.scheme.equals(scheme, ignoreCase = true)) {
            if (a.rawPath != b.rawPath) return null // only the flow's own callback
            return NNHttp.originOf(back) + a.rawPath + (a.rawQuery?.let { "?$it" } ?: "")
        }
        if (!NNAuthSheet.sameOrigin(answer, back) || a.rawPath != b.rawPath) return null
        return answer
    }

    // MARK: - The tab

    /** `onAnswer`: a module's flow (openFor): the answer URL, or null when it ended without one. */
    private class Flow(val id: Int, val back: String, val scheme: String, val key: String, val onAnswer: ((String?) -> Unit)? = null) { var returned = false; var code = -1; var error: String? = null }
    private var pending: Flow? = null
    private var flows = 0

    /** Main: opens `url` in the browser when it is a flow that needs it (true), else leaves it to the panel. */
    fun open(activity: Activity, url: String, origin: String?): Boolean {
        if (origin == null) return false
        val (name, back) = returnItem(url, origin) ?: return false
        val c = config(activity)
        if (!wants(url, c.systemBrowser) && !formPost(url)) return false
        // (a form_post cannot be caught as an https callback: it is a POST the browser must make; the scheme path)
        val https = c.https && back.startsWith("https://") && !formPost(url) && authTab(activity)
        return launch(activity, url, name, back, https, null)
    }

    /** Main: a module's flow (signInWithApple's web flow): `url` names `back` in `redirect_uri`; `onAnswer` gets the
     *  scheme URL the helper answers (or null: closed, replaced). The flow's key (its sealed answer opens with it), or
     *  null when no browser could open it. */
    fun openFor(activity: Activity, url: String, back: String, onAnswer: (String?) -> Unit): String? {
        // an https authorize URL only: JS names it, and an ACTION_VIEW of another scheme opens any app that takes it
        if (!url.startsWith("https://", ignoreCase = true)) return null
        val key = newKey()
        return if (launch(activity, url, "redirect_uri", back, false, onAnswer, key)) key else null
    }

    private fun launch(activity: Activity, url: String, name: String, back: String, https: Boolean, onAnswer: ((String?) -> Unit)?, key: String = newKey()): Boolean {
        val c = config(activity)
        val start = if (https) url else marked(url, name, key)
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(start))
        // a null session binder makes it a Custom Tab where there is no Auth Tab (androidx.browser AuthTabIntent.build)
        intent.putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
        intent.putExtra("androidx.browser.auth.extra.LAUNCH_AUTH_TAB", true)
        if (https) {
            val u = URI(back)
            intent.putExtra("androidx.browser.auth.extra.HTTPS_REDIRECT_HOST", u.host)
            intent.putExtra("androidx.browser.auth.extra.HTTPS_REDIRECT_PATH", u.rawPath)
        } else intent.putExtra("androidx.browser.auth.extra.REDIRECT_SCHEME", c.scheme)
        if (c.ephemeral) intent.putExtra("androidx.browser.customtabs.extra.ENABLE_EPHEMERAL_BROWSING", true)
        val flow = Flow(++flows, back, c.scheme, key, onAnswer)
        pending?.onAnswer?.invoke(null) // a second sign-in replaces the first (its tab's result is then ignored)
        pending = flow
        flow.code = NNActivityResults.launch(intent) { code, data -> result(flow, code, data) }
        if (flow.code < 0) { pending = null; return false }
        Log.i("next-native", "sign-in: ${Uri.parse(url).host} in the system browser (returns to ${URI(back).rawPath} by ${if (https) "https" else c.scheme})")
        return true
    }

    /** Whether the default browser has Chrome's Auth Tab (androidx CustomTabsClient.isAuthTabSupported; the manifest's
     *  <queries> for the Custom Tabs service, written with `signIn.callback` https). */
    private fun authTab(activity: Activity): Boolean = try {
        val pm = activity.packageManager
        @Suppress("DEPRECATION")
        val browser = pm.resolveActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://")), PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
        @Suppress("DEPRECATION")
        pm.queryIntentServices(Intent("android.support.customtabs.action.CustomTabsService"), PackageManager.GET_RESOLVED_FILTER)
            .any { it.serviceInfo?.packageName == browser && it.filter?.hasCategory("androidx.browser.auth.category.AuthTab") == true }
    } catch (e: Exception) { false }

    /** The Auth Tab's answer (RESULT_OK with the URL), or a Custom Tab closed (RESULT_CANCELED: its redirect, if any,
     *  comes as an intent, `newIntent`; else the flow ends when the app resumes, `resumed`). */
    private fun result(flow: Flow, code: Int, data: Intent?) {
        if (pending !== flow) return
        val answer = data?.data?.toString()
        if (code == Activity.RESULT_OK && answer != null) return complete(flow, answer)
        if (code != Activity.RESULT_CANCELED) { Log.w("next-native", "sign-in: the tab ended with $code"); flow.error = "the sign-in tab ended with $code" }
        flow.returned = true
    }

    /** Main, MainActivity.onNewIntent: a Custom Tab's redirect to the scheme (true: taken). */
    fun newIntent(uri: Uri?): Boolean {
        val flow = pending ?: return false
        val answer = uri?.toString() ?: return false
        if (!uri.scheme.equals(flow.scheme, ignoreCase = true)) return false
        if (callback(answer, flow.back, flow.scheme) == null) return false // not the flow's way back: a deep link
        complete(flow, answer)
        return true
    }

    // The app's process may end while the tab is in front (the system reclaims a background app: `am kill`); the
    // activity is made again, in a new process, for the tab's result. The pending flow goes into the activity's saved
    // state (MainActivity.onSaveInstanceState, the system's own store for that case) and comes back from it.
    private const val SAVED = "dev.nextnative.signIn.flow"

    /** Main, MainActivity.onSaveInstanceState. */
    fun save(out: android.os.Bundle) {
        val flow = pending ?: return
        if (flow.onAnswer != null) return // a module's flow: its JS promise ends with the process
        out.putStringArray(SAVED, arrayOf(flow.code.toString(), flow.back, flow.scheme, flow.key))
    }

    /** Main, MainActivity.onCreate in a new process: the flow the old one left pending takes the tab's result
     *  (NNActivityResults.adopt) or the Custom Tab's redirect (`newIntent`). */
    fun restore(saved: android.os.Bundle?) {
        if (pending != null) return
        val a = saved?.getStringArray(SAVED)?.takeIf { it.size == 4 } ?: return
        val code = a[0].toIntOrNull() ?: return
        val flow = Flow(++flows, a[1], a[2], a[3]).also { it.code = code }
        pending = flow
        NNActivityResults.adopt(code) { c, data -> result(flow, c, data) }
        Log.i("next-native", "sign-in: the app's process ended during the flow (returns to ${URI(flow.back).rawPath}): waiting for the browser's answer")
    }

    /** Main, MainActivity.onResume: back in the app without an answer (the tab closed): the page stays. */
    fun resumed() {
        val flow = pending ?: return
        if (!flow.returned) return
        NNNavigator.onMain {
            if (pending !== flow) return@onMain
            pending = null
            Log.i("next-native", "sign-in: cancelled")
            flow.onAnswer?.invoke(null) ?: ended(if (flow.error == null) "cancel" else "error", flow.error)
        }
    }

    /** A page flow's outcome on the page's window (iOS: NNSystemSignIn.ended). */
    private fun ended(type: String, message: String?) =
        dev.nextnative.modules.NNModuleEvents.emit(END_EVENT, if (message == null) mapOf("type" to type) else mapOf("type" to type, "message" to message))

    private fun complete(flow: Flow, answer: String) {
        pending = null
        val url = callback(answer, flow.back, flow.scheme)
            ?: return run {
                Log.w("next-native", "sign-in: ${answer.substringBefore('?')} is not the flow's way back (${URI(flow.back).rawPath}): ignored") // (never the query: the code)
                flow.onAnswer?.invoke(null) ?: ended("error", "the sign-in did not come back to its callback")
            }
        flow.onAnswer?.let { return it(answer) }
        ended("success", null)
        // a sealed form_post: the helper opens it with the flow's key (a header: never in a URL)
        val sealed = (URI(url).rawQuery ?: "").split('&').any { it.startsWith("$SEALED_PARAM=") }
        NNAuthSheet.handBack(url, if (sealed) flow.key else null)
    }
}

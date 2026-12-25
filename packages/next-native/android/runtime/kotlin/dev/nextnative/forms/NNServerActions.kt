// Server Actions over HTTP against the route on screen at the server (`serverUrl` or NNServerUrl), the port of
// ios/Runtime/Forms/NNServerActions.swift.
//
// From islands (actions.js), what Next's router sends (server-action-reducer.ts): POST <route> with `Next-Action: <id>`,
// `Accept: text/x-component` and React's encodeReply body (text, or multipart when it has FormData/Blobs). The response
// is a Flight payload `{a: result, t?: tree}` (+ `x-action-revalidated`) or a redirect (`x-action-redirect: url;type`).
// Native applies it first (re-renders the page from the tree, or navigates) and then hands the bytes to JS, which reads
// the result with React's Flight client, so optimistic state hands over to the new server props without a flicker.
// `Next-Router-State-Tree` is not sent: the server then renders the whole tree, which is what the native renderer draws.
//
// From a server-rendered `<form action={serverAction}>`, what a browser WITHOUT JavaScript sends: the same multipart
// body (`$ACTION_ID_<id>` or `$ACTION_REF_…` fields first, then the form's entries) to the same URL, without
// `Next-Action`. Next runs the action and answers with the page's HTML (not read) or a 303 to the redirect target; the
// page then reloads its payload (`GET ?_rsc`) as a browser would reload the page.
//
// Release (SPEC §15): requests are pinned to the deployment the app runs, whose ids the app has (NNRuntime.serverHeaders);
// a server that does not know an action (`x-nextjs-action-not-found`: another deployment answered) gets no retry with
// another deployment's id (this deployment's arguments would run on that one's code): the call fails as Next's
// (`UnrecognizedActionError`, actions.js), the page keeps what it shows (the user's input too), and that deployment
// becomes pending for the next safe point (NNDeployments.actionNotFound). An action's tree that does not name the
// running deployment is never rendered: the page loads again instead, as Next does.
//
// Requests run on the network pool; the DOM runs on nn-core, navigation on main.

package dev.nextnative.forms

import dev.nextnative.app.NNSystemBars
import android.util.Base64
import android.util.Log
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNHttp
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNRuntime
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.flight.Flight
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON
import java.io.ByteArrayOutputStream
import java.util.UUID

object NNServerActions {
    private const val TAG = "next-native"
    /** Forms being posted (no double submission while one is in flight). nn-core. */
    internal val posting = HashSet<NNElement>()

    /** Use the island POST, redirect handling and prefetch hold for a host onClick (iOS twin). */
    fun click(screen: NNScreen, request: String) {
        dev.nextnative.app.NNPrefetch.actionStarted()
        call(screen, request) { ok, json ->
            val result = try { NNJSON.asObject(NNJSON.parse(json)) } catch (_: Exception) { null }
            dev.nextnative.app.NNPrefetch.actionSettled(result?.get("revalidated") == true)
            if (result?.get("discardedRevalidation") == true) NNNavigator.onMain { NNNavigator.top?.let { NNNavigator.refresh(it) } }
            if (!ok || result?.get("notFound") == true) Log.w(TAG, "click Server Action failed")
        }
    }

    // MARK: islands

    /** `{id, body}` -> `{status, rsc, body, redirect?, redirectType?, notFound?}`; `{resolve: name}` -> `{id}` (dev
     *  bundles name actions by module and export: the dev layer looks the id up; release bundles name them by id).
     *  `done` runs on nn-core. */
    fun call(screen: NNScreen?, requestJSON: String, done: (Boolean, String) -> Unit) {
        fun fail(message: String) = done(false, NNJSONWriter.write(mapOf("message" to message)))
        // a request that got no answer (no server, refused, dropped): the call rejects as the browser's fetch() does
        // (actions.js: TypeError "Failed to fetch"), one whose body broke off after the headers as the body's reader
        // does ("network error"); the cause goes to the log (iOS: failNetwork)
        fun failNetwork(cause: String, body: Boolean = false) {
            Log.w(TAG, "Server Action request failed: $cause")
            done(false, NNJSONWriter.write(mapOf("network" to (if (body) "body" else "fetch"), "message" to cause)))
        }
        val request = try { NNJSON.asObject(NNJSON.parse(requestJSON)) } catch (e: Exception) { null } ?: return fail("bad request")
        (request["resolve"] as? String)?.let { name ->
            val lookup = dev.nextnative.app.NNDevHooks.actionId
            if (lookup == null) return fail("Server Action $name is not in the build's server reference manifest")
            dev.nextnative.render.NNImages.io.execute {
                val id = try { lookup(name) } catch (e: Exception) { null }
                NNCore.post {
                    if (id != null) done(true, NNJSONWriter.write(mapOf("id" to id)))
                    else fail("Server Action $name is not in the build's server reference manifest")
                }
            }
            return
        }
        val id = request["id"] as? String ?: return fail("bad request")
        val s = screen ?: return fail("no screen for the Server Action")
        val origin = NNHttp.origin(s.bundle) ?: return failNetwork("Server Actions need a server (serverUrl, NNServerUrl or the dev server)")
        val source = NNNavigator.Submission(s)
        val url = NNHttp.resolve(origin, dev.nextnative.nav.NNBasePath.server(source.route)) // (the page's URL: below next.config basePath)
        val headers = arrayListOf("Accept" to "text/x-component", "Next-Action" to id, "Origin" to NNHttp.originOf(origin))
        headers.addAll(NNRuntime.serverHeaders) // SPEC §15
        // from a modal route: the server renders the interception route's tree (Next's fetchServerAction sends Next-Url)
        if (s.loadInterception != null) headers.add("Next-Url" to (s.referringNextUrl ?: s.nextUrl))
        val body: ByteArray
        when (val b = request["body"]) {
            is String -> {
                headers.add("Content-Type" to "text/plain;charset=UTF-8")
                body = b.toByteArray(Charsets.UTF_8)
            }
            else -> {
                val parts = (b as? List<*> ?: emptyList<Any?>()).mapNotNull { NNMultipart.Part.fromJSON(it) }
                val m = NNMultipart(parts)
                headers.add("Content-Type" to m.contentType)
                body = m.data
            }
        }
        val navigations = NNNavigator.navigationsStarted
        var answered = false // the response's headers were in (a failure after them is the body's)
        NNHttp.request("POST", url, headers, body, stream = { _, _, _ -> answered = true; null }, page = true) { res, error -> // (page: as Next's fetchServerAction, through a page script's fetch)
            NNCore.post {
                if (res == null) return@post failNetwork(error ?: "no response", body = answered)
                val result = LinkedHashMap<String, Any?>()
                result["status"] = res.status.toDouble()
                result["body"] = String(res.body, Charsets.UTF_8)
                val rsc = res.header("Content-Type")?.startsWith("text/x-component") == true
                result["rsc"] = rsc
                result["type"] = res.header("Content-Type") ?: ""
                val notFound = res.header("x-nextjs-action-not-found") == "1"
                result["notFound"] = notFound
                if (notFound) NNNavigator.onMain { dev.nextnative.app.NNDeployments.actionNotFound(s) }
                val redirect = res.header("x-action-redirect")?.split(';', limit = 2)
                val target = redirect?.firstOrNull()?.let { redirectTarget(it, source.route) } ?: ""
                if (redirect != null && target.isNotEmpty()) {
                    result["redirect"] = target
                    val type = redirect.getOrNull(1)?.takeIf { it.isNotEmpty() } ?: "push"
                    result["redirectType"] = type
                    // Next sets x-action-revalidated on redirects too, and server-action-reducer invalidates its caches
                    // before it follows the redirect: the target (and the page left) must not come from before the action
                    val revalidated = (res.header("x-action-revalidated")?.toIntOrNull() ?: 0) > 0
                    if (revalidated) NNNavigator.markOthersStale(null)
                    // an app-relative target's payload in the response itself (Next's createRedirectRenderResult; the
                    // body is empty for another origin or a target that did not answer RSC): the navigation shows it, no
                    // second request (Next's server-action-reducer; iOS NNServerActions, lockstep)
                    val handed = if (!rsc || res.body.isEmpty()) null else try { Flight.parseResponse(res.body, s.bundle.moduleMap) } catch (e: Exception) { null }
                    // (and renders the target from the root then, `FreshnessPolicy.RefreshAll`: a layout the target shares
                    // with the page left shows what the action wrote; iOS NNPage.refreshesAll)
                    val payload = handed?.takeIf {
                        it.tree.isNotEmpty() && dev.nextnative.app.NNDeployments.other(res.header("x-nextjs-deployment-id"), it, dev.nextnative.app.NNDeployments.running(s.bundle)) == null }
                    if (revalidated) result["revalidated"] = true
                    return@post NNNavigator.onMain {
                        if (source.current) source.navigate(target, replace = type == "replace", refreshesAll = revalidated, payload = payload)
                        else if (revalidated) result["discardedRevalidation"] = true
                        NNCore.post { done(true, NNJSONWriter.write(result)) }
                    }
                } else if (rsc) {
                    val revalidated = (res.header("x-action-revalidated")?.toIntOrNull() ?: 0) > 0
                    // cut short (an intermediary that ended it, a drop the HTTP stack did not report: inside a row, or
                    // before rows its tree references): the call fails with React's message for a stream that closed
                    // early, as the action's promise rejects in the browser, and nothing of the tree renders (iOS
                    // NNServerActions, flight-resilience)
                    if (!apply(res.body, res.header("x-nextjs-deployment-id"), revalidated, s)) return@post fail("Connection closed.")
                    // a navigation started while the action ran discarded it (Next's action queue): what it revalidated
                    // shows once the queue drains, a refresh actions.js asks for then (Next's `needsRefresh`; iOS's twin)
                    if (revalidated && NNNavigator.navigationsStarted != navigations) result["discardedRevalidation"] = true
                }
                // (actions.js settles the prefetch hold with it: formOp "actionSettled")
                if ((res.header("x-action-revalidated")?.toIntOrNull() ?: 0) > 0) result["revalidated"] = true
                done(true, NNJSONWriter.write(result))
            }
        }
    }

    /** An action's `redirect('./x')` / `redirect('../x')` (`x-action-redirect` carries it as written): Next's server
     *  resolves it against the page's path as a directory (action-handler.js getAppRelativeRedirectUrl: `./subpage` from
     *  /subdir is /subdir/subpage, not a browser's /subpage); other targets stay as they are. iOS:
     *  NNServerActions.redirectTarget (lockstep). */
    fun redirectTarget(location: String, route: String): String {
        // (with next.config basePath, as Next's server-action-reducer: hasBasePath ? removeBasePath : as is)
        if (!location.startsWith(".")) return if (location.startsWith("/")) dev.nextnative.nav.NNBasePath.routeIfBelow(location) else location
        var base = route.substringBefore('#').substringBefore('?')
        if (!base.endsWith("/")) base += "/"
        val u = try { java.net.URI("http://n$base").resolve(location) } catch (e: Exception) { return location }
        return (u.rawPath?.ifEmpty { "/" } ?: "/") + (u.rawQuery?.let { "?$it" } ?: "") + (u.rawFragment?.let { "#$it" } ?: "")
    }

    /** Renders the tree an action response carries (the action revalidated or refreshed): islands keep their state and
     *  get the new props before the action settles in JS. nn-core. */
    private fun apply(data: ByteArray, deployment: String?, revalidated: Boolean, screen: NNScreen): Boolean {
        val payload = try { Flight.parseResponse(data, screen.bundle.moduleMap) } catch (e: Exception) {
            Log.w(TAG, "Server Action response: $e")
            return e !== dev.nextnative.flight.FlightPayloadError.Truncated // false: cut short, the call fails
        }
        if (revalidated) NNNavigator.markOthersStale(screen)
        if (payload.tree.isEmpty() || !NNNavigator.contains(screen)) return true
        // a tree that does not name the deployment the app runs (SPEC §15.1; Next omits the id on action responses of a
        // host with deployment ids): the page loads again, which adopts another deployment if one answers
        if (dev.nextnative.app.NNDeployments.other(deployment, payload, dev.nextnative.app.NNDeployments.running(screen.bundle)) != null) {
            NNNavigator.refresh(screen)
            return true
        }
        screen.render(screen.shown(payload))
        if (revalidated) NNNavigator.refreshUnder(screen) // from a modal page: the page under it shows the new data too
        return true
    }

    // MARK: forms without JavaScript

    /** The message a server form's thrown action reaches error.tsx with: next dev's error page names it (its
     *  `"message"`); `next start` answers "Internal Server Error", and React's production client has its message #441
     *  for an error the server's render omitted, as Chrome's error.tsx shows. iOS: NNServerActions.formActionError. */
    fun formActionError(body: ByteArray): String {
        val m = Regex(""""message":("(?:[^"\\]|\\.)*")""").find(String(body, Charsets.UTF_8))
        return m?.let { runCatching { NNJSON.parse(it.groupValues[1]) as? String }.getOrNull() }
            ?: "Minified React error #441; visit https://react.dev/errors/441 for the full message or use the non-minified dev environment for full errors and additional helpful warnings."
    }

    /** fetch()'s rejection when nothing answered (Chrome's words), and fetchServerAction's for an answer that is not a
     *  Flight payload. iOS: NNServerActions (lockstep). */
    const val FAILED_TO_FETCH = "Failed to fetch"
    const val UNEXPECTED_RESPONSE = "An unexpected response was received from the server."

    /** Posts a server-rendered form whose action is a Server Action, then reloads the page (or follows the redirect).
     *  A post that fails shows the error.tsx above the form (else global-error.js), as React's form action rethrows what
     *  Next's fetchServerAction rejected with in the browser: fetch()'s TypeError "Failed to fetch" when nothing answered
     *  (no server, refused, dropped); for an answer that is not Next's (a proxy's error page: no `Vary: rsc`) a
     *  text/plain body's text, else "An unexpected response was received from the server.". */
    fun submit(reference: NNServerReference, entries: List<NNFormEntry>, form: NNElement, document: NNDocument) {
        val screen = document.delegate as? NNScreen ?: return
        fun showError(message: String) {
            var root: NNElement? = form
            while (root?.parent != null) root = root.parent
            if (root === document.root) screen.showClientError(form, message, null, global = true)
        }
        val origin = NNHttp.origin(screen.bundle) ?: run {
            Log.w(TAG, "a Server Action form needs a server (serverUrl, NNServerUrl or the dev server)")
            return showError(FAILED_TO_FETCH)
        }
        if (!posting.add(form)) return
        val source = NNNavigator.Submission(screen)
        val route = source.route
        val body = NNMultipart(reference.formFields("1").map { NNMultipart.Part(it.first, it.second, null) } + entries.map {
            it.part ?: run { posting.remove(form); return showError(FILE_ERROR) }
        })
        val headers = listOf("Content-Type" to body.contentType, "Origin" to NNHttp.originOf(origin),
            "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8") + NNRuntime.serverHeaders
        NNHttp.request("POST", NNHttp.resolve(origin, dev.nextnative.nav.NNBasePath.server(route)), headers, body.data, followRedirects = false, page = true) { res, error ->
            NNCore.post {
                posting.remove(form)
                if (res == null) { Log.w(TAG, "Server Action form failed: $error"); return@post showError(FAILED_TO_FETCH) }
                // another deployment answered (it does not know the action, which did not run): the page keeps what it shows,
                // the user's input included, and that deployment is prepared with the Reload prompt (iOS: the same branch)
                if (res.header("x-nextjs-action-not-found") == "1") {
                    dev.nextnative.js.NNIslands.actionNotFound(reference.id, form, screen)
                    return@post NNNavigator.onMain { dev.nextnative.app.NNDeployments.actionNotFound(screen) }
                }
                // the action threw: Next answers 500 (no digest without JavaScript); in the browser React's form action
                // rethrows it into the nearest error.tsx above the form (else global-error.js), the page is not reloaded.
                // An error that is not Next's answer (a proxy's 502 page) is fetchServerAction's non-Flight error.
                val next = res.header("Vary")?.lowercase()?.contains("rsc") == true
                if (res.status >= 500 || (res.status >= 400 && !next)) {
                    NNNavigator.markOthersStale(screen) // (it may have revalidated before it threw)
                    return@post showError(if (next) formActionError(res.body)
                        else if (res.header("Content-Type") == "text/plain") String(res.body, Charsets.UTF_8) else UNEXPECTED_RESPONSE)
                }
                // (the redirect() target as given: below next.config basePath or not, as x-action-redirect: redirectTarget)
                val location = res.header("Location")?.takeIf { res.status in 300..399 }?.let { redirectTarget(it, route) }
                val moves = location != null && NNNavigator.route(location, route) != route
                NNNavigator.markOthersStale(if (moves) null else screen)
                NNNavigator.onMain {
                    if (!source.current) return@onMain
                    if (location != null) NNCore.post { dev.nextnative.js.NNIslands.remountSegment(form, screen) }
                    if (location != null && moves) source.navigate(location, refreshesAll = true)
                    else NNNavigator.refresh(screen)
                }
            }
        }
    }
}

private const val FILE_ERROR = "Could not read the selected file. Choose it again and retry."

/** `<form method=post action="/echo">` (HTML §4.10.21.3, "submit as entity body"): the entries as `enctype` (or the
 *  submitter's `formenctype`) says: application/x-www-form-urlencoded (the default), multipart/form-data or text/plain,
 *  POSTed to the action resolved against the page. A redirect (303, 302, 301, 307/308) is a new document of its Location,
 *  as a browser's GET of it; a page's answer (Next renders the page for a POST without `Next-Action`; a path the route
 *  table has a page for) is that page; any other answer (a route handler's HTML, JSON, text) is a document of its own, shown in a full-screen
 *  WebView dialog as the browser would show it (back closes it). iOS: NNServerActions.post. nn-core. */
fun NNServerActions.post(action: String, entries: List<NNFormEntry>, enctype: String, form: NNElement, document: NNDocument) {
    val screen = document.delegate as? NNScreen ?: return
    val origin = NNHttp.origin(screen.bundle) ?: run {
        Log.w("next-native", "a form posting to a URL needs a server (serverUrl, NNServerUrl or the dev server)")
        return
    }
    if (!posting.add(form)) return
    val source = NNNavigator.Submission(screen)
    val page = dev.nextnative.nav.NNBasePath.server(source.route) // (the page's URL: below next.config basePath)
    val url = NNHttp.resolve(NNHttp.resolve(origin, page), action.ifEmpty { page })
    val value = { e: NNFormEntry -> if (e.isFile) e.file?.name ?: "" else e.value } // a file's entry is its name (HTML)
    val (type, body) = when (enctype.lowercase()) {
        "multipart/form-data" -> NNMultipart(entries.map {
            it.part ?: run {
                posting.remove(form)
                screen.showClientError(form, FILE_ERROR, null, global = true)
                return
            }
        }).let { it.contentType to it.data }
        "text/plain" -> "text/plain;charset=UTF-8" to entries.joinToString("") { "${it.name}=${value(it)}\r\n" }.toByteArray()
        else -> "application/x-www-form-urlencoded" to entries.joinToString("&") { NNTextValue.formEncode(it.name) + "=" + NNTextValue.formEncode(value(it)) }.toByteArray()
    }
    val sameOrigin = NNHttp.originOf(url) == NNHttp.originOf(origin)
    val headers = listOf("Content-Type" to type, "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8") +
        (if (sameOrigin) listOf("Origin" to NNHttp.originOf(origin)) + NNRuntime.serverHeaders else emptyList())
    NNHttp.request("POST", url, headers, body, followRedirects = false) { res, error ->
        NNCore.post {
            posting.remove(form)
            if (res == null) { Log.w("next-native", "form post failed: $error"); return@post }
            val location = res.header("Location")
            if (res.status in 300..399 && location != null) {
                NNNavigator.markOthersStale(null) // the handler may have changed anything
                // a new document, as the browser's GET of the Location (iOS: navigate(document: true)): a redirect back to the
                // form's page with ?error= showed the typed email and password still in their fields (vela-release-build)
                NNNavigator.onMain { if (source.current) source.navigate(NNHttp.resolve(url, location), document = true) }
                return@post
            }
            // an app page's answer (Next renders the page for a POST without Next-Action): that page, from the route table
            // (a route handler's answer carries the same `Vary: rsc` from next start); without one (dev) by that header
            // (next dev sends it for pages only)
            val table = dev.nextnative.nav.NNRoutes.of(screen.bundle.manifest).takeIf { it.hasPages }
            val route = NNNavigator.route(url, source.route)?.takeIf {
                table?.let { t -> t.match(it) != null } ?: (res.header("Vary")?.lowercase()?.contains("rsc") == true)
            }
            if (route != null) {
                NNNavigator.markOthersStale(null)
                NNNavigator.onMain {
                    if (!source.current) return@onMain
                    if (route == source.route) NNNavigator.refresh(screen) else source.navigate(route, document = true)
                }
                return@post
            }
            showDocument(url, res, source)
        }
    }
}

/** An answer that is no page of the app (a route handler's HTML, JSON, text), shown as a browser shows a document: a
 *  full-screen WebView dialog (back closes it); text that is not HTML as preformatted text. HTML only when the server
 *  says so (an answer without a Content-Type is text, never a page of the app's origin); the dialog's WebView reads no
 *  files or content: URIs. iOS NNFormResponseSheet. */
fun NNServerActions.showDocument(url: String, res: NNHttp.Response, source: NNNavigator.Submission? = null) {
    val type = res.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
    val text = String(res.body, Charsets.UTF_8)
    val html = if (type == "text/html" || type == "application/xhtml+xml") text
        else "<meta name=viewport content='width=device-width'><pre style='white-space:pre-wrap'>" + text.replace("&", "&amp;").replace("<", "&lt;") + "</pre>"
    android.os.Handler(android.os.Looper.getMainLooper()).post {
        if (source?.current == false) return@post
        val activity = NNNavigator.activity ?: return@post
        val web = android.webkit.WebView(activity)
        web.settings.allowFileAccess = false
        web.settings.allowContentAccess = false
        web.loadDataWithBaseURL(url, html, "text/html", "utf-8", null)
        android.app.Dialog(activity, android.R.style.Theme_DeviceDefault_Light_NoActionBar).apply { setContentView(documentContent(web)); show() }
    }
}

// WebView draws through its own padding. Inset its viewport, including any display cutout.
internal fun documentContent(web: android.view.View) = android.widget.FrameLayout(web.context).apply {
    addView(web)
    setOnApplyWindowInsetsListener { v, insets ->
        val bars = NNSystemBars.insets(insets)
        v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
        insets
    }
}

/** A multipart/form-data body as browsers encode it (HTML "multipart/form-data encoding algorithm"). */
class NNMultipart(parts: List<Part>) {
    class Part(val name: String, val text: String?, val file: Triple<ByteArray, String, String>?) {
        companion object {
            /** From actions.js: `[name, string]` or `[name, {base64, type, name}]`. */
            fun fromJSON(json: Any?): Part? {
                val l = json as? List<*> ?: return null
                if (l.size != 2) return null
                val name = l[0] as? String ?: return null
                (l[1] as? String)?.let { return Part(name, it, null) }
                val f = l[1] as? Map<*, *> ?: return null
                val data = (f["base64"] as? String)?.let { try { Base64.decode(it, Base64.DEFAULT) } catch (e: Exception) { null } } ?: return null
                return Part(name, null, Triple(data, f["type"] as? String ?: "", f["name"] as? String ?: "blob"))
            }
        }
    }

    val boundary = "----NextNativeFormBoundary" + UUID.randomUUID().toString().replace("-", "").take(16)
    val data: ByteArray
    val contentType: String get() = "multipart/form-data; boundary=$boundary"

    init {
        val out = ByteArrayOutputStream()
        fun w(s: String) = out.write(s.toByteArray(Charsets.UTF_8))
        // names: quote and line breaks percent-encoded; text values: line breaks normalized to CRLF
        fun escape(s: String) = s.replace("\"", "%22").replace("\r", "%0D").replace("\n", "%0A")
        for (p in parts) {
            w("--$boundary\r\nContent-Disposition: form-data; name=\"${escape(p.name)}\"")
            val file = p.file
            if (file != null) {
                // a type that is not printable ASCII (a CR / LF would start a header) is "", as File API's Blob type
                val type = file.second.takeIf { t -> t.all { it in ' '..'~' } } ?: ""
                w("; filename=\"${escape(file.third)}\"\r\nContent-Type: ${type.ifEmpty { "application/octet-stream" }}\r\n\r\n")
                out.write(file.first)
            } else {
                val text = (p.text ?: "").replace("\r\n", "\n").replace("\r", "\n").replace("\n", "\r\n")
                w("\r\n\r\n$text")
            }
            w("\r\n")
        }
        w("--$boundary--\r\n")
        data = out.toByteArray()
    }
}

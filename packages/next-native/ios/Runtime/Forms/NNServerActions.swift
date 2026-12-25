// Server Actions over HTTP, against the route on screen at `bundle.origin` (the dev server, or the deployment).
//
// From islands (actions.js), what Next's router sends (server-action-reducer.ts): POST <route> with `Next-Action: <id>`,
// `Accept: text/x-component` and React's encodeReply body (text, or multipart when it has FormData/Blobs). The response
// is a Flight payload `{a: result, t?: tree}` (+ `x-action-revalidated`) or a redirect (`x-action-redirect: url;type`).
// Native applies it first (re-renders the page from `t`, or navigates) and then hands the bytes to JS, which reads
// the result with React's Flight client. `Next-Router-State-Tree` is not sent: the server then renders the whole
// tree, which is what the native renderer draws (SPEC §4.2).
//
// Release (SPEC §15): requests are pinned to the deployment the app runs, whose ids the app has; a server that does not
// know an action (`x-nextjs-action-not-found`: another deployment answered) gets no retry with another deployment's id
// (this deployment's arguments would run on that one's code): the call fails as Next's (`UnrecognizedActionError`), the
// page keeps what it shows (the user's input too), and that deployment becomes pending for the next safe point.
//
// From a server-rendered `<form action={serverAction}>`, what a browser WITHOUT JavaScript sends: the same multipart
// body (`$ACTION_ID_<id>` or `$ACTION_REF_…` fields first, then the form's entries) to the same URL, without
// `Next-Action`. Next runs the action and answers with the page's HTML (not read: the request is cancelled once the
// headers are in) or a 303 to the redirect target; the page then reloads its payload (`GET ?_rsc`) as a browser would
// reload the page.

import UniformTypeIdentifiers
import UIKit

@MainActor
enum NNServerActions {
    /// Forms being posted (no double submission while one is in flight).
    private static var posting: Set<ObjectIdentifier> = []
    #if DEBUG
    /// Dev: "<module key>#<export>" -> action id, from the companion (next dev's server reference manifest).
    private static var devIds: [String: String] = [:]
    #endif

    private struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// A host onClick has no JS promise consumer. Use the same POST, redirect
    /// handling and prefetch hold as an island (Android NNServerActions.click).
    static func click(_ request: String) {
        let prefetcher = NNAppShell.router?.prefetcher
        prefetcher?.actionStarted()
        call(request) { ok, json in
            let result = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
            prefetcher?.actionSettled(revalidated: result?["revalidated"] as? Bool == true)
            if result?["discardedRevalidation"] as? Bool == true, let router = NNAppShell.router, let top = router.top { router.refresh(top) }
            if !ok || result?["notFound"] as? Bool == true { NSLog("next-native: click Server Action failed") }
        }
    }

    // MARK: - Islands

    /// `{resolve: name}` -> `{id}` (dev), or `{id, body}` -> `{status, rsc, type, body, redirect?, redirectType?, notFound?}`.
    /// A request that got no answer (no server, refused, dropped) fails as `{network: "fetch"}`: the call rejects as
    /// the browser's fetch() does (actions.js: TypeError "Failed to fetch"); the cause goes to the log. (URLSession does
    /// not tell a drop after the headers from one before them, Android's twin does: "network error" there and in Chrome.)
    static func call(_ requestJSON: String, done: @escaping (Bool, String) -> Void) {
        let fail = { (message: String) in done(false, NNModuleRegistry.json(["message": message]) ?? "{}") }
        let failNetwork = { (cause: String) in
            NSLog("next-native: Server Action request failed: %@", cause)
            done(false, NNModuleRegistry.json(["network": "fetch", "message": cause]) ?? "{}")
        }
        guard let request = (try? JSONSerialization.jsonObject(with: Data(requestJSON.utf8))) as? [String: Any] else { return fail("bad request") }
        if let name = request["resolve"] as? String {
            Task { @MainActor in
                do { done(true, NNModuleRegistry.json(["id": try await resolve(name)]) ?? "{}") } catch { fail(error.localizedDescription) }
            }
            return
        }
        guard let id = request["id"] as? String, let router = NNAppShell.router, let page = router.top,
              let origin = router.bundle?.origin, let url = URL(string: NNBasePath.server(page.route), relativeTo: origin) else {
            return failNetwork("Server Actions need a server (serverUrl, -NNServerUrl or the dev server)")
        }
        let version = router.actionVersion
        var http = URLRequest(url: url.absoluteURL)
        http.httpMethod = "POST"
        http.setValue("text/x-component", forHTTPHeaderField: "Accept")
        http.setValue(id, forHTTPHeaderField: "Next-Action")
        http.setValue(origin.originString, forHTTPHeaderField: "Origin")
        NNDeployments.pin(&http) // SPEC §15: the deployment whose ids the app has
        // from a modal route (its slot's content): the server renders the interception route's tree, as Next's
        // fetchServerAction sends `Next-Url` (`previousNextUrl || nextUrl`) while the tree holds an interception route
        if page.isModal { http.setValue(page.referringNextUrl ?? page.nextUrl, forHTTPHeaderField: "Next-Url") }
        if let text = request["body"] as? String {
            http.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
            http.httpBody = Data(text.utf8)
        } else {
            let parts = (request["body"] as? [[Any]] ?? []).compactMap(NNMultipart.Part.init(json:))
            let body = NNMultipart(parts)
            http.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
            http.httpBody = body.data
        }
        let navigations = router.navigationsStarted
        Task { @MainActor in
            // through a page script's window.fetch first, as Next's fetchServerAction posts it in Chrome (NNPageFetch)
            let (http, pageFetch) = await NNPageFetch.decorated(http)
            do {
                let (data, response): (Data, URLResponse)
                do { (data, response) = try await NNRouteFetch.session.data(for: http) } catch { NNPageFetch.answered(pageFetch, nil); throw error }
                NNPageFetch.answered(pageFetch, response)
                NNScriptCookies.received(response) // http://localhost's Secure cookies, as Chrome keeps them
                let res = response as? HTTPURLResponse
                let header = { (name: String) in res?.value(forHTTPHeaderField: name) }
                var result: [String: Any] = ["status": res?.statusCode ?? 0, "body": String(decoding: data, as: UTF8.self),
                                             "rsc": header("Content-Type")?.hasPrefix("text/x-component") == true, "type": header("Content-Type") ?? "",
                                             "notFound": header("x-nextjs-action-not-found") == "1"]
                if result["notFound"] as? Bool == true {
                    // another deployment answered (no pinning, a pin past its max age): the action did not run, and it
                    // never runs on another deployment's code with this one's arguments; the call fails (actions.js),
                    // the page stays as it is, and that deployment is pending for the next safe point
                    NNDeployments.shared.actionNotFound(on: page)
                } else if case let (target, type)? = header("x-action-redirect").flatMap({ Self.redirect($0, page: page.route) }) {
                    result["redirect"] = target
                    result["redirectType"] = type
                    // Next sets x-action-revalidated on redirects too, and server-action-reducer invalidates its caches
                    // before it follows the redirect: the target (and the page left) must not come from before the action
                    let revalidated = Int(header("x-action-revalidated") ?? "") ?? 0 > 0
                    if revalidated { invalidate(router) }
                    // an app-relative target's payload in the response itself (Next's createRedirectRenderResult; the
                    // body is empty for another origin or a target that did not answer RSC): the navigation below shows
                    // it, no second request (Next's server-action-reducer). Android: NNServerActions.kt (lockstep).
                    await router.waitForBackSwipe()
                    if router.top === page, router.actionVersion == version, result["rsc"] as? Bool == true, !data.isEmpty, let route = router.appRoute(target, from: page.route),
                       let payload = try? await NNRouteFetch.parse(data, moduleMap: router.bundle?.moduleMap, response: true), !payload.tree.isEmpty,
                       NNRouteFetch.other(header("x-nextjs-deployment-id"), payload, running: router.deployment) == nil {
                        await router.waitForBackSwipe() // a swipe may have begun during parsing
                        router.handedPayload = (route, payload, FlightDataBytes(data))
                    }
                    // (and renders the target from the root then, `FreshnessPolicy.RefreshAll`: a layout the target
                    // shares with the page left shows what the action wrote, NNPage.refreshesAll)
                    router.opensRefreshingAll = revalidated
                    defer { router.opensRefreshingAll = false }
                    defer { router.handedPayload = nil }
                    // a push redirect (an action's default) is a navigation from the entry on screen, as Next's
                    // server-action-reducer makes it: a new history entry, a modal route's slot kept where the target
                    // has no page for it; a replace one replaces the entry
                    // (to the page on screen: it loads again, as Next's navigation to the same URL after the action's
                    // invalidation does; a navigation to the current route does nothing)
                    // (the user left the page while the action ran: they stay where they are, as Next's action queue
                    // discards an action a navigation preempted; what it revalidated shows by actions.js's refresh)
                    if router.top !== page || router.actionVersion != version { if revalidated { result["discardedRevalidation"] = true } }
                    else if router.appRoute(target, from: page.route) == page.route { router.markStale(except: page); router.refresh(page) }
                    else if result["redirectType"] as? String != "replace" { router.navigate(target) }
                    else if let screen = page.screen { router.screen(screen, redirect: target, push: false) }
                } else if result["rsc"] as? Bool == true {
                    // cut short (a dropped connection URLSession did not report, an intermediary that ended it: inside a
                    // row, or before rows its tree references): the call fails with React's message for a stream that
                    // closed early, as the action's promise rejects in the browser, and nothing of the tree renders
                    let revalidated = Int(header("x-action-revalidated") ?? "") ?? 0 > 0
                    guard await apply(data, deployment: header("x-nextjs-deployment-id"), revalidated: revalidated, to: page, in: router)
                    else { return fail("Connection closed.") }
                    // a navigation started while the action ran discarded it (Next's action queue): what it revalidated
                    // shows once the queue drains, a refresh actions.js asks for then (Next's `needsRefresh`)
                    if revalidated, router.navigationsStarted != navigations { result["discardedRevalidation"] = true }
                }
                // (actions.js settles the prefetch hold with it: formOp "actionSettled")
                if Int(header("x-action-revalidated") ?? "") ?? 0 > 0 { result["revalidated"] = true }
                done(true, NNModuleRegistry.json(result) ?? "{}")
            } catch {
                error is URLError ? failNetwork(error.localizedDescription) : fail(error.localizedDescription)
            }
        }
    }

    /// Renders the tree an action response carries (the action revalidated or refreshed): islands keep their state
    /// and get the new props before the action settles in JS. Other entries (every tab's) reload when shown again. A
    /// tree that does not name the deployment the app runs (the retry on the latest deployment; on a host with deployment
    /// ids every action response, which Next sends without the header) is not rendered (SPEC §15.1): the page loads
    /// again instead, as Next does then, and that request adopts another deployment if one answers.
    /// False when the response was cut short (flight-resilience): nothing of it renders, and the call fails.
    private static func apply(_ data: Data, deployment header: String?, revalidated: Bool, to page: NNPage, in router: NNRouter) async -> Bool {
        let payload: NNRoutePayload
        do { payload = try await NNRouteFetch.parse(data, moduleMap: router.bundle?.moduleMap, response: true) } catch {
            return error as? FlightPayloadError != .truncated
        }
        if revalidated { invalidate(router, except: page) }
        guard !payload.tree.isEmpty, router.pages.contains(where: { $0 === page }) else { return true }
        guard NNRouteFetch.other(header, payload, running: router.deployment) == nil else { router.refresh(page); return true }
        page.show(payload, bytes: FlightDataBytes(data), source: .live, scope: .route)
        if revalidated { router.refreshUnder(page) } // from a modal route: the page under it shows the new data too
        return true
    }

    /// The action may have changed the server's data: every entry but `page` (every tab's) loads again when shown
    /// again, and no prefetched or visited page (NNClientCache) is reused.
    private static func invalidate(_ router: NNRouter, except page: NNPage? = nil) {
        router.markStale(except: page)
        router.invalidatePrefetches()
    }

    /// Islands name actions "<module key>#<export>": in dev until next dev has compiled them (server-actions.ts), in
    /// release builds by deployment (SPEC §15) always; the id is the current deployment's.
    private static func resolve(_ name: String) async throws -> String {
        if let id = NNAppShell.router?.bundle?.manifest.actions?[name] { return id }
        #if DEBUG
        if let id = devIds[name] { return id }
        if let config = NNDevConfig.current, let companion = config.companion {
            var request = URLRequest(url: companion.appendingPathComponent("__nn/server-references.json"))
            if let token = config.companionToken { request.setValue(token, forHTTPHeaderField: "X-NN-Token") }
            let (data, _) = try await NNRouteFetch.session.data(for: request)
            devIds = (try? JSONSerialization.jsonObject(with: data)) as? [String: String] ?? [:]
            if let id = devIds[name] { return id }
        }
        #endif
        throw Failure(message: "Server Action \(name) is not in the build's server reference manifest")
    }

    // MARK: - Forms without JavaScript

    /// `x-action-redirect: url;type` as Next's server-action-reducer reads it (`split(';')`: an empty piece stays a piece):
    /// the target and the type ("push" when absent or empty); nil for an empty target (`""`, `";"`, `";push"`): no
    /// redirect. Android: NNServerActions (lockstep).
    static func redirect(_ header: String, page route: String) -> (target: String, type: String)? {
        let parts = header.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let target = parts.first.map { redirectTarget($0, page: route) } ?? ""
        guard !target.isEmpty else { return nil }
        return (target, parts.count > 1 && !parts[1].isEmpty ? parts[1] : "push")
    }

    /// An action's `redirect('./x')` / `redirect('../x')` (`x-action-redirect` carries it as written): Next's server
    /// resolves it against the page's path as a directory (action-handler.js getAppRelativeRedirectUrl: `./subpage` from
    /// /subdir is /subdir/subpage, not a browser's /subpage); other targets stay as they are. Android:
    /// NNServerActions.redirectTarget (lockstep).
    static func redirectTarget(_ location: String, page route: String) -> String {
        // (with next.config basePath, as Next's server-action-reducer: hasBasePath ? removeBasePath : as is)
        guard location.hasPrefix(".") else { return location.hasPrefix("/") ? NNBasePath.routeIfBelow(location, base: NNBasePath.app.path) : location }
        var base = String(route.prefix { $0 != "?" && $0 != "#" })
        if !base.hasSuffix("/") { base += "/" }
        guard let url = URL(string: location, relativeTo: URL(string: "http://n" + base))?.absoluteURL else { return location }
        return url.path(percentEncoded: true) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")
            + (url.fragment(percentEncoded: true).map { "#" + $0 } ?? "")
    }

    /// Posts a server-rendered form whose action is a Server Action, then reloads the page (or follows the redirect).
    /// A post that fails shows the error.tsx above the form (else global-error.js), as React's form action rethrows
    /// what Next's fetchServerAction rejected with in the browser: fetch()'s TypeError "Failed to fetch" when nothing
    /// answered (no server, refused, dropped); for an answer that is not Next's (a proxy's error page: no `Vary: rsc`)
    /// a text/plain body's text, else "An unexpected response was received from the server.".
    static func submit(_ reference: NNServerReference, entries: [NNFormEntry], form: NNElement, in document: NNDocument) {
        guard let screen = document.delegate as? NNScreenController, let router = NNAppShell.router,
              screen === router.screen, let page = router.top else { return }
        let showError = { (message: String) in
            var root: NNElement? = form
            while let p = root?.parent { root = p }
            guard root === document.root, screen === router.screen else { return }
            screen.showClientError(above: form, message: message, digest: nil, global: true)
        }
        guard let origin = router.bundle?.origin, let url = URL(string: NNBasePath.server(page.route), relativeTo: origin) else {
            NSLog("next-native: a Server Action form needs a server (serverUrl, -NNServerUrl or the dev server)")
            return showError(failedToFetch)
        }
        let key = ObjectIdentifier(form)
        guard posting.insert(key).inserted else { return }
        let parts = entries.compactMap(\.part)
        guard parts.count == entries.count else {
            posting.remove(key)
            return showError("Could not read the selected file. Choose it again and retry.")
        }
        let body = NNMultipart(reference.formFields(prefix: "1").map { NNMultipart.Part(name: $0.name, text: $0.value) } + parts)
        let version = router.actionVersion
        var http = URLRequest(url: url.absoluteURL)
        http.httpMethod = "POST"
        NNDeployments.pin(&http)
        http.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
        http.setValue(origin.originString, forHTTPHeaderField: "Origin")
        http.setValue("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", forHTTPHeaderField: "Accept")
        http.httpBody = body.data
        Task { @MainActor in
            defer { posting.remove(key) }
            let (http, pageFetch) = await NNPageFetch.decorated(http) // (as above: React posts the form's action with fetch)
            do {
                let (bytes, response): (URLSession.AsyncBytes, URLResponse)
                do { (bytes, response) = try await NNRouteFetch.session.bytes(for: http, delegate: NNNoRedirects.shared) } catch { NNPageFetch.answered(pageFetch, nil); throw error }
                NNPageFetch.answered(pageFetch, response)
                NNScriptCookies.received(response)
                let res = response as? HTTPURLResponse
                if res?.value(forHTTPHeaderField: "x-nextjs-action-not-found") == "1" {
                    bytes.task.cancel()
                    NNIslandsRuntime.shared.actionNotFound(reference.id, form: form, in: screen)
                    return NNDeployments.shared.actionNotFound(on: page)
                }
                // the action threw: Next answers 500 (no digest without JavaScript); in the browser React's form action
                // rethrows it into the nearest error.tsx above the form (else global-error.js), the page is not reloaded.
                // An error that is not Next's answer (a proxy's 502 page) is fetchServerAction's non-Flight error.
                let next = res?.value(forHTTPHeaderField: "Vary")?.lowercased().contains("rsc") == true
                if let status = res?.statusCode, status >= 500 || (status >= 400 && !next) {
                    var body = Data()
                    for try await byte in bytes { body.append(byte); if body.count >= 1 << 20 { break } }
                    bytes.task.cancel()
                    invalidate(router, except: page) // (it may have revalidated before it threw)
                    return showError(next ? formActionError(body) : res?.value(forHTTPHeaderField: "Content-Type") == "text/plain"
                        ? String(decoding: body, as: UTF8.self) : unexpectedResponse)
                }
                bytes.task.cancel() // the HTML of the re-rendered page is not needed: the payload is fetched next
                await router.waitForBackSwipe()
                guard router.top === page, router.actionVersion == version else { invalidate(router); return }
                // (a Location on the app's origin is absolute: `http://host/` is the page on screen, which reloads below)
                // (the redirect() target as given: below next.config basePath or not, as x-action-redirect: redirectTarget)
                if let status = res?.statusCode, (300..<400).contains(status), let header = res?.value(forHTTPHeaderField: "Location"),
                   case let location = redirectTarget(header, page: page.route), router.appRoute(location, from: page.route) != page.route {
                    invalidate(router) // the action may have revalidated anything, the target and the page left too
                    // (so the target loads from the root, its layouts shared with the page left included: Next's
                    // FreshnessPolicy.RefreshAll after an action that revalidated, NNPage.refreshesAll)
                    router.opensRefreshingAll = true
                    router.navigate(location)
                    router.opensRefreshingAll = false
                    NNIslandsRuntime.shared.remountSegment(above: form, in: screen)
                } else {
                    if let status = res?.statusCode, status >= 400 { NSLog("next-native: Server Action form: HTTP %d", status) }
                    invalidate(router, except: page) // the action may have revalidated anything
                    router.refresh(page)
                    // (a redirect to the page on screen)
                    if let status = res?.statusCode, (300..<400).contains(status) { NNIslandsRuntime.shared.remountSegment(above: form, in: screen) }
                }
            } catch {
                NSLog("next-native: Server Action form failed: %@", error.localizedDescription)
                if (error as? URLError)?.code != .cancelled { showError(failedToFetch) }
            }
        }
    }

    /// fetch()'s rejection when nothing answered (Chrome's words), and fetchServerAction's for an answer that is not a
    /// Flight payload. Android: NNServerActions (lockstep).
    static let failedToFetch = "Failed to fetch"
    static let unexpectedResponse = "An unexpected response was received from the server."
}

extension NNServerActions {
    /// The message a server form's thrown action reaches error.tsx with: next dev's error page names it (its
    /// `"message"`); `next start` answers "Internal Server Error", and React's production client has its message #441
    /// for an error the server's render omitted, as Chrome's error.tsx shows. Android: NNServerActions.formActionError.
    nonisolated static func formActionError(_ body: Data) -> String {
        let text = String(decoding: body, as: UTF8.self)
        if let r = text.range(of: #""message":"((?:[^"\\]|\\.)*)""#, options: .regularExpression),
           let s = try? JSONSerialization.jsonObject(with: Data(("[" + text[r].dropFirst(10) + "]").utf8), options: []) as? [String], let m = s.first {
            return m
        }
        return "Minified React error #441; visit https://react.dev/errors/441 for the full message or use the non-minified dev environment for full errors and additional helpful warnings."
    }

    /// `<form method=post action="/echo">` (HTML §4.10.21.3, "submit as entity body"): the entries as `enctype` (or the
    /// submitter's `formenctype`) says: application/x-www-form-urlencoded (the default), multipart/form-data or
    /// text/plain, POSTed to the action resolved against the page. A redirect (303, 302, 301, 307/308) is a new document
    /// of its Location, as a browser's GET of it; a page's answer (Next renders the page for a POST without
    /// `Next-Action`; a path the route table has a page for) is that page; any other answer (a route handler's HTML, JSON, text) is a document of
    /// its own, shown in a web view sheet as the browser would show it. Android: forms/NNFormPost.kt.
    static func post(to action: String, entries: [NNFormEntry], enctype: String, form: NNElement, in document: NNDocument) {
        guard let router = NNAppShell.router, let page = router.top, let origin = router.bundle?.origin,
              case let pageURL = NNBasePath.server(page.route), // (the page's URL: below next.config basePath)
              let url = URL(string: action.isEmpty ? pageURL : action, relativeTo: URL(string: pageURL, relativeTo: origin)) else {
            return NSLog("next-native: a form posting to a URL needs a server (serverUrl, -NNServerUrl or the dev server)")
        }
        let key = ObjectIdentifier(form)
        guard posting.insert(key).inserted else { return }
        let version = router.actionVersion
        var http = URLRequest(url: url.absoluteURL)
        http.httpMethod = "POST"
        // the app's own headers (the pin, x-nn-runtime, Origin) go to its server only (Android: NNServerActions.postForm)
        let sameOrigin = url.originString == origin.originString
        if sameOrigin { NNDeployments.pin(&http) }
        switch enctype.lowercased() {
        case "multipart/form-data":
            let parts = entries.compactMap(\.part)
            guard parts.count == entries.count else {
                posting.remove(key)
                (document.delegate as? NNScreenController)?.showClientError(above: form, message: "Could not read the selected file. Choose it again and retry.", digest: nil, global: true)
                return
            }
            let body = NNMultipart(parts)
            http.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
            http.httpBody = body.data
        case "text/plain":
            http.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
            http.httpBody = Data(entries.map { "\($0.name)=\($0.file != nil ? $0.file??.name ?? "" : $0.value)\r\n" }.joined().utf8)
        default: // a file's entry is its name (HTML)
            http.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            http.httpBody = Data(entries.map { NNForms.formEncode($0.name) + "=" + NNForms.formEncode($0.file != nil ? $0.file??.name ?? "" : $0.value) }.joined(separator: "&").utf8)
        }
        if sameOrigin { http.setValue(origin.originString, forHTTPHeaderField: "Origin") }
        http.setValue("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", forHTTPHeaderField: "Accept")
        Task { @MainActor in
            defer { posting.remove(key) }
            do {
                let (data, response) = try await (sameOrigin ? NNRouteFetch.session : otherOrigins).data(for: http, delegate: NNNoRedirects.shared)
                NNScriptCookies.received(response)
                let res = response as? HTTPURLResponse
                await router.waitForBackSwipe()
                guard router.top === page, router.actionVersion == version else { invalidate(router); return }
                if let status = res?.statusCode, (300..<400).contains(status), let location = res?.value(forHTTPHeaderField: "Location") {
                    invalidate(router) // the handler may have changed anything
                    return router.navigate(URL(string: location, relativeTo: url)?.absoluteString ?? location, document: true)
                }
                // an app page's answer (Next renders the page for a POST without Next-Action): that page, from the route table
                // (a route handler's answer carries the same `Vary: rsc` from next start); without one (dev) by that header
                // (next dev sends it for pages only)
                let table = router.bundle?.routeTable.flatMap { $0.routing.pages.isEmpty ? nil : $0 }
                let path = url.path(percentEncoded: true) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")
                if url.host == origin.host, url.port == origin.port, let route = NNBasePath.route(path).flatMap({ NNRouter.route($0, from: page.route) }),
                   table.map({ $0.match(route) != nil }) ?? (res?.value(forHTTPHeaderField: "Vary")?.lowercased().contains("rsc") == true) {
                    invalidate(router)
                    return route == page.route ? router.refresh(page) : router.navigate(route, document: true)
                }
                NNFormResponseSheet.show(data, type: NNFormResponseSheet.declaredType(res), encoding: res?.textEncodingName, url: url)
            } catch {
                NSLog("next-native: form post failed: %@", error.localizedDescription)
            }
        }
    }
}

extension NNServerActions {
    /// Form posts to other origins: the browser's User-Agent, none of the app's headers (NNRouteFetch.session adds x-nn-runtime).
    static let otherOrigins: URLSession = {
        let config = URLSessionConfiguration.default
        config.httpAdditionalHeaders = ["User-Agent": NNWebPlatformIOS.userAgent]
        return URLSession(configuration: config)
    }()
}

/// A form post's answer that is no page of the app, shown as a browser shows a document: a page sheet with a web view
/// (WebKit loaded on first use, WebIslands/NNWebKit); text that is not HTML (JSON, plain text) as preformatted text.
@MainActor
enum NNFormResponseSheet {
    private static weak var presented: UIViewController?
    /// A document (or its share sheet) is on screen: a launch onto one has no page (the DEBUG test hook, NNTestScript).
    static var isShown: Bool { presented?.presentingViewController != nil }

    /// HTML only when the server says so (`type`: the Content-Type's essence, declaredType): an answer without a type is
    /// shown as text, never run as a page of the app's origin (URLSession's mimeType guesses one: not used).
    static func show(_ data: Data, type: String?, encoding: String?, url: URL) {
        let text = String(data: data, encoding: .utf8) ?? String(decoding: data, as: UTF8.self)
        let html = type == "text/html" || type == "application/xhtml+xml" ? text
            : "<meta name=viewport content='width=device-width'><pre style='white-space:pre-wrap'>" + text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;") + "</pre>"
        web { _ = $0.perform(NSSelectorFromString("loadHTMLString:baseURL:"), with: html, with: url) }
    }

    /// A GET navigation's answer that is no page (NNRouter.leave): an attachment (`Content-Disposition: attachment`) in
    /// the share sheet, as a browser downloads it; text (HTML, JSON, plain text, XML) as `show` above; anything else (a
    /// PDF, an image) from a file in the web view, as Safari shows it (Android NNNavigator.leave).
    static func show(_ data: Data, response: HTTPURLResponse, url: URL) {
        let type = declaredType(response) ?? "", disposition = response.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let attachment = disposition.lowercased().hasPrefix("attachment")
        if !attachment, type.isEmpty || type.hasPrefix("text/") || type.contains("json") || type.contains("xml") {
            return show(data, type: type, encoding: response.textEncodingName, url: url)
        }
        let named = disposition.components(separatedBy: "filename=").dropFirst().first?.split(separator: ";").first
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "\" ")) }.flatMap { $0.isEmpty ? nil : $0 }
        let (name, shown) = documentFile(named ?? url.lastPathComponent, type: type, attachment: attachment)
        let dir = FileManager.default.temporaryDirectory.appending(path: "nn-documents/" + UUID().uuidString)
        let file = dir.appending(path: name)
        guard (try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)) != nil, (try? data.write(to: file)) != nil else { return }
        if !shown { return present(UIActivityViewController(activityItems: [file], applicationActivities: nil)) }
        web { _ = $0.perform(NSSelectorFromString("loadFileURL:allowingReadAccessToURL:"), with: file, with: dir) }
    }

    /// The file of a document answer: shown in the web view only when its type is one WebKit renders from the file's
    /// extension as Safari shows it (a PDF, a picture, a video), the extension then the type's, never the server's
    /// name's (`application/octet-stream` named x.html, or x.svg, ran as a page from a file: URL); any other answer goes
    /// to the share sheet, as a browser downloads it. The name: one name in our folder (NNWebPlatformIOS.fileName).
    static func documentFile(_ name: String, type: String, attachment: Bool) -> (name: String, shown: Bool) {
        let base = NNWebPlatformIOS.fileName(name) ?? "document"
        guard !attachment, let t = UTType(mimeType: type), !t.isDynamic, !t.conforms(to: .svg), !t.conforms(to: .html), !t.conforms(to: .xml),
              t.conforms(to: .pdf) || t.conforms(to: .image) || t.conforms(to: .audiovisualContent), let ext = t.preferredFilenameExtension else { return (base, false) }
        let stem = (base as NSString).deletingPathExtension
        return ((stem.isEmpty ? "document" : stem) + "." + ext, true)
    }

    /// The response's Content-Type essence (`text/html`; lowercased, no parameters), nil without one.
    static func declaredType(_ response: URLResponse?) -> String? {
        guard let value = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") else { return nil }
        let essence = value.split(separator: ";", maxSplits: 1).first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        return essence.isEmpty ? nil : essence
    }

    /// A page sheet with a web view (WebKit loaded on first use) that `load` fills: no JavaScript (Android's dialog runs
    /// none either) and a data store of its own, not the app's default one (NNAuthSheet's sign-in sessions).
    private static func web(_ load: @escaping (UIView) -> Void) {
        NNWebKit.load { ok in
            guard ok, let configuration = (NSClassFromString("WKWebViewConfiguration") as? NSObject.Type)?.init(),
                  let store = (NSClassFromString("WKWebsiteDataStore") as AnyObject?)?.perform(NSSelectorFromString("nonPersistentDataStore"))?.takeUnretainedValue() else { return }
            configuration.setValue(store, forKey: "websiteDataStore")
            configuration.setValue(false, forKeyPath: "defaultWebpagePreferences.allowsContentJavaScript")
            let web = NNWebKit.webView(configuration: configuration, uiDelegate: nil)
            load(web)
            present(documentController(web))
        }
    }

    // A web view filling the sheet can put the first glyph under its rounded
    // corner. Inset the viewport without changing the document's CSS.
    static func documentController(_ web: UIView) -> UIViewController {
        let vc = UIViewController()
        vc.modalPresentationStyle = .pageSheet
        vc.view.backgroundColor = .systemBackground
        vc.view.addSubview(web)
        web.translatesAutoresizingMaskIntoConstraints = false
        let vertical: UILayoutGuide
        if #available(iOS 26, *) {
            vertical = vc.view.layoutGuide(for: .safeArea(cornerAdaptation: .vertical))
        } else {
            vertical = vc.view.layoutMarginsGuide
        }
        let safe = vc.view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: vertical.topAnchor),
            web.bottomAnchor.constraint(equalTo: vertical.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
        ])
        return vc
    }

    private static func present(_ vc: UIViewController) {
        var top = NNAppShell.router?.view.window?.rootViewController
        while let p = top?.presentedViewController { top = p }
        // (a share sheet is a popover on an iPad: without a source UIKit raises; the screen's centre, no arrow)
        if let popover = vc.popoverPresentationController, let view = top?.view {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        top?.present(vc, animated: true)
        presented = vc
    }
}

private extension URL {
    /// `scheme://host[:port]`, what a browser sends as `Origin`.
    var originString: String {
        var c = URLComponents()
        c.scheme = scheme
        c.host = host
        c.port = port
        return c.string ?? absoluteString
    }
}

/// Lets a 303 from a form post through to the caller instead of following it.
private final class NNNoRedirects: NSObject, URLSessionTaskDelegate {
    static let shared = NNNoRedirects()
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

/// A multipart/form-data body as browsers encode it (HTML "multipart/form-data encoding algorithm").
struct NNMultipart {
    struct Part {
        let name: String
        let text: String?
        let file: (data: Data, type: String, filename: String)?

        init(name: String, text: String) {
            self.name = name
            self.text = text
            file = nil
        }

        init(name: String, data: Data, type: String, filename: String) {
            self.name = name
            text = nil
            file = (data, type, filename)
        }

        /// From actions.js: `[name, string]` or `[name, {base64, type, name}]`.
        init?(json: [Any]) {
            guard json.count == 2, let name = json[0] as? String else { return nil }
            self.name = name
            if let text = json[1] as? String {
                self.text = text
                file = nil
            } else if let f = json[1] as? [String: Any], let data = (f["base64"] as? String).flatMap({ Data(base64Encoded: $0) }) {
                text = nil
                file = (data, f["type"] as? String ?? "", f["name"] as? String ?? "blob")
            } else {
                return nil
            }
        }
    }

    let boundary = "----NextNativeFormBoundary" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16)
    let data: Data

    var contentType: String { "multipart/form-data; boundary=\(boundary)" }

    init(_ parts: [Part]) {
        var out = Data()
        // names: quote and line breaks percent-encoded; text values: line breaks normalized to CRLF
        let escape = { (s: String) in s.replacingOccurrences(of: "\"", with: "%22").replacingOccurrences(of: "\r", with: "%0D").replacingOccurrences(of: "\n", with: "%0A") }
        for p in parts {
            out += Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(escape(p.name))\"".utf8)
            if let file = p.file {
                // a type that is not printable ASCII (a CR / LF would start a header) is "", as File API's Blob type
                let type = file.type.unicodeScalars.allSatisfy({ (0x20...0x7E).contains($0.value) }) ? file.type : ""
                out += Data("; filename=\"\(escape(file.filename))\"\r\nContent-Type: \(type.isEmpty ? "application/octet-stream" : type)\r\n\r\n".utf8)
                out += file.data
            } else {
                let text = (p.text ?? "").replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
                    .replacingOccurrences(of: "\n", with: "\r\n")
                out += Data("\r\n\r\n\(text)".utf8)
            }
            out += Data("\r\n".utf8)
        }
        out += Data("--\(boundary)--\r\n".utf8)
        data = out
    }
}

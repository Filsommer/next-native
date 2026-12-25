// One live route request (SPEC §4.2): `GET <origin><path>?_rsc` with `RSC: 1` (+ `Next-HMR-Refresh: 1` in dev),
// never cached, parsed as the bytes stream in. Suspense fallbacks and loading.tsx show from the first rows, and pending
// rows fill in as they arrive. HTTP redirects (next.config, proxy) are not followed: the router opens their target.
// A response cut short (it ends inside a row: React ends every row; or the connection dropped) is never rendered and is
// asked once more, as Next's client turns a failed RSC fetch into a full load of the URL (fetch-server-response.js's MPA
// fallback); a second failure is the outcome (the router's "Could not load" with a retry) (flight-resilience).

import Foundation
import QuartzCore

final class NNRouteStream: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    enum Outcome {
        case payload(NNRoutePayload, Data)
        /// 3xx: the `Location` (as sent, may carry `_rsc`).
        case redirect(String)
        /// It does not name the deployment the app runs (`NNRouteFetch.other`): not rendered, nor any partial of it.
        /// Its key (nil: the response named none) and whether it came from `x-nextjs-deployment-id` (a pinnable host).
        case otherDeployment(String?, pinnable: Bool)
        /// A 2xx that is no route payload (a route handler's JSON / CSV, a public file, HTML from a fallback rewrite, the
        /// proxy's own `Response`): Next's client loads such a URL as a new document (fetch-server-response.js
        /// doMpaNavigation); the router shows it as one (NNRouter.leave). Not from a static export's host (its SPA
        /// fallback answers a missing `.txt` with HTML: an error, below).
        case document(HTTPURLResponse, Data)
    }

    /// Delegate callbacks and partial snapshots run here, one at a time.
    private static let queue = DispatchQueue(label: "next-native.route-stream", qos: .userInitiated)
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpCookieStorage = .shared // the cookies islands' fetch() gets and sets (JS/Web)
        config.httpAdditionalHeaders = NNRuntime.serverHeaders.merging(["User-Agent": NNWebPlatformIOS.userAgent]) { $1 } // SPEC §15; = navigator.userAgent
        config.timeoutIntervalForRequest = NNWebFetch.noIdleTimeout // a Suspense boundary may resolve minutes later
        let delegateQueue = OperationQueue()
        delegateQueue.underlyingQueue = queue
        delegateQueue.maxConcurrentOperationCount = 1
        return URLSession(configuration: config, delegate: nil, delegateQueue: delegateQueue)
    }()

    /// Requests the payload of `route` (path with optional query) now; `outcome()` waits for it. With `partial`,
    /// snapshots of the rows received so far are delivered on the main actor while the response streams: right away,
    /// then at most every 50 ms, always including the rows before a pause. A 404 is a payload too: it carries the
    /// not-found UI.
    /// `headers`: a navigation's `Next-Router-State-Tree` and `Next-Url` (the URL then carries Next's `_rsc` hash of them,
    /// which the server checks).
    /// `running`: the deployment the app runs; a payload that does not name it is `.otherDeployment` (nil: dev).
    /// `staticExport`: a static export's host (next.config `output: 'export'`): the page's `.txt` file (`isPayload`).
    static func start(_ route: String, origin: URL, hmr: Bool, moduleMap: NNModuleMap?, launch: Bool, running: NNRouteFetch.Running?, headers: [String: String] = [:],
                      staticExport: NNManifest.StaticExport? = nil, partial: (@MainActor (NNRoutePayload) -> Void)?) throws -> NNRouteStream {
        let rsc = headers.isEmpty ? "_rsc" : "_rsc=" + NNPrefetcher.cacheBustingParam(headers)
        // (below next.config basePath: NNBasePath)
        let target = NNBasePath.server(staticExport.map { exportPath(route, trailingSlash: $0.trailingSlash) } ?? route + (route.contains("?") ? "&" : "?") + rsc)
        guard let url = URL(string: target, relativeTo: origin) else {
            throw NNRouteFetch.Failure(message: "invalid route \(route)")
        }
        var request = URLRequest(url: url)
        request.setValue("1", forHTTPHeaderField: "RSC")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if hmr { request.setValue("1", forHTTPHeaderField: "Next-HMR-Refresh") }
        NNDeployments.pin(&request) // SPEC §15: the deployment the app runs answers
        var debugRequest: String?
        #if DEBUG
        // dev inspector: next dev sends this request's React debug rows to the shell's HMR socket (NNDebugChannel)
        if hmr, let ids = debugRequestIds?() {
            request.setValue(ids.session, forHTTPHeaderField: "x-nextjs-html-request-id")
            request.setValue(ids.request, forHTTPHeaderField: "x-nextjs-request-id")
            debugRequest = ids.request
        }
        #endif
        let stream = NNRouteStream(url: url, request: request, moduleMap: moduleMap, running: running, partial: partial, debugRequest: debugRequest)
        #if DEBUG
        if hmr, let wait = devWait { stream.devRoute = route; wait(route, true) }
        #endif
        stream.isExport = staticExport != nil
        stream.launch = launch
        stream.send()
        return stream
    }

    /// A static export's payload file of `route` as Next's client requests it (fetch-server-response.js): `/b` → `/b.txt`,
    /// `/` and `/b/` → `index.txt` inside (`trailingSlash` adds the slash, as Next's links do); the query stays.
    static func exportPath(_ route: String, trailingSlash: Bool) -> String { NNOTAStore.exportPath(route, trailingSlash: trailingSlash) }

    /// A response that is a route payload, as Next 16.4's client takes one (fetch-server-response.js): `text/x-component`
    /// (a 404 too: it carries the not-found UI; a 401 / 403 the unauthorized / forbidden one, which Next's client shows
    /// by loading the page's HTML); from a static export's host (`export`, which serves the `.txt` files as
    /// any file) a 200 `text/plain` too. Anything else — a SPA-fallback host's 200 HTML for a missing `.txt` — is not
    /// parsed: Next makes it an MPA navigation, the runtime an error that shows what came (Android
    /// NNPrefetchProtocol.isPayload).
    static func isPayload(status: Int?, contentType: String?, export: Bool) -> Bool {
        let type = contentType?.lowercased() ?? ""
        return [200, 404, 401, 403].contains(status) && type.hasPrefix("text/x-component") || export && status == 200 && type.hasPrefix("text/plain")
    }

    /// A navigation's answer that is a document, not a route payload: a 2xx Next's client loads as a new document
    /// (fetch-server-response.js: `!isFlightResponse` → doMpaNavigation; `.document`). Error statuses stay errors (the
    /// router's "Could not load" with a retry), and a static export host's SPA fallback too (Android
    /// NNPrefetchProtocol.isDocument).
    static func isDocument(status: Int?, contentType: String?, export: Bool) -> Bool {
        guard let status, !export, (200..<300).contains(status), status != 204, status != 205 else { return false } // (no content: the browser stays)
        return !isPayload(status: status, contentType: contentType, export: export)
    }

    /// The response, once complete (also when it completed before this was called).
    func outcome() async throws -> Outcome {
        try await withCheckedThrowingContinuation { continuation in
            Self.queue.async {
                if let result = self.result { continuation.resume(with: result) } else { self.continuation = continuation }
            }
        }
    }

    private var url: URL
    private var request: URLRequest
    private let moduleMap: NNModuleMap?
    private let debugRequest: String?
    /// The response was cut short once and is asked again (its snapshots are not shown: the rows of the first one are).
    private var retried = false
    private let running: NNRouteFetch.Running?
    /// The response's `x-nextjs-deployment-id`.
    private var deploymentHeader: String?
    private var parser: FlightStreamParser
    private let partial: (@MainActor (NNRoutePayload) -> Void)?
    private var continuation: CheckedContinuation<Outcome, Error>?
    /// Set when the response completed (on `queue`).
    private var result: Result<Outcome, Error>?
    private var data = Data()
    private var isFlight = false
    /// A static export's file: a static host answers it as text/plain (or anything): every 200 is a payload.
    private var isExport = false
    private var launch = false
    private var launchRequest: NNLaunchCache.Request?
    private(set) var publicLaunch: NNLaunchCache.Permit?
    /// The page the server rendered when the app's proxy (middleware) rewrote the request (`x-nextjs-rewritten-path`).
    private(set) var rewrittenPath: String?
    /// The response varies on `Next-Url` (interception routes): its route tree is the current page's.
    private(set) var variesOnNextUrl = false
    private var lastPartial: CFTimeInterval = 0
    private var partialScheduled = false

    private init(url: URL, request: URLRequest, moduleMap: NNModuleMap?, running: NNRouteFetch.Running?, partial: (@MainActor (NNRoutePayload) -> Void)?,
                 debugRequest: String?) {
        self.url = url
        self.request = request
        self.moduleMap = moduleMap
        self.debugRequest = debugRequest
        self.running = running
        parser = FlightStreamParser(moduleMap: moduleMap, debugRequest: debugRequest)
        self.partial = partial
    }

    private func send() {
        // through a page script's window.fetch first, as Next's router fetches it in Chrome (NNPageFetch)
        NNPageFetch.decorate(request) { [self] request, page in
            let go = {
                self.request = request
                self.page = page
                if self.launch {
                    // A page's fetch wrapper can add arbitrary credentials, including nonstandard headers.
                    let started = NNLastLaunch.cache?.begin()
                    if page == nil, NNLaunchCache.anonymous(request), NNLastLaunch.anonymous {
                        self.launchRequest = started
                    } else {
                        self.launchRequest = nil
                        NNLastLaunch.invalidate()
                    }
                }
                let task = Self.session.dataTask(with: request)
                task.delegate = self // retained by the task until it completes
                task.resume()
            }
            if page != nil { Self.queue.async(execute: go) } else { go() } // (decorated: from main, to the callbacks' queue)
        }
    }
    /// The page's fetch waiting for this request's answer (NNPageFetch), until its head (on `queue`).
    private var page: Int?
    private func pageAnswered(_ response: URLResponse?) {
        NNPageFetch.answered(page, response)
        page = nil
    }

    #if DEBUG
    /// Dev inspector: the shell's session and a new request id for the next request (set by the dev client).
    nonisolated(unsafe) static var debugRequestIds: (() -> (session: String, request: String))?
    /// Dev: a request to next dev waits for its answer's headers (`true`: sent; `false`: they came, or it failed): the
    /// dev client says `Compiling <route>…` meanwhile while next dev builds, and the CLI's prewarmer holds off (any thread).
    nonisolated(unsafe) static var devWait: ((_ route: String, _ waiting: Bool) -> Void)?
    private var devRoute: String?
    private func answered() {
        guard let route = devRoute else { return }
        devRoute = nil
        Self.devWait?(route, false)
    }
    #else
    private func answered() {}
    #endif

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        nil
    }

    // (the completion-handler form: on `queue` with the other callbacks, which read what it sets; an async one runs on
    // the concurrency pool: stability-native ios §4)
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let http = response as? HTTPURLResponse
        NNScriptCookies.received(http) // http://localhost's Secure cookies, as Chrome keeps them
        if launch {
            publicLaunch = nil
            if let http, let launchRequest, dataTask.currentRequest.map(NNLaunchCache.anonymous) == true {
                publicLaunch = NNLaunchCache.permit(http, started: launchRequest)
            }
            if publicLaunch == nil { NNLastLaunch.invalidate() }
        }
        isFlight = Self.isPayload(status: http?.statusCode, contentType: http?.value(forHTTPHeaderField: "Content-Type"), export: isExport)
        deploymentHeader = http?.value(forHTTPHeaderField: "x-nextjs-deployment-id")
        rewrittenPath = http?.value(forHTTPHeaderField: "x-nextjs-rewritten-path").map { NNBasePath.routeIfBelow($0, base: NNBasePath.app.path) } // (a route: NNBasePath)
        variesOnNextUrl = http?.value(forHTTPHeaderField: "Vary")?.lowercased().contains("next-url") == true
        answered()
        pageAnswered(response)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive chunk: Data) {
        data.append(chunk)
        guard isFlight, partial != nil, !retried else { return }
        parser.feed(chunk)
        guard !partialScheduled else { return }
        partialScheduled = true
        Self.queue.asyncAfter(deadline: .now() + max(0, lastPartial + 0.05 - CACurrentMediaTime())) { self.deliverPartial() }
    }

    /// The rows fed so far (chunks queued before this ran included), unless the response is complete.
    private func deliverPartial() {
        partialScheduled = false
        guard result == nil, let partial else { return }
        lastPartial = CACurrentMediaTime()
        let snapshot = parser.snapshot() // a tree comes with row 0, and so with its build id
        if !snapshot.tree.isEmpty, NNRouteFetch.other(deploymentHeader, snapshot, running: running) == nil {
            Task { @MainActor in partial(snapshot) }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        answered()
        pageAnswered(nil)
        guard result == nil else { return }
        let http = task.response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        var built: Result<NNRoutePayload, FlightPayloadError>?
        if isFlight, error == nil {
            if partial == nil || retried { parser.feed(data) }
            parser.finish()
            do { built = .success(try parser.finalPayload(keeping: FlightDataBytes(data), response: true)) } catch { built = .failure(error) }
        }
        let truncated = if case .failure(.truncated)? = built { true } else { false }
        if !retried, error.map(Self.isDropped) ?? truncated {
            NSLog("next-native: %@: the response was cut short (%@): asked once more", url.path,
                  error?.localizedDescription ?? "it ends inside a row or before rows it references")
            retried = true
            return again(request)
        }
        // another deployment's payload a shared cache may have kept (a CDN not purged after a deploy): asked once more
        // past it, whose answer is the outcome (NNOTAStore.staleCopyRetry; its snapshots were never shown)
        if case .success(let payload)? = built, NNRouteFetch.other(deploymentHeader, payload, running: running) != nil,
           let retry = NNOTAStore.staleCopyRetry(url.absoluteString, cacheControl: http?.value(forHTTPHeaderField: "Cache-Control")).flatMap(URL.init(string:)) {
            NSLog("next-native: %@: answered by another deployment (Cache-Control: %@): asked once more past a cache", url.path,
                  http?.value(forHTTPHeaderField: "Cache-Control") ?? "none")
            var busted = request
            busted.url = retry
            url = retry
            return again(busted)
        }
        let result = Result<Outcome, Error> {
            if let error { throw error }
            if (300..<400).contains(status), let location = http?.value(forHTTPHeaderField: "Location") { return .redirect(location) }
            guard isFlight, let built else {
                if let http, Self.isDocument(status: status, contentType: http.value(forHTTPHeaderField: "Content-Type"), export: isExport) { return .document(http, data) }
                let type = http?.value(forHTTPHeaderField: "Content-Type").map { " (\($0))" } ?? ""
                throw NNRouteFetch.Failure(message: "GET \(url.absoluteString) → \(status)\(type)\n\(String(decoding: data.prefix(400), as: UTF8.self))")
            }
            let payload = try built.get()
            if let other = NNRouteFetch.other(deploymentHeader, payload, running: running) { return .otherDeployment(other, pinnable: deploymentHeader != nil || payload.deploymentId != nil) }
            return .payload(payload, data)
        }
        self.result = result
        continuation?.resume(with: result)
        continuation = nil
    }

    private func again(_ next: URLRequest) {
        request = next
        data = Data()
        isFlight = false
        parser = FlightStreamParser(moduleMap: moduleMap, debugRequest: debugRequest)
        send()
    }

    /// A transport failure a second request may not have: the connection lost or reset, the body stalled past the
    /// timeout, the host unreachable for a moment. Not a cancel, nor what a retry cannot change (a bad URL, TLS).
    private static func isDropped(_ error: Error) -> Bool {
        guard let error = error as? URLError else { return false }
        return [.networkConnectionLost, .timedOut, .cannotConnectToHost, .notConnectedToInternet, .cannotParseResponse,
                .badServerResponse, .dnsLookupFailed, .cannotFindHost].contains(error.code)
    }
}

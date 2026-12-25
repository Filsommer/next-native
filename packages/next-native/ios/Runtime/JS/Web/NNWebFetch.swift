// fetch() on URLSession (src/runtime/web/fetch.js has the JS half). One session per JS context, sharing
// HTTPCookieStorage.shared and URLCache.shared with the rest of the app; delegate callbacks arrive on a serial queue
// that hands each one to the main queue, where JS runs and all state lives. Bodies are buffered here until JS asks for
// them (fetchRead), so a slow reader never piles up JS objects and an unread body costs no bridge calls. A body read
// chunk by chunk (a stream's reader) stops at `highWater` unread bytes until JS reads: counted on the delegate queue
// as they come, which suspends the task there (TCP holds the rest back; a busy main thread would let URLSession queue
// the whole body for it); one read whole (text(), json(), …) never stops: its bytes are all needed (as Chrome;
// Android: NNFetch).

import Foundation
import JavaScriptCore

final class NNWebFetch: NSObject, URLSessionDataDelegate {
    /// URLSession's `timeoutIntervalForRequest` is an idle timeout: no byte for that long (before the response or
    /// between body bytes) fails the request. Chrome has none (a model that thinks for minutes between tokens, a
    /// Suspense boundary or a Server Action that answers late): every request a page waits on gets this one (fetch(),
    /// route payloads, Server Actions; 7 days, the resource timeout's default); connecting stays bounded by TCP (75 s).
    /// A dropped connection still ends the request (an error, or a cut body: Flight's `.truncated`). Images and CSS
    /// backgrounds load through URLSession.shared with this as their request's own `timeoutInterval` (it wins over the
    /// session's 60 s; Chrome has no timeout for them either). Android:
    /// model/NNIdleTimeout.kt (fetch-idle-timeout, android-nav-leftovers).
    static let noIdleTimeout: TimeInterval = 7 * 24 * 3600

    /// CFNetwork holds back a `text/plain` or untyped body (up to 512 bytes) to sniff its type, so a streamed reply of
    /// that type (the AI SDK's text stream) arrives at its end. Browsers do not sniff fetch() / XHR bodies; WebKit turns
    /// CFNetwork's sniffing off per request with this property (its ContentSniffingPolicy), as here (
    /// ; phase4-webapis §7 had it as a server-side fix: `nosniff`). Set through the public
    /// URLProtocol.setProperty (the request's protocol properties, where CFNetwork reads it), not NSURLRequest's private
    /// `_setProperty:forKey:` (review-2: App Store). An SDK that stops reading the key sniffs again: the request still goes.
    static func withoutSniffing(_ request: URLRequest) -> URLRequest {
        guard let m = (request as NSURLRequest).mutableCopy() as? NSMutableURLRequest else { return request }
        URLProtocol.setProperty(false, forKey: "_kCFURLConnectionPropertyShouldSniff", in: m)
        return m as URLRequest
    }

    /// A file: URL loads only inside the Caches folders where native code puts the files it hands to JS (`jsFolders`),
    /// symlinks and `..` resolved first (realpath); anything else rejects as Chrome rejects every file: fetch
    /// (security-fetch-and-links F7; Android: model/NNOrigin.cacheFile).
    static func inCaches(_ url: URL) -> Bool {
        let real = { (path: String) -> String? in realpath(path, nil).map { defer { free($0) }; return String(cString: $0) } }
        guard let root = real(FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].path), let path = real(url.path) else { return false }
        return jsFolders.contains { path.hasPrefix("\(root)/\($0)/") }
    }

    private static let publicRootsLock = NSLock()
    private static var publicRoots: Set<String> = []

    /// Registers the `public/` folder of a bundle at `root` (NNBundle) as a place DOM and media loaders read file: URLs
    /// from. The root's real path: a dev bundle's `public/` (Dev/NNDevCache) is made after the bundle, by its first
    /// route's images, so it cannot be resolved here.
    static func registerPublicRoot(bundle root: URL) { registerFileRoot(root, below: "public/") }

    /// Registers a folder (`below` a folder that exists now) whose files DOM and media loaders read: a bundle's public/,
    /// and in the test suites the temporary folder their fixtures' pictures and media are written to.
    static func registerFileRoot(_ dir: URL, below: String = "") {
        guard let real = realpath(dir.path, nil).map({ defer { free($0) }; return String(cString: $0) }) else { return }
        publicRootsLock.lock()
        publicRoots.insert((real.hasSuffix("/") ? real : real + "/") + below)
        publicRootsLock.unlock()
    }

    /// Whether DOM and media loaders (`<img>`, CSS backgrounds, `<video>` / `<audio>`, `<track>`, Lottie) read a `file:`
    /// URL: a bundle's `public/` file (NNBundle.resolveAsset) or a file native code handed to JS (`inCaches`), symlinks
    /// and `..` resolved first. Not the rest of the container (Documents, Library, Caches/Cache.db): a `src` an app
    /// takes from data (a user's avatar URL) reads no app file, as Chrome loads no file: subresource of an https page.
    static func allowedAssetFile(_ url: URL) -> Bool {
        guard url.isFileURL else { return true }
        guard let path = realpath(url.path, nil).map({ defer { free($0) }; return String(cString: $0) }) else { return false }
        publicRootsLock.lock()
        let roots = publicRoots
        publicRootsLock.unlock()
        return roots.contains { path.hasPrefix($0) } || inCaches(url)
    }

    /// The Caches folders whose files JS gets as file: URLs: a picked file's copy and modules' files (nn-files: the image
    /// module's nn-files/nn-image; a package's own files go under nn-files/<name>), a recording (nn-rec), the camera's
    /// photo (nn-camera). Not the rest of Caches: URLCache's Cache.db (other origins' responses, their Set-Cookie
    /// headers), WebKit's data, the launch snapshot (sec-runtime-native's file: review). Android: NNOrigin.JS_FILES.
    static let jsFolders = ["nn-files", "nn-rec", "nn-camera"]

    /// Unread bytes a body read chunk by chunk buffers at most (plus the chunk that crossed it).
    static let highWater = 1 << 20
    #if NN_EXPERIMENTAL_JS_WORKER
    // Only the opt-in worker test can extend an outstanding read.
    // The limit bounds extra bytes outside the normal high-water mark.
    private static let mergeReads = ProcessInfo.processInfo.arguments.contains("-NNMergeFetch") &&
        ProcessInfo.processInfo.arguments.contains("-NNJSWorker")
    #endif

    private final class Request {
        let id: Int
        let task: URLSessionDataTask
        let redirect: String
        /// Fetch's credentials mode and the page's origin (nil from an older fetch.js: `cookies` holds for every hop).
        var credentials: String?, pageOrigin: URL?
        /// A URL of the chain was not on the page's origin: "same-origin" sends and keeps no cookie from then on.
        var tainted = false
        /// The request's Authorization, until a hop to another origin drops it (URLSession drops it at every redirect).
        var authorization: String?
        var redirected = false
        var started = false
        var buffer = Data()
        #if NN_EXPERIMENTAL_JS_WORKER
        var pending: NNReadChunk?
        #endif
        var done = false
        var error: String?
        /// JS is waiting for bytes: `true` wants the whole body at the end, `false` the next chunk.
        var read: Bool?
        /// JS wants the body's upload progress (XMLHttpRequest.upload): when it last got one.
        var progress: TimeInterval?
        init(id: Int, task: URLSessionDataTask, redirect: String) { self.id = id; self.task = task; self.redirect = redirect }
    }

    private weak var host: NNWebHost?
    private var requests: [Int: Request] = [:]
    private var byTask: [Int: Request] = [:]
    /// Bundled `public/` document bodies served directly for offline GET/HEAD fetches (when `origin == nil`).
    private var localBodies: [Int: Data] = [:]
    private var session: URLSession?
    /// By task: bytes URLSession delivered that JS has not read, whether JS reads the body whole, whether the task is
    /// suspended for them (`flowLock`: the delegate queue counts, main gives back).
    private var flow: [Int: (unread: Int, whole: Bool, held: Bool)] = [:]
    private let flowLock = NSLock()

    init(host: NNWebHost) { self.host = host }

    var isBusy: Bool { !byTask.isEmpty || !localBodies.isEmpty }

    /// The session retains its delegate (self) until invalidated: the host calls this when its context goes away.
    func invalidate() {
        localBodies.removeAll()
        session?.invalidateAndCancel()
        session = nil
    }

    func start(id: Int, method: String, url: String, headers: [String], body: Data?, options: [String: Any]) {
        guard let target = URL(string: url) else { return fail(id, "Load failed", cause: "invalid URL \(url)") }
        if target.isFileURL, !Self.inCaches(target) {
            return fail(id, "Failed to fetch", cause: "Fetch API cannot load \(url): outside the app's cache directory") // (Chrome 157's message)
        }
        // Offline bundle (no serverUrl): serve GET/HEAD to `http://localhost/<path>` from bundled `public/` files.
        if host?.platform.origin == nil, method == "GET" || method == "HEAD",
           target.scheme?.lowercased() == "http", target.host?.lowercased() == "localhost", target.port == nil,
           target.user == nil, target.password == nil,
           let doc = host?.platform.publicDocument(target.path) {
            localBodies[id] = method == "HEAD" ? Data() : doc.data
            let headers = ["Content-Type", doc.contentType, "Content-Length", "\(doc.data.count)"]
            DispatchQueue.main.async { [weak self] in
                guard let self, self.localBodies[id] != nil else { return }
                self.host?.call("__nnWebFetchHead", [id, 200, url, false, headers])
            }
            return
        }
        var request = URLRequest(url: target, cachePolicy: Self.cachePolicy(options["cache"] as? String))
        request.httpMethod = method
        for i in stride(from: 0, to: headers.count - 1, by: 2) { request.addValue(headers[i + 1], forHTTPHeaderField: headers[i]) }
        if request.value(forHTTPHeaderField: "Accept") == nil { request.setValue("*/*", forHTTPHeaderField: "Accept") }
        if request.value(forHTTPHeaderField: "User-Agent") == nil, let ua = host?.userAgent {
            request.setValue(ua, forHTTPHeaderField: "User-Agent")
        }
        host?.platform.identify(&request) // the app's server: X-Next-Native (route handlers, docs/guides/web-and-app.md)
        request.httpBody = body
        request.httpShouldHandleCookies = options["cookies"] as? Bool ?? true
        let task = urlSession().dataTask(with: Self.withoutSniffing(request))
        let r = Request(id: id, task: task, redirect: options["redirect"] as? String ?? "follow")
        r.credentials = options["credentials"] as? String
        r.pageOrigin = (options["origin"] as? String).flatMap(URL.init(string:))
        r.tainted = r.pageOrigin.map { !Self.sameOrigin(target, $0) } ?? true
        r.authorization = request.value(forHTTPHeaderField: "Authorization")
        if options["progress"] as? Bool == true { r.progress = 0 }
        requests[id] = r
        byTask[task.taskIdentifier] = r
        task.resume()
    }

    func read(id: Int, all: Bool) {
        if let bytes = localBodies.removeValue(forKey: id) {
            return deliver(id, bytes, done: true, error: nil)
        }
        guard let r = requests[id] else { return deliver(id, nil, done: true, error: "The request was aborted") }
        r.read = all
        if all, !r.done { pace(r, read: 0, whole: true) }
        flush(r)
    }

    func abort(id: Int) {
        if localBodies.removeValue(forKey: id) != nil { return }
        guard let r = requests.removeValue(forKey: id) else { return }
        byTask[r.task.taskIdentifier] = nil
        flowLock.withLock { flow[r.task.taskIdentifier] = nil }
        r.task.cancel()
    }

    private func urlSession() -> URLSession {
        if let session { return session }
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = .shared // the RSC route fetches use it too (NNRouteFetch)
        config.httpCookieAcceptPolicy = .always
        config.timeoutIntervalForRequest = Self.noIdleTimeout
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        let session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
        self.session = session
        return session
    }

    private static func cachePolicy(_ cache: String?) -> URLRequest.CachePolicy {
        switch cache {
        case "no-store", "reload", "no-cache": return .reloadIgnoringLocalCacheData
        case "force-cache": return .returnCacheDataElseLoad
        case "only-if-cached": return .returnCacheDataDontLoad
        default: return .useProtocolCachePolicy
        }
    }

    // MARK: - URLSessionDataDelegate (each on main, in order, but the body's byte count)

    /// The response is taken at once, here: URLSession holds an HTTP/1.1 connection until it has an answer, so an answer
    /// from main (busy running JS) kept the connection, and the requests queued behind it never went out. After Edge's
    /// sign-in, 34 requests made at once reached the server 13-15 s later (edge-signed-in-load). A browser's network
    /// stack reads responses whatever its page's main thread does. JS still hears of it on main, in order (the body's
    /// bytes come after it there; an aborted request's task was cancelled already).
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        completionHandler(.allow)
        DispatchQueue.main.async { [self] in received(response, dataTask) }
    }

    private func received(_ response: URLResponse, _ dataTask: URLSessionDataTask) {
        guard let r = byTask[dataTask.taskIdentifier] else { return dataTask.cancel() }
        r.started = true
        var headers: [String] = []
        let status: Int
        if let http = response as? HTTPURLResponse {
            // http://localhost's Secure cookies, as Chrome keeps them; none for credentials: "omit" (JS-19)
            if dataTask.currentRequest?.httpShouldHandleCookies != false { NNScriptCookies.received(http) }
            status = http.statusCode
            headers = Self.headerList(http)
        } else { // file: URLs (inside Caches: inCaches)
            status = 200
            if let type = response.mimeType { headers += ["Content-Type", type + (response.textEncodingName.map { ";charset=\($0)" } ?? "")] }
            if response.expectedContentLength >= 0 { headers += ["Content-Length", "\(response.expectedContentLength)"] }
        }
        let url = response.url?.absoluteString ?? dataTask.originalRequest?.url?.absoluteString ?? ""
        host?.call("__nnWebFetchHead", [r.id, status, url, r.redirected, headers])
    }

    /// The response's headers for JS as name, value pairs: never Set-Cookie (a browser's fetch exposes none; the cookie
    /// store took them): any script could read an HttpOnly cookie from `__nnWebFetchHead` before fetch.js dropped it.
    static func headerList(_ http: HTTPURLResponse) -> [String] {
        var headers: [String] = []
        for case let (name as String, value) in http.allHeaderFields {
            let lower = name.lowercased()
            if lower != "set-cookie" && lower != "set-cookie2" { headers += [name, "\(value)"] }
        }
        return headers
    }

    /// The body's upload progress, at most every 50 ms and at its end (`__nnWebFetchSent`, xhr.js' upload events).
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
                    totalBytesExpectedToSend: Int64) {
        DispatchQueue.main.async { [self] in sent(task, totalBytesSent, totalBytesExpectedToSend) }
    }

    private func sent(_ task: URLSessionTask, _ totalBytesSent: Int64, _ totalBytesExpectedToSend: Int64) {
        guard let r = byTask[task.taskIdentifier], let last = r.progress else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - last >= 0.05 || totalBytesSent >= totalBytesExpectedToSend else { return }
        r.progress = now
        host?.call("__nnWebFetchSent", [r.id, totalBytesSent, totalBytesExpectedToSend])
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let id = dataTask.taskIdentifier
        flowLock.withLock {
            var f = flow[id] ?? (0, false, false)
            f.unread += data.count
            if !f.whole, !f.held, f.unread >= Self.highWater { f.held = true; dataTask.suspend() }
            flow[id] = f
        }
        DispatchQueue.main.async { [self] in
            guard let r = byTask[id] else { return }
            #if NN_EXPERIMENTAL_JS_WORKER
            // The worker has one outstanding read. When it takes the
            // chunk, or the next piece cannot fit, resume normal buffering.
            if let pending = r.pending {
                if pending.append(data) {
                    pace(r, read: data.count)
                    return
                }
                r.pending = nil
            }
            #endif
            r.buffer.append(data)
            flush(r)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        DispatchQueue.main.async { [self] in redirect(task, request, completionHandler) }
    }

    private func redirect(_ task: URLSessionTask, _ request: URLRequest, _ completionHandler: @escaping (URLRequest?) -> Void) {
        guard let r = byTask[task.taskIdentifier] else { return completionHandler(nil) }
        switch r.redirect {
        case "manual": completionHandler(nil) // the redirect itself becomes the response
        case "error":
            completionHandler(nil)
            abort(id: r.id)
            fail(r.id, "Load failed", cause: "redirect mode is \"error\"")
        default:
            r.redirected = true
            completionHandler(Self.nextHop(request, from: task.currentRequest?.url, r))
        }
    }

    /// A redirect's request as Fetch makes it: Authorization kept on a hop to the same origin (URLSession drops it at
    /// every redirect), dropped for good on a hop to another; with credentials "same-origin", no cookies sent or kept once
    /// a URL of the chain left the page's origin (URLSession kept the first request's choice for the whole chain: the
    /// page's cookies went to the other site).
    private static func nextHop(_ request: URLRequest, from: URL?, _ r: Request) -> URLRequest {
        var next = request
        guard let to = next.url else { return next }
        if let from, !sameOrigin(from, to) { r.authorization = nil }
        next.setValue(r.authorization, forHTTPHeaderField: "Authorization")
        if let origin = r.pageOrigin, !sameOrigin(to, origin) { r.tainted = true }
        if r.credentials == "same-origin", r.tainted { next.httpShouldHandleCookies = false }
        return next
    }

    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        let port = { (u: URL) in u.port ?? (u.scheme?.lowercased() == "https" ? 443 : 80) }
        return a.scheme?.lowercased() == b.scheme?.lowercased() && a.host?.lowercased() == b.host?.lowercased() && port(a) == port(b)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        DispatchQueue.main.async { [self] in completed(task, error) }
    }

    private func completed(_ task: URLSessionTask, _ error: Error?) {
        defer { flowLock.withLock { flow[task.taskIdentifier] = nil } }
        guard let r = byTask.removeValue(forKey: task.taskIdentifier) else { return }
        if let error, !r.started {
            requests[r.id] = nil
            return fail(r.id, "Load failed", cause: error.localizedDescription)
        }
        r.done = true
        r.error = error?.localizedDescription
        flush(r)
    }

    // MARK: - Delivery

    private func flush(_ r: Request) {
        guard let all = r.read, r.done || (!all && !r.buffer.isEmpty) else { return }
        r.read = nil
        let chunk = r.buffer
        r.buffer = Data()
        pace(r, read: chunk.count)
        if r.done { requests[r.id] = nil }
        #if NN_EXPERIMENTAL_JS_WORKER
        if Self.mergeReads, !all, !r.done, chunk.count < NNReadChunk.limit {
            let pending = NNReadChunk(chunk)
            r.pending = pending
            host?.deliverRead(r.id, pending)
            return
        }
        #endif
        deliver(r.id, chunk, done: r.done, error: r.error)
    }

    /// JS took `read` bytes (`whole`: it asks for the whole body): a task suspended at `highWater` resumes once fewer
    /// are unread, or for good when the body is read whole.
    private func pace(_ r: Request, read: Int, whole: Bool = false) {
        flowLock.withLock {
            guard var f = flow[r.task.taskIdentifier] ?? (whole ? (0, false, false) : nil) else { return }
            f.unread -= read
            f.whole = f.whole || whole
            if f.held, f.whole || f.unread < Self.highWater { f.held = false; r.task.resume() }
            flow[r.task.taskIdentifier] = f
        }
    }

    private func deliver(_ id: Int, _ chunk: Data?, done: Bool, error: String?) {
        guard let host else { return }
        if let chunk {
            host.call("__nnWebFetchData", bytes: chunk) { [id, $0, done, error ?? NSNull()] }
        } else {
            host.call("__nnWebFetchData", [id, NSNull(), done, error ?? NSNull()])
        }
    }

    private func fail(_ id: Int, _ message: String, cause: String) {
        host?.call("__nnWebFetchFail", [id, message, cause])
    }
}

#if NN_EXPERIMENTAL_JS_WORKER
// Collect contiguous bytes for one outstanding reader while its callback waits.
// One consumer. Once a piece cannot fit, later bytes must go to the next read.
final class NNReadChunk: @unchecked Sendable {
    static let limit = 64 * 1024
    private let lock = NSLock()
    private var data: Data
    private var open = true

    init(_ initial: Data) { data = initial }

    func append(_ bytes: Data) -> Bool {
        lock.withLock {
            guard open, bytes.count <= Self.limit - data.count else {
                open = false
                return false
            }
            data.append(bytes)
            return true
        }
    }

    func take() -> Data {
        lock.withLock {
            open = false
            defer { data = Data() }
            return data
        }
    }
}
#endif

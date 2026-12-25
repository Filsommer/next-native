// The runtime's own requests to the app's server (route payloads, prefetches, Server Actions) through a page script's
// window.fetch, as Next's router sends them through the window's fetch in Chrome: a bot-protection SDK's session header
// (DataDome's `x-datadome-clientid`), a tracing SDK's `traceparent` reach them too. src/runtime/web/fetch.js has the
// JS half ("the runtime's own requests through the page's fetch"); Android: web/NNPageFetch.kt. Only once a script in
// the islands' JS context replaced fetch (`wrapped`); else a request goes at once, as before (edge-datadome-native-fetch).
import Foundation

enum NNPageFetch {
    /// The JS context whose window.fetch a script replaced (`__nnWeb.pageFetch`; main thread). Any thread reads `wrapped`.
    nonisolated(unsafe) static weak var host: NNWebHost?
    static var wrapped: Bool { host != nil }
    /// How long a request waits for the page's fetch to reach the runtime's (a wrapper that awaits something first)
    /// before it goes as it was.
    static let patience: TimeInterval = 2
    nonisolated(unsafe) private static var waiting: [Int: (request: URLRequest, done: (URLRequest, Int?) -> Void)] = [:]
    nonisolated(unsafe) private static var nextId = 1

    /// `done(request, id)` (main thread): the request with the headers the page's fetch ended with, `id` naming it for
    /// `answered`; as it was (id nil) when no script replaced fetch or the page's fetch did not reach the runtime's.
    static func decorate(_ request: URLRequest, _ done: @escaping (URLRequest, Int?) -> Void) {
        guard wrapped, let url = request.url?.absoluteString else { return done(request, nil) }
        guard Thread.isMainThread else { return DispatchQueue.main.async { decorate(request, done) } }
        guard let host else { return done(request, nil) }
        let id = nextId
        nextId += 1
        waiting[id] = (request, done)
        var headers: [String] = []
        for (name, value) in request.allHTTPHeaderFields ?? [:] { headers += [name, value] }
        host.call("__nnPageRequest", [id, request.httpMethod ?? "GET", url, headers])
        DispatchQueue.main.asyncAfter(deadline: .now() + patience) { finish(id, nil) }
    }

    /// `decorate` for async callers.
    static func decorated(_ request: URLRequest) async -> (URLRequest, Int?) {
        guard wrapped else { return (request, nil) }
        return await withCheckedContinuation { continuation in decorate(request) { continuation.resume(returning: ($0, $1)) } }
    }

    /// Main thread (JS: `__nnWeb.pageRequest`): the page's fetch reached the runtime's with these headers [name, value,
    /// …]; nil: it settled without (send the request as it was).
    static func captured(_ id: Int, _ headers: [String]?) {
        if !finish(id, headers), headers != nil { answered(id, nil) } // (too late: the page's fetch fails)
    }

    @discardableResult
    private static func finish(_ id: Int, _ headers: [String]?) -> Bool {
        guard let (request, done) = waiting.removeValue(forKey: id) else { return false }
        var decorated = request
        if let headers {
            for i in stride(from: 0, to: headers.count - 1, by: 2) { decorated.setValue(headers[i + 1], forHTTPHeaderField: headers[i]) }
        }
        done(decorated, headers == nil ? nil : id)
        return true
    }

    /// The answer's head for the page's fetch (any thread; nil: the request failed or was cancelled). Once per id.
    static func answered(_ id: Int?, _ response: URLResponse?) {
        guard let id else { return }
        guard Thread.isMainThread else { return DispatchQueue.main.async { answered(id, response) } }
        guard let host else { return }
        if let http = response as? HTTPURLResponse {
            host.call("__nnPageResponse", [id, http.statusCode, http.url?.absoluteString ?? "", NNWebFetch.headerList(http)])
        } else {
            host.call("__nnPageResponse", [id, 0, "", [String]()])
        }
    }
}

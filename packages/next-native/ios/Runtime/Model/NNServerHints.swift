// What the error page says when the app's server gives no page it can render, with the fix (device-run-friction).
// Foundation only (ios/Tests/OTA runs it). Kotlin twin: model/NNServerHints.kt (the same texts).
//   unadoptable(key, origin:, app:, refused:)   a server running another deployment the app could not adopt (NNRouter)
//   network(error, server:)           a request that failed on the network, for a server on the local network
//   connectivity(error)               any other connection failure (offline, no route, DNS, refused, timed out): offline
import Foundation

enum NNServerHints {
    /// The build id of `next dev`'s payloads (NNRouter.devBuildId).
    static let devBuildId = "development"

    /// Why a release build shows no payload from the server at `origin` running deployment `key` (nil: none named) it
    /// could not adopt, `app` the deployment the app runs. A server that runs another build of the same app (a
    /// `next start` started before the latest `next build`) is the case met first, so it comes first.
    /// `refused`: why the app refused that deployment for integrity (NNOTASigning: not signed with its key, older than
    /// the one it runs, a file changed on the way).
    static func unadoptable(_ key: String?, origin: String, app: String?, refused: String? = nil) -> String {
        if let key, let refused { return "The server at \(origin) runs deployment \(key), which this app refused: \(refused)." }
        if key == devBuildId {
            return "The server at \(origin) runs next dev: a release build renders only a production deployment (next build && next start, built with withNextNative). Run a dev build against next dev."
        }
        guard let key else { return "The server at \(origin) names no deployment (built without withNextNative?)." }
        guard let app, app != key else {
            return "The server at \(origin) runs deployment \(key), which this app could not adopt (published without withNextNative, or for another native runtime)."
        }
        return "The server at \(origin) runs deployment \(key) and this app \(app): it could not adopt the server's. "
            + "Most often the server runs an older or newer build of this app (next start keeps serving the build it started with): restart next start after next build, or rebuild the app against the server's build. "
            + "Else \(key) was published without withNextNative, or for another native runtime."
    }

    /// What an error page says for a request that could not reach its server (Android: the same text).
    static let offline = "Could not connect to the server. The page loads again once the device is back online."

    /// What a cold launch's error page says when the server has not answered the launch route in time (NNSplash's
    /// deadline; Android: the same text). The request goes on: its answer replaces the page, as a retry's does.
    static let slow = "The server is taking too long to answer. The page loads as soon as it does."

    /// `offline` for a request that failed to connect (offline, no route, DNS, refused, timed out, dropped) when
    /// `network` has no fix to name; nil for anything else (an HTTP status, a payload).
    static func connectivity(_ error: Error) -> String? {
        let e = error as NSError
        guard e.domain == NSURLErrorDomain else { return nil }
        let codes = [NSURLErrorNotConnectedToInternet, NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed,
                     NSURLErrorTimedOut, NSURLErrorNetworkConnectionLost, NSURLErrorInternationalRoamingOff, NSURLErrorDataNotAllowed,
                     NSURLErrorCallIsActive]
        return codes.contains(e.code) ? offline : nil
    }

    /// A failed request's fix when the server is on the local network (a private-range address, .local, a bare name),
    /// else nil. iOS answers a request its Local Network permission blocks (denied, or a stale decision of an earlier
    /// install) with NSURLErrorNotConnectedToInternet, "The Internet connection appears to be offline.", Wi-Fi on.
    static func network(_ error: Error, server: URL) -> String? {
        let e = error as NSError
        guard e.domain == NSURLErrorDomain, let host = server.host else { return nil }
        let origin = Self.origin(server)
        switch e.code {
        case NSURLErrorNotConnectedToInternet where isLocalNetwork(host):
            return "This app may not use the local network, so it cannot reach \(origin) (iOS reports that as \"\(e.localizedDescription)\"). "
                + "Allow it in Settings › Privacy & Security › Local Network, then reopen the app. (Wi-Fi off: turn it on, the server is on your network.)"
        case NSURLErrorCannotConnectToHost where isLocalNetwork(host) || isLoopback(host):
            return "Nothing answers at \(origin): is the server running there (next start -H 0.0.0.0\(server.port.map { " -p \($0)" } ?? "") after next build)? Then try again."
        case NSURLErrorTimedOut, NSURLErrorCannotFindHost, NSURLErrorNetworkConnectionLost, NSURLErrorNotConnectedToInternet:
            guard isLocalNetwork(host) else { return nil }
            return "This device cannot reach \(origin): is it on the same Wi-Fi as the server, is the server running (next start -H 0.0.0.0), "
                + "and is Local Network on for this app (Settings › Privacy & Security › Local Network)? Then try again."
        default:
            return nil
        }
    }

    static func origin(_ url: URL) -> String {
        var c = URLComponents()
        c.scheme = url.scheme; c.host = url.host; c.port = url.port
        return c.string ?? url.absoluteString
    }

    /// A host the Local Network permission covers: RFC 1918 / link-local / CGNAT IPv4, unique-local and link-local
    /// IPv6, mDNS `.local`, a bare name (no dot). Not loopback (the simulator's 127.0.0.1 needs no permission).
    static func isLocalNetwork(_ host: String) -> Bool {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if h.hasSuffix(".local") { return true }
        let parts = h.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
        if parts.count == 4, parts.allSatisfy({ $0 != nil && $0! >= 0 && $0! <= 255 }) {
            let a = parts[0]!, b = parts[1]!
            return a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168) || (a == 169 && b == 254) || (a == 100 && (64...127).contains(b))
        }
        if h.contains(":") { return h.hasPrefix("fc") || h.hasPrefix("fd") || h.hasPrefix("fe80:") }
        return !h.contains(".") && h != "localhost"
    }

    static func isLoopback(_ host: String) -> Bool {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        return h == "localhost" || h == "::1" || h.hasPrefix("127.")
    }
}

// Deep links: `nn-<bundle id>://blog/hello?x=1#a` (or `nn-<bundle id>:///blog/hello?x=1`) opens the route `/blog/hello?x=1`,
// scrolled to `#a`; on a cold launch it is the first screen. Universal links (https, NNUniversalLinks) open the same way.

import Foundation

enum NNDeepLink {
    /// The app's URL scheme (Info.plist), `nn-<bundle id>` (bundle ids are valid scheme characters, and schemes compare
    /// in lowercase): each next-native app gets its own, so iOS never has to pick between installed apps.
    static let scheme = "nn-" + (Bundle.main.bundleIdentifier ?? "").lowercased()

    /// The route a link of the app's scheme opens (its fragment kept), or a universal link of the app's domains
    /// (NNUniversalLinks); nil for other URLs.
    static func route(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == scheme else {
            if case .route(let route)? = NNUniversalLinks.match(url) { return route }
            return nil
        }
        let host = url.host(percentEncoded: true) ?? ""
        var path = (host.isEmpty ? "" : "/" + host) + url.path(percentEncoded: true)
        if path.isEmpty { path = "/" } // `nn-<bundle id>://`: the home route
        // (a web URL's path works too: next.config basePath comes off, NNBasePath)
        return NNRouter.route(NNBasePath.routeIfBelow(path + (url.query(percentEncoded: true).map { "?" + $0 } ?? ""), base: NNBasePath.app.path), from: "/")
            .map { $0 + (url.fragment(percentEncoded: true).map { "#" + $0 } ?? "") }
    }
}

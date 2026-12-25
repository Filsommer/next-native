// Universal links (next-native.config.json `links`: src/cli/links.ts, docs/guides/universal-links.md): an https link to
// one of the app's domains that iOS hands the app (NSUserActivityTypeBrowsingWeb: NNSceneDelegate, at a cold launch and
// while running) opens its route as a deep link does (NNDeepLink.route), query and fragment kept. A path `links`
// excludes or does not list goes back to Safari (a domain file that says more than the app's config). The rules come
// from Info.plist `NNLinks` (NNLinkRules; Android app/NNUniversalLinks.kt).

import UIKit

enum NNUniversalLinks {
    static let rules = NNLinkRules(Bundle.main.object(forInfoDictionaryKey: "NNLinks") as? [String: Any])

    enum Match: Equatable { case route(String), outside }

    /// What a link of the app's domains does: the route it opens (`/path?query#fragment`, next.config basePath off), or
    /// `outside` (excluded, not listed: Safari). nil for any other URL.
    static func match(_ url: URL) -> Match? {
        switch rules?.match(url) {
        case nil: return nil
        case .outside?: return .outside
        case .path(let href)?:
            let hash = NNRouter.hash(href)
            guard let route = NNRouter.route(NNBasePath.routeIfBelow(NNRouter.withoutHash(href), base: NNBasePath.app.path), from: "/") else { return .outside }
            return .route(route + (hash.map { "#" + $0 } ?? ""))
        }
    }

    /// The web pages a launch or a hand-off brings (Safari's links, Messages', Mail's, a QR code).
    static func webpages(_ activities: some Sequence<NSUserActivity>) -> [URL] {
        activities.compactMap { $0.activityType == NSUserActivityTypeBrowsingWeb ? $0.webpageURL : nil }
    }

    /// A link handed to the running app: its route (as a deep link: NNAppLinks.open), else Safari. Main.
    @MainActor static func open(_ url: URL) {
        if case .route? = match(url), NNAppLinks.open(url.absoluteString) { return }
        UIApplication.shared.open(url)
    }
}

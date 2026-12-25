// Route presentation styles (SPEC §10.6a): next-native.config.json `routes`
// (compiled into the manifest's `routePresentations`, most specific pattern first) and a link's
// `data-native-presentation` / `data-native-detents` decide, at the tap, how a soft navigation shows its route:
//   * `fullScreenModal`: over everything (the tab bar too), in from the bottom, no swipe down (router.back() or a link
//     closes it);
//   * `formSheet`: a native sheet with detents ("0.5" fractions of its largest height, "fit" = the content's height,
//     re-measured as it changes, "large"); the first is the initial one; grabber, corner radius; a centred form sheet
//     on regular width;
//   * `transparentModal`: the page over the current screen on a clear background, its CSS drawing card and backdrop.
// The entry is a history entry (Back, URL, usePathname as the web). Its content is the route's own segment where it
// leaves the page shown (what a push would slide in), rendered into a boundary of its own next to that page's segment
// (`slot` "$nn-present-<n>": NNRouter.present); the route sheet machinery (NNRouteSheets) presents that boundary. Next's
// @modal routes keep their page sheet unless the config (or the link) names them: then their sheet takes this style.
// The web build is untouched (data attributes; the config is the native app's).

import Foundation

struct NNRoutePresentation: Equatable {
    enum Style: String { case fullScreenModal, formSheet, transparentModal, browser }

    var style: Style
    /// "0.5" (a fraction of the sheet's largest height), "fit", "large"; empty: the content's height (a route sheet's).
    var detents: [String] = []
    var grabber: Bool?
    var cornerRadius: Double?
    /// A cold launch or a deep link on the route presents it over the page shown (the initial route at launch).
    var overInitial = false

    /// A manifest entry (compiler/config.ts RoutePresentation).
    struct Rule: Decodable, Sendable {
        var pattern: String
        var regex: String
        var presentation: String
        var detents: [String]?
        var grabber: Bool?
        var cornerRadius: Double?
        var overInitial: Bool?
    }

    /// The slot name prefix of a presented route's boundary (NNSegments.marker reads the route's `children` boundary
    /// for it).
    static let slotPrefix = "$nn-present-"
    static func isSlot(_ slot: String) -> Bool { slot.hasPrefix(slotPrefix) }

    /// `fullScreenModal`, `full-screen-modal`…; `push` / `card`: an explicit normal navigation (`.some(nil)`); nil:
    /// not a presentation name.
    static func style(_ raw: String) -> Style?? {
        switch raw.trimmingCharacters(in: .whitespaces) {
        case "fullScreenModal", "full-screen-modal", "fullscreen": return .some(.fullScreenModal)
        case "formSheet", "form-sheet", "sheet": return .some(.formSheet)
        case "transparentModal", "transparent-modal": return .some(.transparentModal)
        case "browser": return .some(.browser)
        case "push", "card", "none": return .some(nil)
        default: return nil
        }
    }

    /// A browser presentation opens the ordinary HTTP page, outside the shell and its JS bridge.
    func browserURL(_ route: String, origin: URL?) -> URL? {
        guard style == .browser, let origin, ["https", "http"].contains(origin.scheme?.lowercased() ?? ""),
              route.hasPrefix("/"), !route.hasPrefix("//"), !route.hasPrefix("/\\"),
              let url = URL(string: NNBasePath.server(route), relativeTo: origin)?.absoluteURL,
              url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port else { return nil }
        return url
    }

    /// One detent as the compiler normalizes it (config.ts routeDetent): "large", "fit", "medium" (0.5), "50%", 0.5.
    static func detent(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespaces)
        if s == "large" || s == "fit" { return s }
        if s == "medium" { return "0.5" }
        let v = s.hasSuffix("%") ? Double(s.dropLast()).map { $0 / 100 } : Double(s)
        guard let v, v > 0, v <= 1 else { return nil }
        return v == 1 ? "1" : String(v)
    }

    /// A link's own presentation (`data-native-presentation`, `data-native-detents`: the props of the `a` the
    /// navigation comes from): `.some(nil)` for `push`, nil without one.
    static func of(link props: NNObject?) -> NNRoutePresentation?? {
        guard let raw = props?["data-native-presentation"]?.string, let style = style(raw) else { return nil }
        guard let style else { return .some(nil) }
        var p = NNRoutePresentation(style: style)
        if style == .formSheet, let d = props?["data-native-detents"]?.string {
            p.detents = d.split(separator: ",").compactMap { detent(String($0)) }
        }
        return .some(p)
    }

    /// Returning to a page by link must also land at its requested URL. A fragment or
    /// pushState left on the entry below would restore a different URL and scroll position.
    static func linkReturns(to route: String, below: String, url: String) -> Bool {
        below == route && url == route
    }

    /// A link's presentation is its own navigation's only: `route` goes where the link points (`linkRoute`: its href
    /// resolved), the query, the fragment and a trailing slash aside. A router.push from a handler inside the link (a
    /// card's button) to another path is a bare push: the config's (Android NNRoutePresentation.leads).
    static func leads(_ linkRoute: String?, to route: String) -> Bool {
        func path(_ r: String) -> Substring {
            let p = r.prefix { $0 != "?" && $0 != "#" }
            return p.count > 1 && p.hasSuffix("/") ? p.dropLast() : p
        }
        return linkRoute.map { path($0) == path(route) } ?? false
    }

    /// The config's presentation for `route` (its path), nil when no pattern matches or it says `push`.
    static func configured(_ route: String, rules: [Rule]?) -> NNRoutePresentation? {
        guard let rules, !rules.isEmpty else { return nil }
        let path = NNTabMatch.pathOf(route)
        guard let rule = rules.first(where: { regex($0.regex)?.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil }),
              let style = style(rule.presentation), let style else { return nil }
        return NNRoutePresentation(style: style, detents: rule.detents ?? [], grabber: rule.grabber, cornerRadius: rule.cornerRadius,
                                   overInitial: rule.overInitial ?? false)
    }

    @MainActor private static var compiled: [String: NSRegularExpression] = [:]
    private static func regex(_ pattern: String) -> NSRegularExpression? {
        MainActor.assumeIsolated {
            if let r = compiled[pattern] { return r }
            let r = try? NSRegularExpression(pattern: pattern)
            compiled[pattern] = r
            return r
        }
    }

    /// For the agent tree and logs.
    var inspection: [String: Any] {
        var o: [String: Any] = ["style": style.rawValue]
        if !detents.isEmpty { o["detents"] = detents }
        return o
    }
}

// next-native.config.json `links` as the runtime matches it (NNUniversalLinks; Android nav/NNLinkRules.kt; src/links
// opensApp): which https links of the app's domains open a route, which stay on the web. Patterns as in
// apple-app-site-association: `*` any characters, `?` one, over the whole path (percent-decoded). Foundation only: the
// host routing suite runs it (Tests/Routing, universal-links.json).

import Foundation

struct NNLinkRules {
    let domains: [String]
    let paths: [NSRegularExpression]
    let exclude: [NSRegularExpression]

    /// Info.plist `NNLinks` {domains, paths, exclude}, or nil (none, or no domain).
    init?(_ d: [String: Any]?) {
        guard let d, let domains = d["domains"] as? [String], !domains.isEmpty else { return nil }
        func patterns(_ key: String) -> [NSRegularExpression] { ((d[key] as? [String]) ?? []).compactMap(Self.pattern) }
        self.domains = domains.map { $0.lowercased() }
        paths = patterns("paths")
        exclude = patterns("exclude")
    }

    /// A `links` pattern as a regular expression over the whole path.
    static func pattern(_ p: String) -> NSRegularExpression? {
        let body = NSRegularExpression.escapedPattern(for: p).replacingOccurrences(of: "\\*", with: ".*").replacingOccurrences(of: "\\?", with: ".")
        return try? NSRegularExpression(pattern: "^" + body + "$", options: .dotMatchesLineSeparators)
    }

    /// `example.com` the host itself, `*.example.com` its subdomains.
    func covers(_ host: String) -> Bool {
        domains.contains { $0.hasPrefix("*.") ? host.hasSuffix($0.dropFirst()) : host == $0 }
    }

    func opensApp(_ path: String) -> Bool {
        let whole = { (r: NSRegularExpression) in r.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil }
        return !exclude.contains(where: whole) && paths.contains(where: whole)
    }

    enum Match: Equatable { case path(String), outside }

    /// What a link of the app's domains does: the path it opens (`/path?query#fragment`, its path `normalized`: the
    /// rules match the path the router opens), or `outside` (also a path not UTF-8 decoded); nil for a URL of no domain
    /// of the app (another site, another scheme).
    func match(_ url: URL) -> Match? {
        guard url.scheme?.lowercased() == "https", let host = url.host()?.lowercased(), covers(host) else { return nil }
        let path = Self.normalized(url.path(percentEncoded: true))
        guard let decoded = path.removingPercentEncoding, opensApp(decoded) else { return .outside }
        return .path(path + (url.query(percentEncoded: true).map { "?" + $0 } ?? "") + (url.fragment(percentEncoded: true).map { "#" + $0 } ?? ""))
    }

    /// A percent-encoded path as the router reads it (NNBasePath.resolve; Android NNBasePath.inApp): `.` / `..`
    /// segments (`%2e` too, as WHATWG URL) removed, then repeated slashes collapsed; `/` for none. iOS and Android hand
    /// the app a link as written (`/public/../admin`, `//admin`, `/public/%2e%2e/admin`), which opens `/admin`
    /// (antigravity-security H3).
    static func normalized(_ path: String) -> String {
        let segments = path.split(separator: "/", omittingEmptySubsequences: false)
        var out: [Substring] = []
        for i in segments.indices.dropFirst() {
            let last = i == segments.count - 1
            switch segments[i].lowercased() {
            case ".", "%2e": if last { out.append("") }
            case "..", ".%2e", "%2e.", "%2e%2e": _ = out.popLast(); if last { out.append("") }
            default: out.append(segments[i])
            }
        }
        return ("/" + out.joined(separator: "/")).replacingOccurrences(of: "/{2,}", with: "/", options: .regularExpression)
    }
}

// Which next-native/tab-bar tab a route belongs to (SPEC §10.0 item 5): the same rule as the web parts'
// (src/tab-bar/match.ts: keep them in step; both are tested against ios/Tests/Routing/tab-match.json). A tab covers its
// `href`, the paths below it (`/` only itself) and its `match` prefixes; of the tabs that cover a route the most specific
// is current (the longest matching href or prefix: `/tabs/inbox` belongs to a tab `/tabs/inbox`, not to a tab `/tabs`),
// the first of equals.
// Foundation only (tested on macOS by ios/Tests/Routing).

import Foundation

public enum NNTabMatch {
    /// How specifically `route`'s path belongs to a tab: the length of the longest of its `href` and `match` prefixes
    /// that covers it (the path itself or a path below it), nil when none does.
    public static func specificity(_ route: String, href: String, match: [String]?) -> Int? {
        let path = tabPath(route)
        var best: Int?
        for prefix in [href] + (match ?? []) {
            let p = tabPath(prefix)
            if under(path, p), p.count > (best ?? -1) { best = p.count }
        }
        return best
    }

    /// Whether `route` belongs to a tab on its own (which tab is current depends on the bar's other tabs: `current`).
    public static func matches(_ route: String, href: String, match: [String]?) -> Bool {
        specificity(route, href: href, match: match) != nil
    }

    /// The index of the tab `route` belongs to among a bar's tabs, in the bar's order: the most specific one, the first
    /// of equals; nil when none matches.
    public static func current(_ route: String, among tabs: [(href: String, match: [String]?)]) -> Int? {
        var index: Int?
        var best = -1
        for (i, tab) in tabs.enumerated() {
            if let s = specificity(route, href: tab.href, match: tab.match), s > best { best = s; index = i }
        }
        return index
    }

    /// `/a/b/` → `/a/b`, the query and the fragment dropped.
    public static func pathOf(_ href: String) -> String {
        // URL delimiters are individual scalars even when a combining mark joins them into one Character (e.g. #️⃣).
        var path = href.unicodeScalars.prefix { $0 != "?" && $0 != "#" }
        if path.isEmpty { return "/" }
        if path.last == "/", path.count > 1 { path.removeLast() }
        return String(path)
    }

    /// Comparison only. Percent-encode spaces and non-ASCII bytes. Keep %2F inside a segment and %25 escaped.
    /// The route table, presentation rules and network requests keep their own URL.
    static func tabPath(_ href: String) -> String {
        let path = pathOf(href)
        let percent = UInt8(ascii: "%")
        guard path.utf8.contains(where: { $0 == percent || !(33...126).contains($0) }) else { return path }
        let bytes = Array(path.utf8)
        let hex = Array("0123456789ABCDEF".utf8)
        var result = [UInt8]()
        var i = 0
        while i < bytes.count {
            let b = bytes[i]
            if !(33...126).contains(b) {
                result += [percent, hex[Int(b >> 4)], hex[Int(b & 15)]]
            } else if b == percent, i + 2 < bytes.count,
                      let hi = Character(Unicode.Scalar(bytes[i + 1])).hexDigitValue,
                      let lo = Character(Unicode.Scalar(bytes[i + 2])).hexDigitValue {
                result += [percent, hex[hi], hex[lo]]
                i += 2
            } else { result.append(b) }
            i += 1
        }
        return String(decoding: result, as: UTF8.self)
    }

    /// `path` is `prefix` or below it; `/` is only itself (a home tab would otherwise cover every page).
    static func under(_ path: String, _ prefix: String) -> Bool {
        prefix == "/" ? path == "/" : path == prefix || path.hasPrefix(prefix + "/")
    }
}

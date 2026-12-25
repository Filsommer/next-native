// Next 16's back/forward cache of React state (layout-router.js + bfcache-state-manager.js; SPEC §10.4), the rules both
// routers apply (Android nav/NNBackForwardCache.kt). Foundation only: ios/Tests/Routing runs it.
//
// With `cacheComponents`, every layout level renders its last 3 segments (MAX_BF_CACHE_ENTRIES), the shown one visible
// and the others inside hidden <Activity> boundaries, keyed by the concrete segment (`n|2|d`; the page's search params
// are not part of it): a page shown again by back, forward or a link keeps its React state while its segment is still
// in its level's list, whatever the history says. The lists are ordered by when a segment was last shown; a fourth
// segment drops the oldest with every level below it. Without `cacheComponents` the lists hold the shown segment only.
//
// The native stacks keep the pages below the top one as they always did (a native stack keeps its screens). This holds
// what they let go: content left by going back, kept while Next would keep it, for forward or a link to the same page.
// A level is a URL path prefix (the route's segments with their values; a route group adds no level of its own) and the
// page itself the last level (`""`: /page and /page/2 differ there).

import Foundation

final class NNBackForwardCache<Content> {
    /// Segments per level (Next's MAX_BF_CACHE_ENTRIES): 3 with `cacheComponents`, else 1 (nothing kept).
    let entries: Int
    /// A level (path prefix, "" the root) → its segments, the most recently shown first.
    private var levels: [String: [String]] = [:]
    /// Content kept for a page (`key`: its path), the most recent last.
    private(set) var kept: [(key: String, content: Content)] = []
    /// Kept content that is no longer kept (evicted, a memory warning): free it.
    var onEvict: (Content) -> Void = { _ in }

    init(cacheComponents: Bool) { entries = cacheComponents ? 3 : 1 }

    /// A route's key: its path (search params and fragment aside, Next's segment keys have none).
    static func key(_ route: String) -> String {
        var path = String(route.prefix { $0 != "?" && $0 != "#" })
        if path.count > 1, path.hasSuffix("/") { path.removeLast() }
        return path.isEmpty ? "/" : path
    }

    /// The (level, segment) pairs of a key: `/page/2` → ("", "page"), ("/page", "2"), ("/page/2", "").
    private static func steps(_ key: String) -> [(level: String, segment: String)] {
        var out: [(String, String)] = [], level = ""
        for part in key.split(separator: "/").map(String.init) + [""] {
            out.append((level, part))
            level += "/" + part
        }
        return out
    }

    /// `route` is shown (any navigation, back and forward included): its segments move to the front of their levels;
    /// what falls out of a list goes with every level below it, and kept content Next would no longer keep is evicted.
    func shown(_ route: String) {
        for (level, segment) in Self.steps(Self.key(route)) {
            var list = levels[level] ?? []
            list.removeAll { $0 == segment }
            list.insert(segment, at: 0)
            while list.count > entries {
                let dropped = level + "/" + list.removeLast()
                levels = levels.filter { $0.key != dropped && !$0.key.hasPrefix(dropped + "/") }
            }
            levels[level] = list
        }
        let (live, gone) = (kept.filter { isKept($0.key) }, kept.filter { !isKept($0.key) })
        kept = live
        gone.forEach { onEvict($0.content) }
    }

    /// Whether Next still holds the state of the page at `key` (every segment of it in its level's list).
    func isKept(_ key: String) -> Bool {
        Self.steps(key).allSatisfy { levels[$0.level]?.contains($0.segment) == true }
    }

    /// Keeps `content` (a page left by going back) while Next would; false when it would not (the caller frees it).
    func keep(_ route: String, _ content: Content) -> Bool {
        let key = Self.key(route)
        guard entries > 1, isKept(key) else { return false }
        if let i = kept.firstIndex(where: { $0.key == key }) { onEvict(kept.remove(at: i).content) }
        kept.append((key, content))
        return true
    }

    /// The content kept for `route` that `fits` (iOS: the depth it was parked at), taken out of the cache.
    func take(_ route: String, where fits: (Content) -> Bool = { _ in true }) -> Content? {
        let key = Self.key(route)
        guard let i = kept.firstIndex(where: { $0.key == key && fits($0.content) }) else { return nil }
        return kept.remove(at: i).content
    }

    /// A memory warning, a new deployment, a refresh of every page: all kept content goes.
    func clear() {
        let gone = kept
        kept = []
        gone.forEach { onEvict($0.content) }
    }
}

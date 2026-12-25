// The app's route table (manifest `routing`, compiled from the app directory and `next build`'s manifests): matches
// paths to App Router pages in Next's order (per segment: static, then [param], [...catchAll], [[...optional]]),
// applies next.config redirects and rewrites, and derives what next/navigation's hooks report for a path.
// Foundation only (tested on macOS by ios/Tests/Routing).

import Foundation

public struct NNRouting: Decodable, Sendable {
    public struct Page: Decodable, Sendable {
        /// The loading state of a path that is not prerendered: payload `from` with segments below `depth` pending.
        public struct LoadingState: Decodable, Sendable {
            public let from: String
            public let depth: Int
        }

        /// `/blog/[slug]`, `/docs/[[...path]]`, `/pricing`.
        public let page: String
        /// Directories below app/ that are the route's segments, route groups included.
        public let segments: [String]
        /// false: params that were not prerendered are 404.
        public let dynamicParams: Bool?
        public let loadingState: LoadingState?
        /// The depth of the route's deepest loading.tsx (dev builds too): a cached payload of another URL of the path (another
        /// query) cut there is this URL's loading state (`NNSegments.loadingState`; Next's search params aliasing).
        public let loading: Int?
        /// Release: the depth of a loading.tsx every URL of the route shows alike (no layout reads its params): a payload of
        /// another URL of the route a navigation showed, cut there, is this URL's loading state (NNClientCache.loadingSource).
        public let sharedLoading: Int?
        /// Release: the client modules (registry keys) the page can render, prefetched when a link to it is pressed.
        public let modules: [String]?
        /// A page only a parallel slot has (`dash/@team/members`): its `children` chain ends at the host layout's
        /// `default.tsx` (`__DEFAULT__`); `segments` are the host's directories.
        public let slot: String?
        /// Release: the server can render the page anew within one deployment (ISR, on-demand revalidation, draft mode,
        /// a proxy): a complete embedded copy is refetched after it shows, even when its deployment answers.
        public let revalidate: Bool?
    }

    /// A next.config redirect or rewrite: `regex` (JavaScript syntax) over the path, `keys` name its groups.
    public struct Rule: Decodable, Sendable {
        public let destination: String
        public let regex: String
        public let keys: [String]
        public let statusCode: Int?
        /// Header, cookie, query or host conditions: left to the server.
        public let conditional: Bool?
    }

    public struct Rewrites: Decodable, Sendable {
        public let beforeFiles: [Rule]
        public let afterFiles: [Rule]
        public let fallback: [Rule]
    }

    /// An intercepting route (`app/@modal/(.)photos/[id]`): Next's `Next-Url`-conditional
    /// rewrite for it and the slot its content goes in.
    public struct Intercept: Decodable, Sendable {
        /// Over the path a link opens, named groups (`(?<nxtPid>…)`) for the params.
        public let regex: String
        /// Matched in full against the current page's path (`Next-Url`); its named groups fill `destination` too.
        public let nextUrl: String
        /// `/(.)photos/:nxtPid`: the interception route's path (its bundled prerender, the server's rewritten path); its
        /// params are named groups of the two regexes.
        public let destination: String
        /// `/(.)photos/[id]`.
        public let page: String
        /// The parallel slot it fills (`modal`), `children` for an interception directory outside a slot.
        public let slot: String
        /// The depth of the slot's boundary (the host layout's + 1).
        public let depth: Int
        /// An interception outside a slot (`children`): its directories below app/ (groups and the marker included).
        public let dirs: [String]?

        public init(from decoder: Decoder) throws {
            enum K: String, CodingKey { case regex, nextUrl, destination, page, slot, depth, host, dirs }
            let c = try decoder.container(keyedBy: K.self)
            regex = try c.decode(String.self, forKey: .regex)
            nextUrl = try c.decode(String.self, forKey: .nextUrl)
            destination = try c.decode(String.self, forKey: .destination)
            page = try c.decode(String.self, forKey: .page)
            slot = try c.decode(String.self, forKey: .slot)
            // a deployment built before 2026-10-13 (modal-slim) names the host layout's directories instead
            depth = try c.decodeIfPresent(Int.self, forKey: .depth) ?? c.decode([String].self, forKey: .host).count + 1
            dirs = try c.decodeIfPresent([String].self, forKey: .dirs)
        }
    }

    public let pages: [Page]
    public let redirects: [Rule]?
    public let rewrites: Rewrites?
    public let intercepts: [Intercept]?
    /// The app has parallel slots besides modal ones: the layouts (directories below app/ joined by `/`, "" for the root
    /// layout) whose slots have pages of their own below them (`dash` for `dash/@team/members`). Nil: no such slots.
    public let slots: [String]?
    /// next.config `experimental.optimisticRouting` (false: route trees are not predicted from another URL of their
    /// pattern; NNPrefetcher.predictedTree). Android: NNRoutes.optimisticRouting.
    public let optimisticRouting: Bool
    /// JavaScript regexes over a server path (basePath included) whose answer the server decides per request: the app
    /// proxy's matchers, conditional next.config rules. Nil: not known (an older compiler's deployment). Android: NNRoutes.serverDecides.
    public let serverRules: [String]?

    public init(from decoder: Decoder) throws {
        enum K: String, CodingKey { case pages, redirects, rewrites, intercepts, slots, optimisticRouting, serverRules }
        let c = try decoder.container(keyedBy: K.self)
        pages = try c.decode([Page].self, forKey: .pages)
        slots = try? c.decodeIfPresent([String].self, forKey: .slots)
        optimisticRouting = (try? c.decodeIfPresent(Bool.self, forKey: .optimisticRouting)) != false
        serverRules = try? c.decodeIfPresent([String].self, forKey: .serverRules)
        redirects = try c.decodeIfPresent([Rule].self, forKey: .redirects)
        rewrites = try c.decodeIfPresent(Rewrites.self, forKey: .rewrites)
        // a rule of a shape this runtime does not read (another compiler) is dropped, never the manifest (a deployment
        // that fails to decode is never adopted): a link it would catch is a normal navigation, and the server's
        // interception answer shows the full page (NNRouter.refresh)
        var rules: [Intercept] = []
        if var list = try? c.nestedUnkeyedContainer(forKey: .intercepts) {
            while !list.isAtEnd {
                if let rule = try? list.decode(Intercept.self) { rules.append(rule) } else { _ = try? list.decode(Skip.self) }
            }
        }
        intercepts = rules.isEmpty ? nil : rules
    }

    /// Any JSON value (an unreadable rule, stepped over).
    private struct Skip: Decodable { init(from decoder: Decoder) {} }
}

public final class NNRouteTable: @unchecked Sendable {
    public enum Param: Equatable, Sendable {
        case one(String)
        case many([String])

        public var json: Any {
            switch self {
            case .one(let s): return s
            case .many(let a): return a
            }
        }
    }

    public struct Match: Sendable {
        public let page: NNRouting.Page
        /// The path the page was matched with: the requested one, or a rewrite's destination.
        public let path: String
        /// As `useParams()` returns them: percent-encoded like the URL, catch-alls as arrays, an empty optional
        /// catch-all left out.
        public let params: [String: Param]
        /// Segment values below the root layout, route groups included and catch-alls joined, up to the page:
        /// `useSelectedLayoutSegments()` in a layout at depth d returns `segments.dropFirst(d)`.
        public let segments: [String]
    }

    private enum Part: Equatable {
        case literal(String), param(String), catchAll(String), optionalCatchAll(String)

        init(_ s: Substring) {
            let name = { (prefix: Int, suffix: Int) in String(s.dropFirst(prefix).dropLast(suffix)) }
            if s.hasPrefix("[[..."), s.hasSuffix("]]") { self = .optionalCatchAll(name(5, 2)) }
            else if s.hasPrefix("[..."), s.hasSuffix("]") { self = .catchAll(name(4, 1)) }
            else if s.hasPrefix("["), s.hasSuffix("]") { self = .param(name(1, 1)) }
            else { self = .literal(String(s)) }
        }
    }

    private struct CompiledRule {
        let rule: NNRouting.Rule
        let regex: NSRegularExpression
    }

    /// A soft navigation an intercepting route catches (`intercept`): the slot it fills over the current page.
    public struct Interception: Equatable, Sendable {
        /// The interception route's path with the link's params (`/(.)photos/1`): its bundled prerender's key, the
        /// server's `x-nextjs-rewritten-path`.
        public let destination: String
        /// `/(.)photos/[id]`.
        public let page: String
        /// The slot's name (`modal`).
        public let slot: String
        /// The depth of the slot's boundary (the host layout's depth + 1; root layout = 0).
        public let depth: Int
        /// An interception outside a slot (`children`): the segments of the interception route's tree, the link's params
        /// filled in (`templates`, `(..)showcase`, `[catchAll]` = `a/b`, `__PAGE__`), which the server's answer renders
        /// through the `children` chain in place of the page. Nil for a slot's (a modal route).
        public var segments: NNSegmentPath? = nil
    }

    /// The app has parallel slots besides modal ones (a navigation keeps what they show where the new route's are
    /// `__DEFAULT__`).
    public var hasSlots: Bool { routing.slots != nil }
    /// next.config `experimental.optimisticRouting` (NNRouting.optimisticRouting).
    public var optimisticRouting: Bool { routing.optimisticRouting }

    /// Whether the layout of these directories below app/ (none: the root layout) has parallel slots with pages of
    /// their own: a navigation below it swaps that layout's segment, its slots with it.
    public func hostsSlots<S: Sequence<String>>(_ dirs: S) -> Bool { !slotHosts.isEmpty && slotHosts.contains(dirs.joined(separator: "/")) }

    /// Whether a page only a parallel slot of the layout at `host` has (`slot` pages, whose `segments` are the host's
    /// directories) matches `route`: that slot shows a page of its own for it (a catch-all slot page,
    /// `@slot/[...catchAll]`, matches every path below its layout).
    public func slotPageMatches<S: Sequence<String>>(_ route: String, host: S) -> Bool {
        let parts = Self.split(route).path.split(separator: "/").map(String.init), host = Array(host)
        return patterns.contains { $0.page.slot != nil && $0.page.segments == host && Self.bind(parts, $0.parts) != nil }
    }

    public let routing: NNRouting
    /// `routing.slots`: the layouts whose parallel slots navigate on their own.
    private let slotHosts: Set<String>
    private let patterns: [(page: NNRouting.Page, parts: [Part])]
    private let redirects: [CompiledRule]
    private let rewrites: (before: [CompiledRule], after: [CompiledRule], fallback: [CompiledRule])
    /// Compiled on the first navigation that checks them (nothing at launch).
    private lazy var intercepts: [(rule: NNRouting.Intercept, path: NSRegularExpression, nextUrl: NSRegularExpression)] =
        (routing.intercepts ?? []).compactMap { r in
            guard let path = try? NSRegularExpression(pattern: Self.safeGroups(r.regex)),
                  let nextUrl = try? NSRegularExpression(pattern: "^(?:" + Self.safeGroups(r.nextUrl) + ")$") else { return nil }
            return (r, path, nextUrl)
        }
    /// `routing.serverRules`, compiled on the first link to a bundled page (nil: one ICU refuses matches every URL).
    private lazy var serverRules: [NSRegularExpression?] = (routing.serverRules ?? []).map { try? NSRegularExpression(pattern: $0) }
    /// A destination's param (`:nxtPid`, `:nxtPpath+`).
    private static let param = try! NSRegularExpression(pattern: ":([A-Za-z0-9_]+)[*+?]?")

    /// `proxy`: where learned proxy rewrites live; the app's bundles share `NNProxyRewrites.app`, so a bundle reloaded
    /// in dev (or updated over the air) keeps what the server said.
    public init(_ routing: NNRouting, proxy: NNProxyRewrites = NNProxyRewrites()) {
        self.routing = routing
        self.proxy = proxy
        slotHosts = Set(routing.slots ?? [])
        patterns = routing.pages.map { ($0, $0.page.split(separator: "/").map(Part.init)) }
        let compile = { (rules: [NNRouting.Rule]?) in
            (rules ?? []).compactMap { r in
                r.conditional == true ? nil : (try? NSRegularExpression(pattern: r.regex)).map { CompiledRule(rule: r, regex: $0) }
            }
        }
        redirects = compile(routing.redirects)
        rewrites = (compile(routing.rewrites?.beforeFiles), compile(routing.rewrites?.afterFiles), compile(routing.rewrites?.fallback))
    }

    /// Whether the app has intercepting routes (a navigation checks them only then).
    public var hasIntercepts: Bool { routing.intercepts?.isEmpty == false }

    /// Whether the server may answer `path` (as it gets it: the basePath included) with another page than the table says,
    /// or per user: a proxy matcher or a conditional next.config rule matches it, as it is or decoded (Next tests both), or
    /// `unknown`, the table does not say which do (a link asks; a page shown is not refetched for that).
    public func serverDecides(_ path: String, unknown: Bool = true) -> Bool {
        guard let rules = routing.serverRules else { return unknown }
        guard !rules.isEmpty else { return false }
        return Set([path, path.removingPercentEncoding ?? path]).contains { p in
            serverRules.contains { $0.map { $0.firstMatch(in: p, range: NSRange(p.startIndex..., in: p)) != nil } ?? true }
        }
    }

    /// Whether a soft navigation to `route` may be intercepted from some page (Next: its answer varies on `Next-Url`).
    public func couldBeIntercepted(_ route: String) -> Bool {
        guard hasIntercepts else { return false }
        let path = proxyPath(route)
        return intercepts.contains { $0.path.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil }
    }

    /// The intercepting route that catches a soft navigation to `route` from a page whose path is `nextUrl` (what Next
    /// sends as `Next-Url`), as the server's `beforeFiles` rewrite does (after the proxy's rewrite of the path): the
    /// first rule whose path regex matches and whose `nextUrl` regex matches in full. Nil: a normal navigation.
    public func intercept(_ route: String, nextUrl: String) -> Interception? {
        guard hasIntercepts else { return nil }
        var path = Self.split(route).path
        if let target = proxyRewrite(path) { path = target }
        let from = proxyPath(nextUrl)
        for (rule, regex, header) in intercepts {
            guard let m = regex.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)),
                  let h = header.firstMatch(in: from, range: NSRange(from.startIndex..., in: from)) else { continue }
            // the destination's params (`:nxtPid`, `:nxtPpath+`) from the path's or the `Next-Url`'s named groups
            var out = rule.destination
            for p in Self.param.matches(in: out, range: NSRange(out.startIndex..., in: out)).reversed() {
                guard let whole = Range(p.range, in: out), let name = Range(p.range(at: 1), in: out) else { continue }
                let key = String(out[name])
                out.replaceSubrange(whole, with: [(m, path), (h, from)].lazy.compactMap { match, s in
                    Range(match.range(withName: Self.safeGroup(key)), in: s).map { String(s[$0]) }
                }.first ?? "")
            }
            if out.count > 1, out.hasSuffix("/") { out.removeLast() }
            let segments = rule.slot == "children" ? Self.interceptionSegments(rule.dirs, groups: [(m, path), (h, from)],
                                                                               search: Self.split(route).query ?? "") : nil
            if rule.slot == "children", segments == nil { continue } // (a compiler without `dirs`: the full page)
            return Interception(destination: out, page: rule.page, slot: rule.slot, depth: rule.depth, segments: segments)
        }
        return nil
    }

    /// The segments of an interception route outside a slot, as the server's tree names them: a directory as is (route
    /// groups, `(..)showcase`), a param with its value from the rule's named groups (`nxtP<name>`; `nxtI<name>` and the
    /// type `di(.)` / `ci(..)` for a param that carries the marker, `(.)[id]`), then `__PAGE__`.
    static func interceptionSegments(_ dirs: [String]?, groups: [(NSTextCheckingResult, String)], search: String) -> NNSegmentPath? {
        guard let dirs else { return nil }
        var segments: [NNSegment] = []
        for dir in dirs {
            var rest = Substring(dir), marker = ""
            for m in ["(..)(..)", "(...)", "(..)", "(.)"] where rest.hasPrefix(m) && rest.dropFirst(m.count).hasPrefix("[") {
                marker = m; rest = rest.dropFirst(m.count); break
            }
            let kind: (String, Int, Int)? = rest.hasPrefix("[[...") && rest.hasSuffix("]]") ? ("oc", 5, 2)
                : rest.hasPrefix("[...") && rest.hasSuffix("]") ? ("c", 4, 1) : rest.hasPrefix("[") && rest.hasSuffix("]") ? ("d", 1, 1) : nil
            guard let (type, prefix, suffix) = kind else { segments.append(NNSegment(name: dir)); continue }
            let name = String(rest.dropFirst(prefix).dropLast(suffix))
            // (Next's group names drop non-word characters: `[user-id]` is `nxtPuserid`)
            let key = (marker.isEmpty ? "nxtP" : "nxtI") + name.filter { $0.isLetter || $0.isNumber || $0 == "_" }
            let value = groups.lazy.compactMap { match, s in Range(match.range(withName: safeGroup(key)), in: s).map { String(s[$0]) } }.first ?? ""
            segments.append(NNSegment(name: name, param: value, type: marker.isEmpty ? type : type + "i" + marker))
        }
        segments.append(NNSegment(name: "__PAGE__"))
        return NNSegmentPath(segments: segments, search: search)
    }

    /// A named group of Next's rules as ICU accepts it (letters and digits only): Next names groups after the params
    /// (`nxtPfoo_id` for `[foo_id]`, JavaScript allows `_`), which NSRegularExpression refuses, so the rule was dropped.
    /// Reversible: `Z` → `ZZ`, `_` → `ZU`, any other character `ZX<hex>Z`. Kotlin NNIntercepts.safeGroup (next-conformance-2).
    static func safeGroup(_ name: String) -> String {
        var out = ""
        for c in name.unicodeScalars {
            if c == "Z" { out += "ZZ" } else if c == "_" { out += "ZU" }
            else if c.isASCII, CharacterSet.alphanumerics.contains(c) { out.unicodeScalars.append(c) }
            else { out += "ZX" + String(c.value, radix: 16) + "Z" }
        }
        return out
    }

    /// `pattern` with every named group (`(?<name>`) renamed by `safeGroup`.
    static func safeGroups(_ pattern: String) -> String {
        guard pattern.contains("(?<") else { return pattern }
        let re = try! NSRegularExpression(pattern: #"\(\?<([A-Za-z_$][A-Za-z0-9_$]*)>"#)
        var out = pattern
        for m in re.matches(in: pattern, range: NSRange(pattern.startIndex..., in: pattern)).reversed() {
            guard let name = Range(m.range(at: 1), in: out) else { continue }
            out.replaceSubrange(name, with: safeGroup(String(out[name])))
        }
        return out
    }

    /// A param's value from the URL (a catch-all's parts joined by `/`) in the form a route tree holds it: Next's
    /// canonicalizeURLPart per part, `encodeURIComponent(decodeURIComponent(part))` (the server writes the decoded value
    /// encoded); a malformed escape keeps the part (Kotlin NNPrefetchProtocol.canonicalParam).
    public static func canonicalParam(_ value: String) -> String {
        value.split(separator: "/", omittingEmptySubsequences: false).map { part in
            String(part).removingPercentEncoding?.addingPercentEncoding(withAllowedCharacters: uriComponent) ?? String(part)
        }.joined(separator: "/")
    }

    private static let uriComponent = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

    /// Whether a path is an interception route's (a segment starting with `(.)`, `(..)` or `(...)`: `/(.)photos/1`).
    public static func isInterceptionPath(_ path: String) -> Bool {
        split(path).path.split(separator: "/").contains { $0.hasPrefix("(.)") || $0.hasPrefix("(..)") || $0.hasPrefix("(...)") }
    }

    /// The next.config redirect for `route` (`/path?query`): its target (query kept) and status.
    public func redirect(_ route: String) -> (location: String, status: Int)? {
        let (path, query) = Self.split(route)
        for r in redirects {
            if let target = Self.apply(r, to: path) { return (Self.join(target, query), r.rule.statusCode ?? 307) }
        }
        return nil
    }

    private let proxy: NNProxyRewrites

    /// The server answered a request for `path` with the page of `rewritten` (the proxy rewrote it). The path is
    /// learned as is; a prefix the proxy put before it (`/polls` → `/en/polls`) predicts paths not requested yet, but
    /// only once it is clearly the proxy's pattern: it fills a dynamic first segment of the app's routes (`[locale]` =
    /// `en`, from any path, `/` too), or two different paths other than `/` showed it. A rewrite of `/` alone
    /// (`/` → `/home`, an auth or marketing landing) predicts nothing: with a root catch-all every path would match.
    /// The server's rewrite to an intercepting route (`/(.)photos/1`, a soft navigation's `Next-Url` rewrite) is not the
    /// proxy's and is never learned (a later deep link to the path would resolve to no page).
    public func learnProxyRewrite(path: String, to rewritten: String) {
        let path = Self.split(path).path
        // (`/` → `/en/` from a proxy that rewrites to `new URL('/en' + pathname)`: the page is `/en`'s, as Next's tree
        // says; a trailing slash the request had not would hide the prefix: next-conformance-11, interception-middleware-
        // rewrite. A trailingSlash app's `/about/` → `/en/about/` keeps both: its prefix is `/en` as it is)
        let slashed = path.count > 1 && path.hasSuffix("/")
        let rewritten = !slashed && rewritten.count > 1 && rewritten.hasSuffix("/") ? String(rewritten.dropLast()) : rewritten
        guard rewritten != path, rewritten.hasPrefix("/"), !Self.isInterceptionPath(rewritten) else { return }
        let suffix = path == "/" ? "" : path
        let prefix = rewritten.hasSuffix(suffix) ? String(rewritten.dropLast(suffix.count)) : ""
        let isPrefix = prefix.count > 1 && !prefix.hasSuffix("/")
        let fillsParam = isPrefix && fillsDynamicFirstSegment(prefix, of: rewritten)
        proxy.lock.withLock {
            proxy.paths[path] = rewritten
            guard isPrefix else { return }
            if path != "/" { proxy.prefixSeen[prefix, default: []].insert(path) }
            if fillsParam || proxy.prefixSeen[prefix, default: []].count >= 2 { proxy.prefix = prefix }
        }
    }

    /// Whether the proxy served `path`, a static page of the app, as another page (`rewritten`): Edge's `/` is its
    /// signed-in workspace and, for a request without a session cookie, the landing. What showed for such a URL depends on
    /// the request (a cookie, a header), not on the URL alone, so a link to it never shows it again before the server
    /// answers (NNRouter.go, a link to the page below; edge-logged-in-2). Not an i18n or tenant prefix (`/polls` →
    /// `/en/polls`): such a URL is no static page of its own. Android NNRoutes.proxyChoseAnotherPage.
    public func proxyChoseAnotherPage(path: String, rewritten: String) -> Bool {
        guard let own = match(path: Self.split(path).path, staticOnly: true) else { return false }
        return match(path: Self.split(rewritten).path, staticOnly: false)?.page.page != own.page.page
    }

    /// The server answered a request for `path` without a rewrite (no `x-nextjs-rewritten-path`): what was learned or
    /// predicted for it was wrong (or the proxy changed, e.g. after signing in) and is forgotten. Returns whether the
    /// table changed.
    @discardableResult
    public func learnNoProxyRewrite(path: String) -> Bool {
        let path = Self.split(path).path
        let predicted = proxy.lock.withLock { proxy.paths[path] == nil ? proxy.prefix : nil }
            .flatMap { proxyRewrite(path) != nil ? $0 : nil }
        return proxy.lock.withLock {
            var changed = proxy.paths.removeValue(forKey: path) != nil
            if let predicted, proxy.prefix == predicted {
                proxy.prefix = nil
                proxy.prefixSeen[predicted] = nil
                changed = true
            }
            return changed
        }
    }

    /// `/en` is one segment and the page `rewritten` matches binds it to a `[param]` first segment (`/[locale]/…`).
    private func fillsDynamicFirstSegment(_ prefix: String, of rewritten: String) -> Bool {
        let segment = prefix.dropFirst()
        guard !segment.contains("/"), let m = match(path: rewritten, staticOnly: false),
              let pattern = patterns.first(where: { $0.page.page == m.page.page })?.parts,
              case .param(let name)? = pattern.first else { return false }
        return m.params[name] == .one(String(segment))
    }

    /// A `Next-Url` as Next's router derives it, from the tree the server rendered (extractPathFromFlightRouterState):
    /// the path after the app's proxy rewrite (`/` → `/en` with an i18n proxy), so interception rules written against
    /// the rewritten paths (`/[locale]/(.)[username]/p/[id]`) match it; a path already below the learned prefix (a
    /// modal's host, `/en`) as it is (next-conformance-11, interception-dynamic-segment-middleware).
    public func proxyPath(_ nextUrl: String) -> String {
        let path = Self.split(nextUrl).path
        return proxyRewrite(path) ?? path
    }

    /// Where the proxy sends `path`: as learned for it, else after the learned prefix when a page matches that.
    private func proxyRewrite(_ path: String) -> String? {
        let (target, ambiguous) = prediction(path)
        return ambiguous ? nil : target
    }

    /// The learned prefix's prediction for `path` (or what was learned for it), and whether it is ambiguous: a page
    /// matches `path` itself as well, through as many literal segments (`/en` after `/de` with `[locale]/page` and
    /// `[locale]/[page]`: a locale switch or a page `en`). Only the server knows; the router waits for it
    /// (`awaitsServer`), as Next's does. A direct match through more literals (`/intern`, outside the proxy's matcher)
    /// is the page, a prediction through more (`/schlaeger` → `/de/schlaeger`) the proxy's.
    private func prediction(_ path: String) -> (target: String?, ambiguous: Bool) {
        let (known, prefix) = proxy.lock.withLock { (proxy.paths[path], proxy.prefix) }
        if let known { return (known, false) }
        guard let prefix, path != prefix, !path.hasPrefix(prefix + "/") else { return (nil, false) }
        let target = prefix + (path == "/" ? "" : path)
        guard let predicted = match(path: target, staticOnly: false) else { return (nil, false) }
        guard let direct = match(path: path, staticOnly: true) ?? match(path: path, staticOnly: false) else { return (target, false) }
        let (p, d) = (literals(predicted), literals(direct))
        return p == d ? (nil, true) : (p > d ? target : nil, false)
    }

    private func literals(_ m: Match) -> Int {
        (patterns.first { $0.page.page == m.page.page }?.parts ?? []).count { if case .literal = $0 { return true }; return false }
    }

    /// Whether only the server can tell which page `route` is (`prediction`: a locale switch `/en` while the proxy's
    /// learned prefix is `/de`): the router knows no segments for it until the server answers (Android
    /// NNRoutes.awaitsServer).
    public func awaitsServer(_ route: String) -> Bool { prediction(Self.split(route).path).ambiguous }

    /// The page for `route` after the proxy's and next.config's rewrites (proxy → beforeFiles → pages → afterFiles →
    /// dynamic pages → fallback), in Next's order; nil = 404.
    /// Where a page without a loading state shows an error (SPEC §4.1): among the `bundled` routes, the one whose
    /// layouts it shares most (the leading static directories they have in common: those layouts render the same; at
    /// least the root layout, the 404 page's, which is preferred among equals), and the depth of the first segment they
    /// do not share, where the error goes. Nil when nothing is bundled. Android NNRoutes.errorShell.
    public func errorShell(_ route: String, bundled: [String]) -> (route: String, depth: Int)? {
        let own = match(route)?.page.segments ?? []
        var best: String?
        var shared = -1
        for r in bundled.enumerated().sorted(by: { ($0.element != "/_not-found" ? 1 : 0, $0.offset) < ($1.element != "/_not-found" ? 1 : 0, $1.offset) }).map(\.element) {
            let other = match(r)?.page.segments ?? [] // the 404 page: the root layout's only
            var k = 0
            while k < own.count, k < other.count, own[k] == other[k], !own[k].hasPrefix("[") { k += 1 }
            if k > shared { best = r; shared = k }
        }
        return best.map { ($0, shared + 1) }
    }

    public func match(_ route: String) -> Match? {
        var path = Self.split(route).path
        if let target = proxyRewrite(path) { path = target }
        if let target = rewrite(path, rewrites.before) { path = target }
        if let m = match(path: path, staticOnly: true) { return m }
        if let target = rewrite(path, rewrites.after), let m = match(path: target, staticOnly: false) { return m }
        if let m = match(path: path, staticOnly: false) { return m }
        return rewrite(path, rewrites.fallback).flatMap { match(path: $0, staticOnly: false) }
    }

    private func rewrite(_ path: String, _ rules: [CompiledRule]) -> String? {
        for r in rules {
            if let target = Self.apply(r, to: path) { return Self.split(target).path }
        }
        return nil
    }

    private func match(path: String, staticOnly: Bool) -> Match? {
        let parts = path.split(separator: "/").map(String.init)
        for (page, pattern) in patterns where !staticOnly || pattern.allSatisfy({ if case .literal = $0 { return true }; return false }) {
            guard let params = Self.bind(parts, pattern) else { continue }
            return Match(page: page, path: path, params: params, segments: Self.segmentValues(page.segments, params))
        }
        return nil
    }

    private static func bind(_ parts: [String], _ pattern: [Part]) -> [String: Param]? {
        var params: [String: Param] = [:]
        var i = 0
        for part in pattern {
            switch part {
            case .literal(let s):
                guard i < parts.count, parts[i] == s else { return nil }
                i += 1
            case .param(let name):
                guard i < parts.count else { return nil }
                params[name] = .one(parts[i])
                i += 1
            case .catchAll(let name):
                guard i < parts.count else { return nil }
                params[name] = .many(Array(parts[i...]))
                i = parts.count
            case .optionalCatchAll(let name):
                if i < parts.count { params[name] = .many(Array(parts[i...])) }
                i = parts.count
            }
        }
        return i == parts.count ? params : nil
    }

    /// Next's selected segment values: a group's name, a param's value, a catch-all's values joined by `/`; the list
    /// ends at an empty optional catch-all (that segment has no value).
    private static func segmentValues(_ directories: [String], _ params: [String: Param]) -> [String] {
        var values: [String] = []
        for dir in directories {
            let value: String
            switch Part(Substring(dir)) {
            case .literal(let s): value = s
            case .param(let n), .catchAll(let n), .optionalCatchAll(let n):
                switch params[n] {
                case .one(let s)?: value = s
                case .many(let a)?: value = a.joined(separator: "/")
                case nil: value = ""
                }
            }
            if value.isEmpty { break }
            values.append(value)
        }
        return values
    }

    /// The rule's destination with its params, or nil if the rule does not match `path`.
    private static func apply(_ r: CompiledRule, to path: String) -> String? {
        let range = NSRange(path.startIndex..., in: path)
        guard let m = r.regex.firstMatch(in: path, range: range) else { return nil }
        var values: [String: String] = [:]
        for (i, key) in r.rule.keys.enumerated() where i + 1 < m.numberOfRanges {
            values[key] = Range(m.range(at: i + 1), in: path).map { String(path[$0]) } ?? ""
        }
        // :name, :name*, :name+, :name? in the destination
        var out = r.rule.destination
        for (key, value) in values.sorted(by: { $0.key.count > $1.key.count }) {
            for suffix in ["*", "+", "?", ""] { out = out.replacingOccurrences(of: ":" + key + suffix, with: value) }
        }
        if out.count > 1, out.hasSuffix("/") { out.removeLast() }
        return out
    }

    static func split(_ route: String) -> (path: String, query: String?) {
        let parts = route.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        return (String(parts[0]), parts.count > 1 ? String(parts[1]) : nil)
    }

    private static func join(_ target: String, _ query: String?) -> String {
        guard let query, !query.isEmpty else { return target }
        return target + (target.contains("?") ? "&" : "?") + query
    }
}

extension NNRouteTable {
    /// The app path a link to `url` (an island page's `nn-web://app/…`) opens: its path, query and fragment as the
    /// link wrote them, percent-encoded as the route table matches them (`/blog/a%20b%3Fc` stays one segment).
    static func appPath(_ url: URL) -> String {
        let path = url.path(percentEncoded: true)
        return (path.isEmpty ? "/" : path) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")
            + (url.fragment(percentEncoded: true).map { "#" + $0 } ?? "")
    }
}

/// The app's proxy (middleware) rewrites, as the server reported them (`x-nextjs-rewritten-path` on RSC responses,
/// NNRouteTable.learnProxyRewrite): paths seen, and a prefix the proxy put before paths (`/polls` → `/en/polls`, the i18n
/// pattern), which predicts paths not requested yet until a predicted path answers without a rewrite. Guarded by `lock`.
public final class NNProxyRewrites: @unchecked Sendable {
    /// What the app's route tables share (NNBundle).
    public static let app = NNProxyRewrites()
    var paths: [String: String] = [:]
    var prefix: String?
    /// Paths other than `/` that showed each prefix.
    var prefixSeen: [String: Set<String>] = [:]
    let lock = NSLock()
    public init() {}
}

/// next.config `basePath` (the manifest's `basePath`, compiler/next-config.ts): Next serves the app's routes, its
/// `/_next` files and `public/` below it (`/docs` + `/blog?x` = `/docs/blog?x`), while next/link, `router.push`,
/// `redirect()` and `usePathname()` speak routes without it. One conversion each way, both twins (Android:
/// nav/NNRoutes.kt NNBasePath, lockstep). With no basePath both are the identity.
public enum NNBasePath {
    /// Match the client router's blockJavascriptURL before a platform URL parser can
    /// turn a scheme containing ASCII tabs or newlines into a relative path.
    static func isJavaScriptURL(_ href: String) -> Bool {
        var bytes = href.utf8.drop(while: { $0 <= 32 }).makeIterator()
        for expected in "javascript:".utf8 {
            var next = bytes.next()
            while next == 9 || next == 10 || next == 13 { next = bytes.next() }
            guard let byte = next, byte == expected || (65...90).contains(byte) && byte + 32 == expected else { return false }
        }
        return true
    }

    /// The app's (its manifest's, set when the bundle loads: NNBundle) path and `trailingSlash`; ("", false): none.
    nonisolated(unsafe) public static var app: (path: String, trailingSlash: Bool) = ("", false)

    /// A route → its server path with the app's basePath.
    public static func server(_ route: String) -> String { server(route, base: app.path, trailingSlash: app.trailingSlash) }

    /// A route's path as the app's URLs have it (`usePathname()`, `location.pathname`, every request): with next.config
    /// `trailingSlash` Next's client adds the slash (normalizePathTrailingSlash: `/about/`, the root `/`) unless the last
    /// segment has a dot (`/messages/4.2`, `/feed.xml`), while routes have none (NNRouter.route). Android
    /// NNBasePath.pathname; JS route.js slashed.
    public static func pathname(_ path: String, trailingSlash: Bool = app.trailingSlash) -> String {
        guard trailingSlash, !path.hasSuffix("/") else { return path }
        let last = path.split(separator: "/", omittingEmptySubsequences: false).last ?? ""
        if let dot = last.firstIndex(of: "."), last.index(after: dot) < last.endIndex { return path }
        return path + "/"
    }
    /// A server path → the app's route, nil outside its basePath.
    public static func route(_ path: String) -> String? { route(path, base: app.path) }

    /// A route (`/x?q#h`) → the path the server answers it at, as Next's client asks it (addBasePath): `/` → `/docs`,
    /// `/x` → `/docs/x`, `/?q` → `/docs?q`; with next.config `trailingSlash` the path gets its slash (`pathname`: `/x/`,
    /// `/docs/`, `/docs/x/?q`; `/m/4.2` none), so no request takes a 308 first.
    public static func server(_ route: String, base: String, trailingSlash: Bool = false) -> String {
        let route = collapsed(route) // (whoever made the route: a request URL never gets another host)
        guard !base.isEmpty || trailingSlash, route.hasPrefix("/") else { return route }
        let cut = route.firstIndex { $0 == "?" || $0 == "#" } ?? route.endIndex
        let path = pathname(String(route[..<cut]), trailingSlash: trailingSlash)
        return (base.isEmpty ? path : path == "/" ? base + (trailingSlash ? "/" : "") : base + path) + route[cut...]
    }

    /// A server path (a `Location`, a plain `<a href>`, a same-origin URL's path) → the route it shows: `/docs` and
    /// `/docs/` → `/`, `/docs/x?q` → `/x?q` (a trailing slash kept: the server's form); nil when it is outside the
    /// basePath (`/x`, `/docsx`): not this app's page (the web leaves the app for it).
    public static func route(_ path: String, base: String) -> String? {
        guard !base.isEmpty else { return path }
        guard path.hasPrefix(base) else { return nil }
        let rest = path.dropFirst(base.count)
        if rest.isEmpty || rest == "/" { return "/" }
        switch rest.first {
        case "/": return rest.hasPrefix("/?") || rest.hasPrefix("/#") ? "/" + rest.dropFirst() : String(rest)
        case "?", "#": return "/" + rest
        default: return nil
        }
    }

    /// `route(path)` when the path is below the basePath, else the path as a route: what Next's client does with a
    /// Server Action's `x-action-redirect` (hasBasePath ? removeBasePath : as is), and what a deep link or a launch
    /// route may give.
    public static func routeIfBelow(_ path: String, base: String) -> String { route(path, base: base) ?? path }

    /// A path's repeated slashes (and backslashes) collapsed, its query and fragment as they are: what Next's server
    /// answers such a path with (a 308 to it: base-server's normalizeRepeatedSlashes, so Chrome ends there too), and
    /// never `//host/x`, which a URL resolved against the origin reads as another host (security-fetch-and-links F2:
    /// `/.//evil:5346/x` fetched and rendered that server's page). Android: nav/NNRoutes.kt NNBasePath.collapsed.
    public static func collapsed(_ path: String) -> String {
        let end = path.firstIndex { $0 == "?" || $0 == "#" } ?? path.endIndex
        let head = path[..<end]
        guard head.contains("//") || head.contains("\\") else { return path }
        var out = ""
        for c in head {
            let c: Character = c == "\\" ? "/" : c
            if c == "/", out.last == "/" { continue }
            out.append(c)
        }
        return out + path[end...]
    }

    /// `href` resolved against the current route → `/path[?query]` (no fragment, repeated slashes collapsed), nil for
    /// other origins (NNRouter.route; Android: nav/NNRoutes.kt NNBasePath.inApp).
    public static func resolve(_ href: String, from current: String) -> String? {
        guard let base = URL(string: "nn://app" + current), let url = URL(string: href, relativeTo: base),
              url.scheme == "nn", url.host == "app" else { return nil }
        var path = collapsed(url.path(percentEncoded: true))
        if path.isEmpty { path = "/" }
        if path.count > 1, path.hasSuffix("/") { path.removeLast() }
        if let query = url.query(percentEncoded: true), !query.isEmpty { path += "?" + query }
        return path
    }

    /// An absolute URL on the app's origin → the route its path and query show (repeated slashes collapsed, as the
    /// server redirects them), nil outside the basePath.
    public static func route(of url: URL, base: String = NNBasePath.app.path) -> String? {
        route(collapsed(url.path(percentEncoded: true) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")), base: base)
    }
}

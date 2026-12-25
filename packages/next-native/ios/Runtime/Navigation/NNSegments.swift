// Route segments as the router compares them (SPEC §4.2, §10.4). A route is a chain of segments below the root layout
// (`category`, `[slug]` = audio, `__PAGE__`); two routes share the layouts of the segments their chains have in common,
// and a navigation swaps the content of the first segment that differs, at its depth (root layout 0, its child 1, …).
// The payload marks every segment's boundary with an `nn-segment` element (Flight/FlightTreeBuilder.swift), so the
// router finds that segment's content in a payload and in the document. Navigation requests send Next's router state
// tree with the `refetch` marker on that segment, as the browser router does: the server renders it and below only.
// Foundation only (tested on macOS by ios/Tests/Routing).

import Foundation

/// One segment of a route: a directory below app/ (`category`, `(marketing)`), a dynamic segment's param name with its
/// value and Next's param type (`d` [x], `c` [...x], `oc` [[...x]]), or the page (`__PAGE__`).
public struct NNSegment: Equatable, Sendable {
    public var name: String
    public var param: String?
    public var type: String?

    public init(name: String, param: String? = nil, type: String? = nil) {
        self.name = name; self.param = param; self.type = type
    }

    /// From an `nn-segment` element's props (`segment`, `param`, `type`).
    public init?(props: NNObject) {
        guard let name = props["segment"]?.string else { return nil }
        self.init(name: name, param: props["param"]?.string, type: props["type"]?.string)
    }

    /// Next's FlightRouterState segment: a string, or `[paramName, paramCacheKey, paramType, null]`.
    var routerState: Any { type.map { [name, param ?? "", $0, NSNull()] as [Any] } ?? name }
}

/// The segments of a route below the root layout, the page last; the page's search is part of its identity (the same
/// page with other search params is another page, as Next refetches it).
public struct NNSegmentPath: Equatable, Sendable {
    public var segments: [NNSegment]
    public var search: String

    public init(segments: [NNSegment], search: String = "") {
        self.segments = segments; self.search = search
    }

    /// The route's segments from the route table: its directories with their params, then `__PAGE__`. Nil when no page
    /// matches (a 404: its segment is `/_not-found`).
    public init?(route: String, table: NNRouteTable?) {
        let (_, query) = NNRouteTable.split(route)
        guard let match = table?.match(route) else { return nil }
        var segments = match.page.segments.map { Self.segment($0, match) }
        segments.append(NNSegment(name: match.page.slot == nil ? "__PAGE__" : "__DEFAULT__"))
        self.init(segments: segments, search: query ?? "")
    }

    /// A directory below app/ as a segment of `match`'s route.
    private static func segment(_ dir: String, _ match: NNRouteTable.Match) -> NNSegment {
        let name = { (prefix: Int, suffix: Int) in String(dir.dropFirst(prefix).dropLast(suffix)) }
        let value = { (param: String) -> String in
            switch match.params[param] {
            case .one(let s)?: return s
            case .many(let a)?: return a.joined(separator: "/")
            case nil: return ""
            }
        }
        if dir.hasPrefix("[[..."), dir.hasSuffix("]]") { let n = name(5, 2); return NNSegment(name: n, param: value(n), type: "oc") }
        if dir.hasPrefix("[..."), dir.hasSuffix("]") { let n = name(4, 1); return NNSegment(name: n, param: value(n), type: "c") }
        if dir.hasPrefix("["), dir.hasSuffix("]") { let n = name(1, 1); return NNSegment(name: n, param: value(n), type: "d") }
        return NNSegment(name: dir)
    }

    /// A route only a parallel slot has a page for (`@slot/[case]`): that slot, its boundary's depth (the host layout's +
    /// 1), and Next's router state tree for a navigation to it, `refetch` on the slot's first segment: the server renders
    /// the slot and below, its metadata's errors included (a whole route's answer swallows them). Nil otherwise, and where
    /// the host is an interception's. Android NNPrefetchProtocol.slotRequest.
    public static func slotRequest(_ route: String, table: NNRouteTable?) -> (slot: String, depth: Int, tree: String)? {
        guard let match = table?.match(route), let slot = match.page.slot, !match.page.segments.contains(where: { $0.hasPrefix("(.") }) else { return nil }
        let host = match.page.segments, visible = host.filter { !$0.hasPrefix("(") }.count
        let own = match.page.page.split(separator: "/").dropFirst(visible).map { segment(String($0), match) } + [NNSegment(name: "__PAGE__")]
        func chain(_ i: Int) -> [Any] {
            let below: [String: Any] = i + 1 < own.count ? ["children": chain(i + 1)] : [:]
            return [own[i].routerState, below] + (i == 0 ? [NSNull(), "refetch"] : [])
        }
        func node(_ i: Int) -> [Any] { // i: index into the host's segments; -1 = the root layout
            let slots: [String: Any] = i + 1 < host.count ? ["children": node(i + 1)] : ["children": ["__DEFAULT__", [String: Any]()] as [Any], slot: chain(0)]
            return [i < 0 ? "" : segment(host[i], match).routerState, slots]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: node(-1), options: [.withoutEscapingSlashes, .sortedKeys]) else { return nil }
        return (slot, host.count + 1, encodeURIComponent(String(decoding: data, as: UTF8.self)))
    }

    /// The not-found page's segments (a route no page matches).
    public static let notFound = NNSegmentPath(segments: [NNSegment(name: "/_not-found"), NNSegment(name: "__PAGE__")])

    /// The URL path of the layout at `depth` (its first `depth` segments, route groups and empty optional catch-alls
    /// left out; `/` for the root layout): the `Next-Url` Next's router sends after a modal route filled a slot of that
    /// layout (`computeChangedPath` stops at the interception segment).
    public func path(upTo depth: Int) -> String {
        let parts = segments.prefix(max(0, depth)).compactMap { s -> String? in
            if s.type != nil { return s.param.flatMap { $0.isEmpty ? nil : $0 } }
            return s.name.isEmpty || s.name.hasPrefix("(") || s.name.hasPrefix("__") ? nil : s.name
        }
        return "/" + parts.joined(separator: "/")
    }

    /// The depth of the first segment that differs from `other`'s (1 = the root layout's child): the segment a
    /// navigation between the two swaps; the layouts above it stay. Nil for the same segments and search.
    public func divergence(from other: NNSegmentPath) -> Int? {
        let n = max(segments.count, other.segments.count)
        for i in 0..<n where i >= segments.count || i >= other.segments.count || segments[i] != other.segments[i] {
            return i + 1
        }
        return search == other.search ? nil : segments.count // the page, with other search params
    }

    /// Next's router state tree for a navigation request (`Next-Router-State-Tree`, as `prepareFlightRouterStateForRequest`
    /// encodes it) with the `refetch` marker on the segment at `depth`: the server renders that segment and its
    /// children, and leaves out the layouts above it, which the app already shows.
    public func routerStateTree(refetchAt depth: Int) -> String {
        func node(_ i: Int) -> [Any] { // i: index into segments; -1 = the root layout
            let segment: Any = i < 0 ? "" : segments[i].routerState
            var children: [String: Any] = [:]
            if i + 1 < segments.count { children["children"] = node(i + 1) }
            var out: [Any] = [segment, children]
            if i + 1 == depth { out.append(NSNull()); out.append("refetch") }
            return out
        }
        let data = (try? JSONSerialization.data(withJSONObject: node(-1), options: [.withoutEscapingSlashes])) ?? Data("[]".utf8)
        return Self.encodeURIComponent(String(decoding: data, as: UTF8.self))
    }

    /// JavaScript's encodeURIComponent.
    static func encodeURIComponent(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")) ?? s
    }
}

public enum NNSegments {
    public static let tag = "nn-segment"

    /// The depth of an `nn-segment` boundary (props `depth`), nil for other nodes.
    static func depth(_ props: NNObject) -> Int? { props["depth"]?.number.map { Int($0) } }

    /// Whether the boundary belongs to the `children` slot (parallel routes' slots are not navigated separately).
    static func isChildrenSlot(_ props: NNObject) -> Bool { (props["slot"]?.string ?? "children") == "children" }

    /// The boundary of the segment at `depth` on the `children` chain of a payload tree (a full payload has it below
    /// the root layout's markup; a partial navigation response starts with it), or nil. With another `slot`: the
    /// boundary of that parallel slot at `depth` (`@modal` of the layout at depth − 1 on the chain).
    public static func marker(in nodes: [NNNode], depth: Int, slot: String = "children") -> NNNode? {
        // a presented route's boundary (NNRoutePresentation): its own (an empty one), else the route's `children`
        // boundary at `depth`, as that boundary (the route's payloads are normal ones)
        if NNRoutePresentation.isSlot(slot) {
            if let own = marker(in: nodes, depth: depth, exactly: slot) { return own }
            guard case .element(let tag, let key, var props, let children)? = marker(in: nodes, depth: depth) else { return nil }
            props["slot"] = .string(slot)
            return .element(tag: tag, key: key, props: props, children: children)
        }
        return marker(in: nodes, depth: depth, exactly: slot)
    }

    private static func marker(in nodes: [NNNode], depth: Int, exactly slot: String) -> NNNode? {
        for node in nodes {
            switch node {
            case .element(let tag, _, let props, let children):
                if tag == Self.tag, let d = Self.depth(props) {
                    if d == depth, (props["slot"]?.string ?? "children") == slot { return node }
                    guard isChildrenSlot(props), d < depth else { continue }
                }
                if let found = marker(in: children, depth: depth, exactly: slot) { return found }
            case .client(_, _, _, let children):
                if let found = marker(in: children, depth: depth, exactly: slot) { return found }
            case .suspense(let fallback, let children):
                if let found = marker(in: children, depth: depth, exactly: slot) ?? marker(in: fallback, depth: depth, exactly: slot) { return found }
            default:
                continue
            }
        }
        return nil
    }

    /// Whether a boundary is an intercepting route's segment (`(.)photos`, `(..)users`, `(...)x`, or a dynamic one:
    /// `di(.)`, `ci(..)`…): a slot showing one was filled by a soft navigation.
    public static func isInterception(_ props: NNObject) -> Bool {
        if let type = props["type"]?.string, type.hasPrefix("di(") || type.hasPrefix("ci(") { return true }
        guard let name = props["segment"]?.string else { return false }
        return name.hasPrefix("(.)") || name.hasPrefix("(..)") || name.hasPrefix("(...)")
    }

    /// Whether `payload`'s boundary of `slot` at `depth` shows an intercepting route (a modal route's content), not the
    /// slot's default or a slot page: what a modal route's entry needs from an answer (NNRouteSheets.showsInterception's
    /// twin for payload trees). The server's full page of the URL has none.
    public static func showsInterception(_ payload: NNRoutePayload, depth: Int, slot: String) -> Bool {
        let ends = { (p: NNObject) in p["segment"]?.string == "__PAGE__" || p["segment"]?.string == "__DEFAULT__" }
        func walk(_ nodes: [NNNode]) -> Bool {
            nodes.contains { node in
                switch node {
                case .element(let tag, _, let props, let children):
                    if tag == Self.tag {
                        if isInterception(props) { return true }
                        if !isChildrenSlot(props) || ends(props) { return false }
                    }
                    return walk(children)
                case .client(_, _, _, let children): return walk(children)
                case .suspense(let fallback, let children): return walk(children) || walk(fallback)
                default: return false
                }
            }
        }
        guard case .element(_, _, let props, let children)? = marker(in: payload.tree, depth: depth, slot: slot), !ends(props) else { return false }
        return walk(children)
    }

    /// The params of the dynamic segments the parallel slots other than `children` show (their whole subtrees), as Next's
    /// getSelectedParams (compute-changed-path.js) walks every slot of the router state for useParams(): a catch-all's
    /// value (type `c` / `oc`) split at `/`, an empty value skipped. The `children` chain's params are the route
    /// table's (NNRouter.navigationState); these go over them, as later slots do in Next's walk.
    public static func slotParams(in nodes: [NNNode]) -> [String: Any] {
        var out: [String: Any] = [:]
        func walk(_ nodes: [NNNode], _ inSlot: Bool) {
            for node in nodes {
                switch node {
                case .element(let tag, _, let props, let children):
                    var inSlot = inSlot
                    if tag == Self.tag {
                        inSlot = inSlot || !isChildrenSlot(props)
                        if inSlot, let type = props["type"]?.string, let name = props["segment"]?.string,
                           let value = props["param"]?.string, !value.isEmpty {
                            out[name] = type == "c" || type == "oc" ? value.split(separator: "/", omittingEmptySubsequences: false).map(String.init) : value
                        }
                    }
                    walk(children, inSlot)
                case .client(_, _, _, let children), .suspense(_, let children): walk(children, inSlot)
                default: continue
                }
            }
        }
        walk(nodes, false)
        return out
    }

    /// The parallel slots (not `children`) a payload tree renders above `depth` on its `children` chain: their names,
    /// depths and boundaries (a navigation keeps or swaps them).
    public static func slots(in nodes: [NNNode], above depth: Int = .max) -> [(slot: String, depth: Int, node: NNNode)] {
        var out: [(String, Int, NNNode)] = []
        func walk(_ nodes: [NNNode]) {
            for node in nodes {
                switch node {
                case .element(let tag, _, let props, let children):
                    if tag == Self.tag, let d = Self.depth(props) {
                        if !isChildrenSlot(props) { if d <= depth { out.append((props["slot"]?.string ?? "", d, node)) }; continue }
                        guard d < depth else { continue }
                    }
                    walk(children)
                case .client(_, _, _, let children): walk(children)
                case .suspense(let fallback, let children): walk(children); walk(fallback)
                default: continue
                }
            }
        }
        walk(nodes)
        return out
    }

    /// Next's router on a soft navigation (`reuseActiveSegmentInDefaultSlot`): a slot boundary the new tree has no page
    /// for (`__DEFAULT__`, `children` included: a page only another slot has) shows what `old` shows there (the same
    /// slot at the same depth, under the same segments) unless that is a default too. Hard navigations show the defaults.
    /// A segment-only tree's boundaries count from its top segment, as if the `children` chain led to it. The same
    /// array when nothing is kept.
    public static func keepingDefaults(_ nodes: [NNNode], from old: [NNNode]) -> [NNNode] {
        func start(_ tree: [NNNode]) -> (key: String, above: [Int: String]) {
            guard let top = topDepth(tree), top > 1 else { return ("", [:]) }
            return ((1..<top).map { "/children@\($0)" }.joined(), [:])
        }
        func name(_ props: NNObject) -> String { (props["segment"]?.string ?? "") + "|" + (props["param"]?.string ?? "") }
        var shown: [String: (node: NNNode, above: [Int: String])] = [:]
        func index(_ nodes: [NNNode], _ key: String, _ above: [Int: String]) {
            for node in nodes {
                switch node {
                case .element(let tag, _, let props, let children):
                    guard tag == Self.tag, let d = depth(props) else { index(children, key, above); continue }
                    let k = key + "/" + (props["slot"]?.string ?? "children") + "@\(d)"
                    if props["segment"]?.string != "__DEFAULT__" { shown[k] = (node, above) }
                    var below = above
                    if isChildrenSlot(props) { below[d] = name(props) }
                    index(children, k, below)
                case .client(_, _, let props, let c):
                    index(c, key, above)
                    for case .nodes(let n) in props.values { index(n, key, above) } // (a 'use client' layout's slots)
                case .suspense(let f, let c): index(c, key, above); index(f, key, above)
                default: continue
                }
            }
        }
        let o = start(old)
        index(old, o.key, o.above)
        guard !shown.isEmpty else { return nodes }
        // nil: nothing below was kept (the subtree stays as it is, never copied)
        func rewrite(_ nodes: [NNNode], _ key: String, _ above: [Int: String]) -> [NNNode]? {
            var out: [NNNode]?
            for (i, node) in nodes.enumerated() {
                var replaced: NNNode?
                switch node {
                case .element(let tag, let k, let props, let children):
                    guard tag == Self.tag, let d = depth(props) else {
                        replaced = rewrite(children, key, above).map { .element(tag: tag, key: k, props: props, children: $0) }
                        break
                    }
                    let path = key + "/" + (props["slot"]?.string ?? "children") + "@\(d)"
                    if props["segment"]?.string == "__DEFAULT__", let kept = shown[path],
                       kept.above.allSatisfy({ above[$0.key] == nil || above[$0.key] == $0.value }) {
                        replaced = kept.node
                        break
                    }
                    var below = above
                    if isChildrenSlot(props) { below[d] = name(props) }
                    replaced = rewrite(children, path, below).map { .element(tag: tag, key: k, props: props, children: $0) }
                case .client(let ref, let k, let props, let children):
                    // (a 'use client' layout's slots other than children are its props: FlightTreeBuilder clientSegment)
                    var kept: NNObject?
                    for (name, value) in props {
                        guard case .nodes(let n) = value, let r = rewrite(n, key, above) else { continue }
                        if kept == nil { kept = props }
                        kept![name] = .nodes(r)
                    }
                    let c = rewrite(children, key, above)
                    if c != nil || kept != nil { replaced = .client(ref, key: k, props: kept ?? props, children: c ?? children) }
                case .suspense(let f, let children):
                    let c = rewrite(children, key, above), fb = rewrite(f, key, above)
                    if c != nil || fb != nil { replaced = .suspense(fallback: fb ?? f, children: c ?? children) }
                default:
                    break
                }
                if let replaced {
                    if out == nil { out = nodes }
                    out![i] = replaced
                }
            }
            return out
        }
        let n = start(nodes)
        return rewrite(nodes, n.key, n.above) ?? nodes
    }

    /// The segments a payload renders, from its boundaries down the `children` chain (empty for payloads without them).
    public static func path(of nodes: [NNNode]) -> [NNSegment] {
        var out: [NNSegment] = []
        var depth = 1
        while let node = marker(in: nodes, depth: depth), case .element(_, _, let props, _) = node {
            out.append(NNSegment(props: props) ?? NNSegment(name: ""))
            depth += 1
        }
        return out
    }

    /// Rows still pending in `nodes` (Suspense children and fallbacks included), and the promises a client component
    /// gets whose row has not come (`pendingPromises`).
    /// What a tree shows now: its nodes outside every Suspense boundary that still waits (such a boundary shows its
    /// fallback, a placeholder: counted as nothing). Android NNStreamSnapshots.shownCount (lockstep).
    public static func shownCount(_ nodes: [NNNode]) -> Int {
        nodes.reduce(0) { n, node in
            switch node {
            case .text, .lazyRows: return n + 1
            case .element(_, _, _, let c), .client(_, _, _, let c): return n + 1 + shownCount(c)
            case .suspense(_, let c): return n + (hasPendingOutsideSuspense(c) ? 0 : shownCount(c))
            default: return n
            }
        }
    }

    /// Whether a stream snapshot replaces `current` (a loading state, a static shell with holes from the bundle or a
    /// prefetch): it leaves fewer holes, or it shows more. The second: a shell's hole the answer fills with content that
    /// has a boundary of its own still waiting (one hole for one: a static shell that is all one `<Suspense>`, a
    /// skeleton whose dynamic content streams its slow part later) shows as it streams, as in the browser, not once
    /// complete (skew-lab-decisions fix, ppr-partial-hydration). Android NNStreamSnapshots.fillsMore (lockstep).
    public static func fillsMore(_ snapshot: [NNNode], than current: [NNNode]) -> Bool {
        pendingCount(snapshot) < pendingCount(current) || shownCount(snapshot) > shownCount(current)
    }

    /// Whether a pending row would leave a hole outside every Suspense boundary (rendered, it would show nothing).
    public static func hasPendingOutsideSuspense(_ nodes: [NNNode]) -> Bool {
        nodes.contains { node in
            switch node {
            case .pending: return true
            case .element(_, _, _, let c), .client(_, _, _, let c): return hasPendingOutsideSuspense(c)
            case .suspense(let fallback, _): return hasPendingOutsideSuspense(fallback)
            default: return false
            }
        }
    }

    public static func pendingCount(_ nodes: [NNNode]) -> Int {
        nodes.reduce(0) { n, node in
            switch node {
            case .pending: return n + 1
            case .element(_, _, _, let c): return n + pendingCount(c)
            case .client(_, _, let props, let c): return n + pendingCount(c) + pendingPromises(props)
            case .suspense(let fallback, let c): return n + pendingCount(c) + pendingCount(fallback)
            default: return n
            }
        }
    }

    /// Pending `$@` promises in a client component's props (`{"$nnPromise": row, "status": "pending"}`, at any depth
    /// of its plain values): holes as pending rows are. A static shell's dynamic promise is one (a cacheComponents
    /// prefetch of a page whose layout passes its `cookies()` data unawaited to a client provider: Next never sends
    /// that row in the shell, the navigation's request does); counted, the shell is not taken as the page's complete
    /// content. Allocation-free (the entries, not `values`' copies): ~17 µs more than the nodes-only count on the Shop's
    /// home page, 480 client components (report §3). Android: NNStreamSnapshots.pendingPromises (lockstep).
    static func pendingPromises(_ o: NNObject) -> Int {
        var marker = false, pending = false
        for e in o.entries {
            if e.key == "$nnPromise" { marker = true } else if e.key == "status", case .string("pending") = e.value { pending = true }
        }
        if marker && pending { return 1 }
        var n = 0
        for e in o.entries { n += pendingPromises(e.value) }
        return n
    }

    static func pendingPromises(_ value: NNValue) -> Int {
        switch value {
        case .object(let o): return pendingPromises(o)
        case .array(let items): var n = 0; for item in items { n += pendingPromises(item) }; return n
        default: return 0
        }
    }

    /// The depth of a segment-only payload: a navigation response starts with the boundary of the segment the request
    /// refetched (the server leaves out the layouts above it). Nil for a whole route's payload, also when the root
    /// layout itself is below a segment (no app/layout: `app/[locale]/layout.tsx`, `app/(shop)/layout.tsx`), where the
    /// payload starts with that segment's boundary and the `<html>` it renders.
    public static func topDepth(_ nodes: [NNNode]) -> Int? {
        guard case .element(tag, _, let props, let children)? = firstNode(nodes), isChildrenSlot(props),
              !startsDocument(children) else { return nil }
        return depth(props)
    }

    private static func firstNode(_ nodes: [NNNode]) -> NNNode? {
        nodes.first { if case .text(let t) = $0 { return !t.allSatisfy(\.isWhitespace) }; return true }
    }

    /// Whether the first element below boundaries, client components and Suspense is `<html>` (the root layout's).
    private static func startsDocument(_ nodes: [NNNode]) -> Bool {
        switch firstNode(nodes) {
        case .element("html", _, _, _)?: return true
        case .element(tag, _, _, let children)?, .client(_, _, _, let children)?, .suspense(_, let children)?: return startsDocument(children)
        default: return false
        }
    }

    /// What a payload shows at `depth`: the segment's boundary, or the whole tree for depth 0 or a whole route's payload
    /// without one (another root layout, a tree without boundaries). Nil when a segment-only payload has nothing for
    /// `depth` (it starts deeper, or elsewhere): it cannot fill that segment.
    /// In another `slot`, only that slot's boundary (never the whole tree: its `children` chain is the host's
    /// `__DEFAULT__`, the page under the slot).
    public static func content(_ payload: NNRoutePayload, depth: Int, slot: String = "children") -> [NNNode]? {
        guard slot == "children" else { return marker(in: payload.tree, depth: depth, slot: slot).map { [$0] } }
        guard depth > 0 else { return topDepth(payload.tree) == nil ? payload.tree : nil }
        if let node = marker(in: payload.tree, depth: depth) { return [node] }
        return topDepth(payload.tree) == nil ? payload.tree : nil
    }

    /// Where a navigation request starts when `payload` (what shows at once: a prefetch, the page shown) already holds
    /// the segments from `depth` down to it: the first segment whose own content (without the segment below it) has a
    /// pending row, at most the page (`page`, its depth). Next's router asks only for what its cache lacks (the
    /// `refetch` marker on the top-most segment without data, render-tree.js createDynamicRequestTree): the server
    /// leaves out the static layouts a prefetch brought. Nil when that is `depth` itself. Android NNRoutes.refetchDepth.
    public static func refetchDepth(_ payload: NNRoutePayload, from depth: Int, page: Int) -> Int? {
        guard !payload.isFallback, depth > 0 else { return nil }
        var d = depth
        while d < page, let node = marker(in: payload.tree, depth: d) {
            // (not into a boundary with a user template.tsx: only the layout above renders it)
            guard let next = marker(in: [node], depth: d + 1), pendingCount([node]) == pendingCount([next]), !hasTemplate(next) else { break }
            d += 1
        }
        return d > depth ? d : nil
    }

    /// Whether the segments of `tree` above `depth` (the root layout 0) have no parallel slot beside `children`: a request
    /// tree of their `children` chain (`NNSegmentPath.routerStateTree`) then names every slot the server would otherwise
    /// render anew (NNPrefetcher's runtime prefetch from a segment down). Android NNPrefetchProtocol.onChildrenChain.
    public static func onChildrenChain(_ tree: NNRouteTree, above depth: Int) -> Bool {
        var node = tree
        for _ in 0..<depth {
            guard node.slots.count == 1, let child = node.slots.first, child.key == "children" else { return false }
            node = child.node
        }
        return true
    }

    /// Whether an answer is the whole route's although the request started at `depth` (a fully static page's prerender).
    static func holdsWhole(_ answer: NNRoutePayload, depth: Int) -> Bool {
        topDepth(answer.tree) == nil && marker(in: answer.tree, depth: depth) != nil
    }

    /// Whether the boundary has a user template.tsx around its content (FlightTreeBuilder's `template` prop).
    static func hasTemplate(_ node: NNNode) -> Bool {
        if case .element(_, _, let props, _) = node { return props["template"] != nil }
        return false
    }

    /// Whether a link to the URL shown (or to the page right below) may ask for its page segment only (`depth`) and lay
    /// the answer over `payload` (`graft`): the page's boundary is there, without a user template.tsx (only the layout
    /// above renders it), and the route has no parallel slot (Next refetches every slot's page then, render-tree.js
    /// isLeafSegment && isSamePageNavigation: natively the whole route is asked). Android NNRoutes.laysPage.
    public static func laysPage(_ payload: NNRoutePayload, depth: Int) -> Bool {
        guard let node = marker(in: payload.tree, depth: depth) else { return false }
        return !hasTemplate(node) && slots(in: payload.tree).isEmpty
    }

    /// The answer of a request that started at `depth` (`refetchDepth`) laid over `base` (what it was asked for): the
    /// answer's content in base's boundary, as the LayoutRouters above render it (FlightTreeBuilder.layoutRouter, which
    /// the answer does not carry; Next's client keeps them in its cache): base's boundary props and loading Suspense
    /// kept, a redirect() followed, notFound() / forbidden() / unauthorized() in the nearest boundary of base with that
    /// fallback, a thrown error in the nearest with an error.tsx (both replace that boundary's content, as
    /// NNScreenController.showClientError); head items of the layouts above kept (NNHeadItem.merge), the answer's route
    /// metadata. Nil when either lacks that boundary (the server answered from elsewhere: a redirect, another root
    /// layout), when no boundary of base catches what the content threw and when the boundary that takes the content has
    /// a user template.tsx: NNRouter.refresh asks for the whole route then. Android NNRoutes.graft.
    /// A whole route's answer that holds that segment is shown as it came: Next answers a fully static page with its
    /// prerender whole, whatever segment the request tree starts at (and its client takes the answer from where it starts).
    /// `boundaries` false (a runtime prefetch's answer, NNPrefetcher.Base): the content laid as it came, its redirect or
    /// error left for the navigation that shows it, as Next caches a prefetch's segments as they are.
    /// `slot`: the parallel slot's boundary at `depth` (a page only a slot has: `NNSegmentPath.slotRequest`), which takes the
    /// answer's segment with its content (the page left showed another one there).
    public static func graft(_ answer: NNRoutePayload, into base: NNRoutePayload, depth: Int, boundaries: Bool = true, slot: String = "children") -> NNRoutePayload? {
        guard case .element(_, _, let asked, let content)? = marker(in: answer.tree, depth: depth, slot: slot) else { return nil }
        if slot == "children" {
            if holdsWhole(answer, depth: depth) { return answer }
            guard topDepth(answer.tree) == depth else { return nil }
        } else {
            guard case .element(tag, _, let top, _)? = firstNode(answer.tree), Self.depth(top) == depth, top["slot"]?.string == slot
            else { return startsDocument(answer.tree) ? answer : nil }
        }
        let slotAt = { (d: Int) in d == depth ? slot : "children" }
        // the nearest boundary of base at `depth` or above whose props give what it shows instead of its content
        func catching(_ shows: (NNObject, Int) -> [NNNode]?) -> (Int, [NNNode])? {
            for d in stride(from: depth, through: 1, by: -1) {
                guard case .element(_, _, let props, _)? = marker(in: base.tree, depth: d, slot: slotAt(d)) else { return nil }
                if let nodes = shows(props, d) { return (d, nodes) }
            }
            return nil
        }
        var at = depth, laid = content, inLoading = true, noindex = false
        if boundaries, let digest = FlightTreeBuilder.routerErrorDigest(in: content) {
            if let redirect = FlightTreeBuilder.redirectNode(digest) { laid = [redirect] } else { // NEXT_HTTP_ERROR_FALLBACK;404|403|401
                let status = String(digest.dropFirst("NEXT_HTTP_ERROR_FALLBACK;".count))
                guard let (d, nodes) = catching({ props, _ in
                    if case .object(let f)? = props["httpFallbacks"], case .nodes(let nodes)? = f[status] { nodes } else { nil }
                }) else { return nil }
                (at, laid, noindex) = (d, nodes, true)
            }
        } else if boundaries, let caught = FlightTreeBuilder.caughtError(in: content) { // (error.tsx: outside the loading Suspense)
            let digest: String? = if case .error(_, let d, _) = caught { d } else { nil }
            guard let (d, nodes) = catching({ props, d in
                guard case .object(let ref)? = props["errorComponent"], let id = ref["id"]?.string else { return nil }
                return [.client(NNClientRef(id: id, modulePath: ref["path"]?.string, exportName: ref["export"]?.string ?? "default", builtin: nil), key: nil,
                                props: ["error": .tagged(type: "Error", value: digest ?? ""), "$nnDepth": .number(Double(d - 1))], children: [caught])]
            }) else { return nil }
            (at, laid, inLoading) = (d, nodes, false)
        }
        var replaced = false
        func walk(_ nodes: [NNNode]) -> [NNNode] {
            nodes.map { n in
                if replaced { return n }
                switch n {
                case .element(let tag, let key, var props, let children):
                    if tag == Self.tag, let d = Self.depth(props) {
                        if d == at, (props["slot"]?.string ?? "children") == slotAt(at) {
                            if slot != "children", at == depth { for k in ["segment", "param", "type"] { props[k] = asked[k] } }
                            guard props["template"] == nil else { return n } // (only the layout above renders its template.tsx)
                            replaced = true
                            if inLoading, children.count == 1, case .suspense(let loading, _) = children[0] { // (loading.tsx: outside the content)
                                return .element(tag: tag, key: key, props: props, children: [.suspense(fallback: loading, children: laid)])
                            }
                            return .element(tag: tag, key: key, props: props, children: laid)
                        }
                        guard isChildrenSlot(props), d < at else { return n }
                    }
                    return .element(tag: tag, key: key, props: props, children: walk(children))
                case .client(let ref, let key, let props, let children): return .client(ref, key: key, props: props, children: walk(children))
                case .suspense(let fallback, let children): return .suspense(fallback: fallback, children: walk(children))
                default: return n
                }
            }
        }
        var out = base
        out.tree = walk(base.tree)
        guard replaced else { return nil }
        out.metadata = answer.metadata
        out.head = NNHeadItem.merge(base.head, answer.head, depth: depth)
        if noindex { out.head.append(.robotsNoindex) } // (Next's boundary renders it with the fallback)
        out.resources.css = base.resources.css + answer.resources.css.filter { !base.resources.css.contains($0) }
        out.clientModules = base.clientModules + answer.clientModules.filter { !base.clientModules.contains($0) }
        out.isComplete = answer.isComplete
        out.isPartial = answer.isPartial
        out.kind = answer.kind
        out.dynamicStaleTime = answer.dynamicStaleTime // (a live answer: its own stale time, not the prefetch's)
        out.fromNavigationCache = false
        return out
    }

    /// What `payload` shows from the segment at `depth` down, over `base`'s layouts (a prefetch that starts there).
    static func relay(_ payload: NNRoutePayload, into base: NNRoutePayload, depth: Int) -> NNRoutePayload? {
        guard let node = marker(in: payload.tree, depth: depth) else { return nil }
        var part = payload
        part.tree = [node]
        return graft(part, into: base, depth: depth, boundaries: false)
    }

    /// The attribute of an error page's "Try again" (`errorPayload`): a tap on it retries the page in place
    /// (NNRouter.retry), no navigation; "busy" while that request is on its way.
    static let retryAttribute = "data-nn-retry"

    /// A page that could not be loaded (SPEC §4.1; one design on both twins, Android NNRoutes.errorPayload): centred in
    /// the system font and the app's colours (its layouts' styles; the app's own font may not have loaded, and alone it
    /// was the initial serif), "Could not load <route>", why
    /// (`message`), and a "Try again" button (`retry`: the element NNRouter.retry answers, `retryAttribute`;
    /// `retrying`: that request is on its way, the button dimmed and "busy"). With `shell` (the route's loading state,
    /// a page whose layouts it shares: NNRouteTable.errorShell), in its layouts where the segment at `depth` goes, `top`
    /// CSS px below the top (the status bar of an edge-to-edge page: `viewportFit: 'cover'`).
    /// `colors` (the router's: NNSplash.errorColors): a page without the app's layouts follows the appearance
    /// (`color-scheme: light dark`) in the splash's colours, never white in dark mode or on a dark splash (Android: the same).
    static func errorPayload(route: String, message: String, shell: NNRoutePayload? = nil, depth: Int = 0, top: Double = 0,
                             retry: Bool = true, retrying: Bool = false, colors: (background: String?, color: String)? = nil) -> NNRoutePayload {
        func style(_ pairs: KeyValuePairs<String, Any>) -> NNValue {
            var o = NNObject()
            for (k, v) in pairs { o[k] = (v as? String).map(NNValue.string) ?? .number((v as? Double) ?? Double(v as? Int ?? 0)) }
            return .object(o)
        }
        var lines: [NNNode] = [
            .element(tag: "p", key: nil, props: ["style": style(["margin": "0", "fontSize": 17, "fontWeight": 600, "lineHeight": 1.35])],
                     children: [.text("Could not load \(route)")]),
            .element(tag: "p", key: nil, props: ["style": style(["margin": "8px 0 0", "maxWidth": "34em", "fontSize": 15, "lineHeight": 1.4, "opacity": 0.65])],
                     children: [.text(message)]),
        ]
        if retry {
            let button: NNObject = ["href": .string(route), "replace": .bool(true), "role": .string("button"), retryAttribute: .string(retrying ? "busy" : ""),
                                    "style": style(["display": "inline-block", "marginTop": "20px", "padding": "10px 22px", "border": "1px solid currentColor",
                                                    "borderRadius": "999px", "color": "inherit", "textDecoration": "none", "fontSize": 15, "fontWeight": 600,
                                                    "opacity": retrying ? 0.4 : 1.0])]
            lines.append(.element(tag: "a", key: nil, props: button, children: [.text("Try again")]))
        }
        let pad = top + 24
        let blockStyle = style(["display": "flex", "flexDirection": "column", "alignItems": "center", "justifyContent": "center", "textAlign": "center", "fontFamily": "system-ui",
                                "boxSizing": "border-box", "minHeight": "60vh",
                                "padding": "\(pad == pad.rounded() ? String(Int(pad)) : String(pad))px 24px 24px"])
        let block: NNNode = .element(tag: "div", key: nil, props: ["data-nn-error": .string(route), "style": blockStyle], children: lines)
        // the root alone, without the app's layouts: with `colors` (the router's), a document of its own whose root has
        // them (html > body > the block): the root's background is the canvas's, the whole screen (CSS Backgrounds 3
        // §2.11.2), and its color-scheme the canvas's in dark mode without one (a block's own background left the canvas
        // white around it)
        var aloneBlock = block
        if let colors {
            var o: NNObject = ["colorScheme": .string("light dark"), "color": .string(colors.color)]
            if let bg = colors.background { o["backgroundColor"] = .string(bg) }
            aloneBlock = .element(tag: "html", key: nil, props: ["style": .object(o)],
                                  children: [.element(tag: "body", key: nil, props: [:], children: [block])])
        }
        let alone = NNRoutePayload(kind: .unknown, buildId: nil, canonicalUrl: nil, tree: [aloneBlock], metadata: NNRouteMetadata(),
                                   resources: NNRouteResources(), clientModules: [], isComplete: true)
        guard let shell else { return alone }
        var replaced = false
        func walk(_ nodes: [NNNode]) -> [NNNode] {
            nodes.map { n in
                if replaced { return n }
                switch n {
                case .element(let tag, let key, let props, let children):
                    if tag == Self.tag, let d = Self.depth(props) {
                        if d == depth, isChildrenSlot(props) { replaced = true; return .element(tag: tag, key: key, props: props, children: [block]) }
                        guard isChildrenSlot(props), d < depth else { return n }
                    }
                    return .element(tag: tag, key: key, props: props, children: walk(children))
                case .client(let ref, let key, let props, let children): return .client(ref, key: key, props: props, children: walk(children))
                case .suspense(let fallback, let children): return .suspense(fallback: fallback, children: walk(children))
                default: return n
                }
            }
        }
        var out = shell
        out.tree = walk(shell.tree)
        guard replaced else { return alone }
        out.isComplete = true
        return out
    }

    /// The layouts of a complete page down to the one at `depth` (the root layout 0), as the static response of that
    /// layout's segment would hold them: the slot below left out, no head (a page's). Nil when the tree does not show
    /// exactly what such a response would: parallel slots, a template.tsx or a Suspense right in the boundary (a
    /// loading.tsx, which that response carries). Android NNRoutes.layoutPart.
    public static func layoutPart(_ payload: NNRoutePayload, depth: Int) -> NNRoutePayload? {
        guard slots(in: payload.tree).isEmpty, let below = marker(in: payload.tree, depth: depth + 1), !hasTemplate(below),
              case .element(_, _, _, let content) = below, pendingCount(payload.tree) == 0,
              !content.contains(where: { if case .suspense = $0 { true } else { false } }) else { return nil }
        func walk(_ nodes: [NNNode]) -> [NNNode] {
            nodes.map { node in
                switch node {
                case .element(let tag, let key, var props, let children):
                    guard tag == Self.tag, isChildrenSlot(props), Self.depth(props) == depth + 1 else {
                        return .element(tag: tag, key: key, props: props, children: walk(children))
                    }
                    for name in ["segment", "param", "type"] { props[name] = nil }
                    return .element(tag: tag, key: key, props: props, children: [.pending(chunk: "slot:children")])
                case .client(let ref, let key, let props, let children): return .client(ref, key: key, props: props, children: walk(children))
                case .suspense(let fallback, let children): return .suspense(fallback: fallback, children: walk(children))
                default: return node
                }
            }
        }
        var out = payload
        out.kind = .segmentPrefetch
        out.tree = walk(payload.tree)
        out.head = []
        out.metadata = NNRouteMetadata()
        out.routeTree = nil
        out.isPartial = false
        out.shellVaryParams = nil
        out.shellBoundary = nil
        return out
    }

    /// Next sends a layout's loading boundary with that layout, outside the refetched child.
    /// Keep only the fallback of the child slot. A template or a nested Suspense in the old page
    /// cannot supply the incoming page's boundary.
    static func retainedLoading(in layout: NNRoutePayload, at depth: Int) -> [NNNode]? {
        guard depth > 0, (topDepth(layout.tree) ?? 0) < depth,
              case .element(_, _, let props, let children)? = marker(in: layout.tree, depth: depth, exactly: "children"),
              props["template"] == nil, children.count == 1, case .suspense(let fallback, _) = children[0],
              !fallback.isEmpty, !hasPendingOutsideSuspense(fallback) else { return nil }
        return fallback
    }

    /// The answer owns the new segment's key, params and content. Never borrow the old page itself.
    static func covering(_ answer: NNRoutePayload, at depth: Int, with fallback: [NNNode]) -> NNRoutePayload {
        guard answer.tree.count == 1, topDepth(answer.tree) == depth,
              case .element(let tag, let key, let props, let children) = answer.tree[0],
              hasPendingOutsideSuspense(children) else { return answer }
        var result = answer
        result.tree[0] = .element(tag: tag, key: key, props: props, children: [.suspense(fallback: fallback, children: children)])
        return result
    }

    /// A whole route's payload of another URL of the same path (another query: the same layouts) as this URL's loading
    /// state: the loading.tsx boundary of the segment at `depth` (the Suspense the segment one level deeper sits in)
    /// with its content pending, as `Flight.parseLoadingState` cuts at parse time (Next reuses the segments a same-path
    /// entry cached and shows the loading state in the page's place: search params aliasing). Nil when that segment has
    /// no loading boundary in `payload`. Android NNRoutes.loadingState.
    public static func loadingState(_ payload: NNRoutePayload, depth: Int) -> NNRoutePayload? {
        var cut = false
        func boundary(_ nodes: [NNNode]) -> [NNNode] { // the loading Suspense, inside the segment's template
            nodes.map { node in
                switch node {
                case .suspense(let fallback, _): cut = true; return .suspense(fallback: fallback, children: [.pending(chunk: "slot:children")])
                case .element(let tag, let key, let props, let children) where tag != "nn-segment": return .element(tag: tag, key: key, props: props, children: boundary(children))
                case .client(let ref, let key, let props, let children): return .client(ref, key: key, props: props, children: boundary(children))
                default: return node
                }
            }
        }
        func walk(_ nodes: [NNNode]) -> [NNNode] {
            nodes.map { node in
                switch node {
                case .element(let tag, let key, let props, let children):
                    if tag == "nn-segment", isChildrenSlot(props), let d = Self.depth(props), d > depth {
                        return d == depth + 1 ? .element(tag: tag, key: key, props: props, children: boundary(children)) : node
                    }
                    return .element(tag: tag, key: key, props: props, children: walk(children))
                case .client(let ref, let key, let props, let children): return .client(ref, key: key, props: props, children: walk(children))
                case .suspense(let fallback, let children): return .suspense(fallback: fallback, children: walk(children))
                default: return node
                }
            }
        }
        var out = payload
        out.tree = walk(payload.tree)
        guard cut else { return nil }
        out.isComplete = false
        return out
    }
}

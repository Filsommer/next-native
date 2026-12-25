// SHARED CONTRACT — owned by the lead. Implementation agents must not change this file's
// public shape without updating Foundation-only so it compiles on macOS
// test harnesses as well as iOS.
//
// The normalized tree produced by the Flight parser + Next tree builder (port of
// docs/research/flight-parser-reference.ts `NNode`) and consumed by the native renderer.

import Foundation

/// A prop value decoded from Flight model JSON. `$`-encodings are revived:
/// `$undefined` → `.undefined`, `$D…` → `.tagged("Date", iso)`, `$n…` → `.tagged("BigInt", digits)`,
/// `$Infinity`/`$-Infinity`/`$NaN`/`$-0` → `.tagged("Number", "Infinity" | …)`, `$S…` → `.tagged("Symbol", name)`,
/// server references (`$h`/`$F`) → `.tagged("ServerAction", id)`, Map/Set → `.tagged("Map"|"Set", json)`.
/// React elements found in a non-`children` prop are already converted to `.nodes`.
/// Only the cases that hold other values (or two strings) are `indirect`: an indirect case's payload is a heap box of its
/// own, and a box per string, number and boolean was most of the "closure contexts" of a big page (one or more per
/// element: ios-heap-per-box); inline they make the value 24 bytes instead of 8.
public enum NNValue: Sendable, Equatable {
    case null
    case undefined
    case bool(Bool)
    case number(Double)
    case string(String)
    indirect case array([NNValue])
    /// Members in JavaScript's order (`NNOrderedMap`): `Object.keys` of the server's object, launch after launch.
    indirect case object(NNObject)
    indirect case nodes([NNNode])
    indirect case tagged(type: String, value: String)

    public var string: String? { if case .string(let s) = self { return s }; return nil }
    public var number: Double? { if case .number(let n) = self { return n }; return nil }
    public var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    public var object: NNObject? { if case .object(let o) = self { return o }; return nil }
    public var array: [NNValue]? { if case .array(let a) = self { return a }; return nil }
}

/// A reference to a client module (Flight `I` row) resolved through the build's module map.
public struct NNClientRef: Sendable, Hashable {
    /// Flight id exactly as it appears in the payload: numeric string in prod (`"17272"`),
    /// `"[project]/app/x.tsx [app-client] (ecmascript)"` in dev.
    public var id: String
    /// Client-reference-manifest key, e.g. `"[project]/app/components/camera-card.tsx"`; nil if unknown.
    public var modulePath: String?
    /// Export name: `"default"`, a named export, `""` (CJS default interop) or `"*"` (namespace).
    public var exportName: String
    /// Set for Next built-ins the native renderer implements itself:
    /// `"next/image"`, `"next/link"`, `"next/form"`, `"next/script"`. nil for user client components.
    public var builtin: String?

    public init(id: String, modulePath: String?, exportName: String, builtin: String?) {
        self.id = id; self.modulePath = modulePath; self.exportName = exportName; self.builtin = builtin
    }
}

public indirect enum NNNode: Sendable, Equatable {
    /// Host element (`div`, `main`, `h1`, `a`, `img`, `code`, …). `props` excludes `children`.
    case element(tag: String, key: String?, props: NNObject, children: [NNNode])
    case text(String)
    /// A client component instance. `children` are the server-rendered children (may contain
    /// nested `.client` nodes). `props` excludes `children`.
    case client(NNClientRef, key: String?, props: NNObject, children: [NNNode])
    case suspense(fallback: [NNNode], children: [NNNode])
    /// A lazy/streamed row that has not arrived yet (render nothing / fallback).
    case pending(chunk: String)
    case error(chunk: String, digest: String?, message: String?)
    case redirect(url: String, mode: String, status: Int)
    /// The rows of a long list, still unparsed Flight data (`NNLazyRows`): a renderer parses a row when it shows it.
    /// Always the only child of its element; `NNLazyRows.nodes` are the children an eager parse gives.
    case lazyRows(NNLazyRows)
}

public struct NNRouteMetadata: Sendable, Equatable {
    public var title: String?
    public var description: String?
    public var viewport: String?
    public var icons: [String] = []
    public var other: [String: String] = [:]
    public init() {}
}

/// An element of the document's head, or one Chrome keeps in <body> without showing it (metadata streamed after the
/// shell, an inline <script> / <style>): inert, never a view, what `document.head` / `document.title` / head queries read
/// (SPEC §4.2, "The document head"). `node` is `.element(tag, nil, HTML attributes as strings, [.text])`.
public struct NNHeadItem: Sendable, Equatable {
    public var node: NNNode
    public var inBody: Bool
    /// The route segment that rendered it (the root layout's is 0); -1: the route's metadata, replaced per navigation.
    public var depth: Int
    public init(node: NNNode, inBody: Bool, depth: Int) { self.node = node; self.inBody = inBody; self.depth = depth }

    /// A page's head after a navigation that replaced the segments from `depth` down: the elements of the layouts it
    /// kept, then the payload's (its route metadata and the new segments' elements).
    public static func merge(_ kept: [NNHeadItem], _ payload: [NNHeadItem], depth: Int) -> [NNHeadItem] {
        kept.filter { $0.depth >= 0 && $0.depth < depth } + payload.filter { $0.depth < 0 || $0.depth >= depth }
    }

    /// `<meta name="robots" content="noindex">`: what Next's HTTPAccessFallbackBoundary renders with a not-found /
    /// forbidden / unauthorized fallback (React hoists it into the head); gone with the route.
    public static let robotsNoindex = NNHeadItem(node: .element(tag: "meta", key: nil, props: ["name": .string("robots"), "content": .string("noindex")], children: []),
                                                  inBody: false, depth: -1)

    /// A route's elements after a client navigation: React renders its metadata into the head (Next streams it into
    /// <body> only in a page's HTML).
    public static func hoistingMetadata(_ items: [NNHeadItem]) -> [NNHeadItem] {
        items.map { var item = $0; if item.depth < 0 { item.inBody = false }; return item }
    }
}

extension NNHeadItem {
    var tag: String { if case .element(let tag, _, _, _) = node { tag } else { "" } }
    var text: String { if case .element(_, _, _, let c) = node, case .text(let t)? = c.first { t } else { "" } }

    /// `{tag, attrs, order, text}`: what `document.head` and the test hooks' DOM dump read (one twin's JSON is the other's;
    /// `order`: the attributes' order, which JSON objects do not keep).
    var plain: [String: Any] {
        guard case .element(let tag, _, let props, _) = node else { return [:] }
        var attrs: [String: String] = [:], order: [String] = []
        for (k, v) in props { if let s = v.string { attrs[k] = s; order.append(k) } }
        return ["tag": tag, "attrs": attrs, "order": order, "text": text]
    }

    /// Whether the page holds scripts its document runs (islands.js `__nnBoot`): an inline classic `<script>` (the docs'
    /// theme script; no src, a JavaScript type) or a next/script beforeInteractive one. A page without islands starts JS
    /// for them (NNIslandsRuntime didMount); JSON-LD and Next's chunk scripts (src) do not. Android's twin.
    static func runsScripts(_ items: [NNHeadItem]) -> Bool {
        items.contains { item in
            // The same boot reads server styles, even on a page without client islands.
            if case .element("style", _, let p, _) = item.node {
                let type = (p["type"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                return (type.isEmpty || type == "text/css") && !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            guard case .element("script", _, let p, _) = item.node else { return false }
            if let strategy = p["data-nscript"] { return strategy.string == "beforeInteractive" } // (others: islands)
            let type = (p["type"]?.string ?? "").trimmingCharacters(in: .whitespaces).lowercased()
            return p["src"] == nil && p["nomodule"] == nil && !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && (type.isEmpty || type.contains("javascript") || type.contains("ecmascript"))
        }
    }

    /// React's flushStylesInPreamble groups inline stylesheet resources by precedence.
    /// Keep the individual depth and href through segment swaps, group only for DOM reads.
    static func forDocument(_ items: [NNHeadItem]) -> [NNHeadItem] {
        var result: [NNHeadItem] = [], groups: [String: Int] = [:]
        for item in items {
            guard !item.inBody, case .element("style", _, let attrs, _) = item.node,
                  let precedence = attrs["data-precedence"]?.string, let href = attrs["data-href"]?.string else {
                result.append(item)
                continue
            }
            guard let index = groups[precedence], case .element(_, _, var first, _) = result[index].node,
                  let urls = first["data-href"]?.string else {
                groups[precedence] = result.count
                result.append(item)
                continue
            }
            if urls.split(separator: " ").contains(Substring(href)) { continue }
            first["data-href"] = .string(urls + " " + href)
            let css = result[index].text + item.text
            result[index].node = .element(tag: "style", key: nil, props: first, children: [.text(css)])
        }
        return result
    }

    /// The page's head and inert <body> elements as `{"head": [plain], "body": [plain]}` (formOp "head").
    static func json(_ items: [NNHeadItem]) -> [String: Any] {
        ["head": forDocument(items).filter { !$0.inBody }.map(\.plain), "body": items.filter(\.inBody).map(\.plain)]
    }

    /// `document.title = text`, as Chrome's setter: the document's first <title> (head first, then <body>) gets the
    /// text, or a new one is added at the head's end.
    static func settingTitle(_ text: String, in items: [NNHeadItem]) -> [NNHeadItem] {
        var items = items
        let title = NNHeadItem(node: .element(tag: "title", key: nil, props: [:], children: text.isEmpty ? [] : [.text(text)]), inBody: false, depth: -1)
        let order = items.indices.filter { !items[$0].inBody } + items.indices.filter { items[$0].inBody }
        if let i = order.first(where: { items[$0].tag == "title" }) {
            items[i].node = .element(tag: "title", key: nil, props: { if case .element(_, _, let p, _) = items[i].node { p } else { [:] } }(),
                                     children: title.text.isEmpty ? [] : [.text(text)])
        } else {
            items.insert(title, at: items.lastIndex { !$0.inBody }.map { $0 + 1 } ?? 0)
        }
        return items
    }
}

public struct NNRouteResources: Sendable, Equatable {
    /// Stylesheet hrefs in cascade order (`/_next/static/chunks/x.css`).
    public var css: [String] = []
    /// Font hrefs from `:HL` hints (informational; authoritative list is in the style table).
    public var fonts: [String] = []
    public var scripts: [String] = []
    public init() {}
}

/// Result of parsing one route payload (`.rsc` file or `GET /path?_rsc` response).
public struct NNRoutePayload: Sendable, Equatable {
    public enum Kind: String, Sendable { case initial, navigation, segmentPrefetch, treePrefetch, unknown }
    public var kind: Kind
    public var buildId: String?
    /// The `?dpl=` of its asset URLs (`Flight.assetDeployment`): what names the deployment of an app with a
    /// `deploymentId` where no `x-nextjs-deployment-id` comes (a static export's host); Next writes no `buildId` then.
    public var deploymentId: String? = nil
    public var canonicalUrl: String?
    /// Rendered tree: root layout → … → page, Next internals already passed through/dropped.
    /// Usually a single `html` element.
    public var tree: [NNNode]
    public var metadata: NNRouteMetadata
    /// The head's elements (and the inert ones Chrome keeps in <body>), in document order.
    public var head: [NNHeadItem] = []
    public var resources: NNRouteResources
    /// Every client module referenced by the payload (for "is this island in my JS bundle?").
    public var clientModules: [NNClientRef]
    /// False while reachable lazy rows are still pending (streaming); true once nothing reachable is pending.
    public var isComplete: Bool

    // Next 16.4 with Cache Components (SPEC §4.2): what a response says about itself. Nil (false) when it does not.
    /// The leading marker byte of responses the router may cache (runtime prefetches, prerendered navigation
    /// payloads): `~` partial, dynamic holes left for the navigation to fill; `#` complete.
    public var isPartial: Bool? = nil
    /// Seconds the router may reuse the response before refetching it (`s`; per-segment prefetches: the topmost data
    /// segment's).
    public var staleTime: Double? = nil
    /// `d`: the page's `unstable_dynamicStaleTime`, seconds a navigation may reuse this dynamic response (NNClientCache).
    public var dynamicStaleTime: Double? = nil
    /// `u`: a runtime prefetch would return more than this static response (true) or would not (false).
    public var needsRuntimeRequest: Bool? = nil
    /// Next 16.5: `u` as of the prefetch stage's end (`a[1]`): a runtime request would return more than the bytes before
    /// it. Nil without a second stage (Next reads that as true).
    public var prefetchNeedsRuntime: Bool? = nil
    /// `f`: an ISR fallback shell. The URL's params were not prerendered; the server renders them in the background.
    public var isFallback = false
    /// next dev's staged render (Cache Components): the root's `_revealAfter` promise row has not come. Next's client
    /// fills a navigation's segments only once it settles (client/components/render-tree.js finishPendingCacheNode;
    /// app-router-state.js for an unknown route), so no stream snapshot of the response shows before it. Absent in
    /// production. Android twin.
    public var awaitsReveal = false
    /// Next's vary params: the params the response's segments and head read (each data node's `v` with the root's
    /// `r`): their names, `?` for the search params; nil when the response does not say. `shellVaryParams`: those of
    /// its App Shell, the bytes before `shellBoundary` (`a`: where a static response's shell ends).
    public var varyParams: Set<String>? = nil
    public var shellVaryParams: Set<String>? = nil
    /// A navigation stage keeping its layouts but reading just the page from the shell.
    public var layoutVaryParams: Set<String>? = nil
    /// A complete static body can be shared more widely than its metadata.
    public var bodyVaryParams: Set<String>? = nil
    public var needsHead = false
    public var shellBoundary: Int? = nil
    /// What of a navigation answer Next's router keeps in its cache (16.4 `cachedNavigations`): the bytes of its static
    /// stage (`l`, after the marker byte) or, for an answer that carries the stale time `s` without one, `Int.max` (all
    /// of it when it is complete, `#`). Nil: nothing (no Cache Components, or the stage was empty).
    public var cachedStage: Int? = nil
    /// `p`: the runtime prefetch a navigation answer embeds (a route with `prefetch = 'partial'`): a payload of its own,
    /// what the router caches for the URL in place of the static stage. Nil when it has none.
    public var runtimePrefetch: [UInt8]? = nil
    /// `runtimePrefetch` as a payload of its own: without its `#` / `~` marker byte, which its stage lengths (`a`) count
    /// after. Where Next 16.5 says a navigation answer's App Shell and its vary params (the main payload's root `r` is
    /// `$undefined`, its data nodes' `v` null: NNPrefetcher.learn). Android twin.
    public var runtimePrefetchPayload: [UInt8]? {
        runtimePrefetch.map { $0.first == UInt8(ascii: "#") || $0.first == UInt8(ascii: "~") ? Array($0.dropFirst()) : $0 }
    }
    /// What a navigation wrote into the router's cache (NNPrefetcher.cacheNavigation): Next shows it also over a page its
    /// back/forward cache kept, holes and all (a kept page otherwise waits for a complete payload).
    public var fromNavigationCache = false
    /// The route's segments with Next's prefetch hints (transport payloads; all a `/_tree` prefetch answers).
    public var routeTree: NNRouteTree? = nil
    /// Every node of `routeTree` carries its own hints (`h`): an answer from a segment down whose levels above it Next's
    /// client reads as they come (decode-server-response.ts: `node.h ?? baseHints`), so it teaches the route as a
    /// whole-route answer does.
    public var routeTreeHasHints = true
    /// The app's root `app/global-error.*` (NNModuleMap.globalError): what an island's error no error.tsx catches
    /// shows in place of the whole page (NNScreenController.showGlobalError). Nil: the app has none.
    public var globalError: NNClientRef? = nil

    public init(kind: Kind, buildId: String?, canonicalUrl: String?, tree: [NNNode], metadata: NNRouteMetadata,
                resources: NNRouteResources, clientModules: [NNClientRef], isComplete: Bool) {
        self.kind = kind; self.buildId = buildId; self.canonicalUrl = canonicalUrl; self.tree = tree
        self.metadata = metadata; self.resources = resources; self.clientModules = clientModules; self.isComplete = isComplete
    }
}

/// One segment of a route as Next 16.4's transport tree describes it: identity, prefetch hints, child segments.
public struct NNRouteTree: Sendable, Equatable {
    /// `""` (root), `"blog"`, `"(marketing)"`, `"__PAGE__"`; the param name of a dynamic segment.
    public var segment: String
    /// Dynamic segments: `"d"` ([slug]), `"c"` ([...slug]), `"oc"` ([[...slug]]), `"di(..)"`… (interception).
    public var paramType: String?
    /// The param's value; nil when the response leaves it out (prefetches are byte-identical across values).
    public var paramValue: String?
    /// Next's `PrefetchHint` bits (`shared/lib/app-router-types`).
    public var hints: Int
    /// Parallel route slots in payload order (`children` first).
    public var slots: [Slot]

    public struct Slot: Sendable, Equatable {
        public var key: String
        public var node: NNRouteTree
        public init(key: String, node: NNRouteTree) { self.key = key; self.node = node }
    }

    public init(segment: String, paramType: String?, paramValue: String?, hints: Int, slots: [Slot]) {
        self.segment = segment; self.paramType = paramType; self.paramValue = paramValue; self.hints = hints; self.slots = slots
    }

    /// The root's `IsClosedParam` (131072) / `SubtreeHasClosedParams` (262144; Next 16.5's numbers, which `hints` keeps:
    /// NNPrefetchHint.from164): the server decides which param values exist (`unstable_paramMatching`), so no other URL
    /// of the route's pattern is predicted from this tree or shares its App Shell (Next's optimistic-routes.js,
    /// matchKnownRoute).
    public var hasClosedParams: Bool { hints & (NNPrefetchHint.isClosedParam | NNPrefetchHint.subtreeHasClosedParams) != 0 }

    /// With each level's subtree hints (SubtreeHasPartialPrefetching 2, …LoadingBoundary 8, …InstantFalse 8192,
    /// …ClosedParams 262144) taken from its children too: an answer that starts below the root writes the levels it left
    /// out without them (Next's client: decode-server-response.ts, `propagateSubtreeBits` on a level that inherits).
    public var withSubtreeHints: NNRouteTree {
        var tree = self
        tree.slots = slots.map { Slot(key: $0.key, node: $0.node.withSubtreeHints) }
        for slot in tree.slots {
            let h = slot.node.hints
            let closed = NNPrefetchHint.isClosedParam | NNPrefetchHint.subtreeHasClosedParams
            tree.hints |= h & (2 | 8192) | (h & (4 | 8) != 0 ? 8 : 0) | (h & closed != 0 ? NNPrefetchHint.subtreeHasClosedParams : 0)
        }
        return tree
    }
}

/// Next's `PrefetchHint` bits (`shared/lib/app-router-types`) the runtime reads (NNPrefetcher, NNRouteTree).
enum NNPrefetchHint {
    static let subtreeHasPartialPrefetching = 2
    static let inlinedIntoChild = 64
    static let prefetchDisabled = 1024
    static let shouldAttemptStaticShell = 16384
    static let shouldAttemptStaticPrefetch = 32768
    static let headInlinedIntoSelf = 128
    static let headOutlined = 256
    static let inliningHintsStale = 512
    /// Next 16.5's numbering (route trees keep it: FlightTreeBuilder.routeTree moves a 16.4 deployment's bits up).
    /// 16.4: IsClosedParam 65536, SubtreeHasClosedParams 131072; 16.5 put ShouldAttemptStaticNavigation at 65536.
    static let shouldAttemptStaticNavigation = 65536
    static let isClosedParam = 131072
    static let subtreeHasClosedParams = 262144

    // NEXT-16.4-ONLY: from164 and isBefore165, all of it
    /// A 16.4 deployment's hints in 16.5's numbering.
    static func from164(_ hints: Int) -> Int {
        hints & ~(65536 | 131072) | (hints & 65536 != 0 ? isClosedParam : 0) | (hints & 131072 != 0 ? subtreeHasClosedParams : 0)
    }

    /// Whether a deployment's Next (its manifest's `next`) numbers the hints as 16.4 did.
    static func isBefore165(_ version: String) -> Bool {
        let n = version.split(separator: "-")[0].split(separator: ".").map { Int($0) ?? 0 }
        guard n.count >= 2 else { return true }
        return n[0] < 16 || (n[0] == 16 && n[1] < 5)
    }
}

/// An object prop's members.
public typealias NNObject = NNOrderedMap<NNValue>

/// A JavaScript object's members in JavaScript's own order (ECMAScript OrdinaryOwnPropertyKeys): keys that are array
/// indices ("0", "2", "10") first, ascending, then the other keys in insertion order. Setting a key that is there keeps
/// its position (JSON.parse's duplicate keys: the first position, the last value). Swift dictionaries enumerate in a
/// per-process hash order, so `Object.keys` of a server object came out differently launch to launch
///. One array of pairs (one allocation: most payload objects have 1–3 members);
/// lookups scan the keys of a small object and use a position index past `indexedCount` members. Dictionary's API, so
/// `o["k"]`, `for (k, v) in o`, literals and `mapValues` read as before.
public struct NNOrderedMap<Value>: Sequence, ExpressibleByDictionaryLiteral {
    public typealias Element = (key: String, value: Value)
    public private(set) var entries: [Element] = []
    /// The leading keys that are array indices.
    private var indexKeys = 0
    /// Each key's position, once the object has more than `indexedCount` members.
    private var positions: [String: Int]?
    static var indexedCount: Int { 12 }

    public init() {}

    public init(dictionaryLiteral elements: (String, Value)...) {
        entries.reserveCapacity(elements.count)
        for (k, v) in elements { self[k] = v }
    }

    /// The pairs in order; a repeated key keeps its first position and its last value.
    public init<S: Sequence>(_ pairs: S) where S.Element == (key: String, value: Value) {
        for (k, v) in pairs { self[k] = v }
    }

    /// A dictionary's members, which have no order of their own: the keys sorted by UTF-16 code units (stable).
    public init(_ dictionary: [String: Value]) {
        entries.reserveCapacity(dictionary.count)
        for k in dictionary.keys.sorted(by: { $0.utf16.lexicographicallyPrecedes($1.utf16) }) { self[k] = dictionary[k]! }
    }

    public init(uniqueKeysWithValues pairs: some Sequence<(String, Value)>) {
        for (k, v) in pairs { self[k] = v }
    }

    public var count: Int { entries.count }
    public var isEmpty: Bool { entries.isEmpty }
    public var keys: [String] { entries.map(\.key) }
    public var values: [Value] { entries.map(\.value) }
    /// The members as a Swift dictionary (no order), for APIs that take one.
    public var dictionary: [String: Value] {
        var d = [String: Value](minimumCapacity: entries.count)
        for (k, v) in entries { d[k] = v }
        return d
    }

    @inline(__always) private func position(of key: String) -> Int? {
        if let positions { return positions[key] }
        return entries.firstIndex { $0.key == key }
    }

    public subscript(key: String) -> Value? {
        get { position(of: key).map { entries[$0].value } }
        set {
            if let newValue { set(key, newValue) } else { removeValue(forKey: key) }
        }
    }

    public subscript(key: String, default value: @autoclosure () -> Value) -> Value {
        get { self[key] ?? value() }
        set { set(key, newValue) }
    }

    public mutating func set(_ key: String, _ value: Value) {
        if let p = position(of: key) { entries[p].value = value; return }
        var at = entries.count
        if Self.isArrayIndex(key) {
            at = indexKeys
            if at > 0, Self.indexLess(key, entries[at - 1].key) {
                var lo = 0, hi = at - 1 // the first index key greater than `key`
                while lo < hi { let mid = (lo + hi) / 2; if Self.indexLess(key, entries[mid].key) { hi = mid } else { lo = mid + 1 } }
                at = lo
            }
            indexKeys += 1
        }
        if at == entries.count {
            entries.append((key, value))
            if positions != nil { positions![key] = at } else if entries.count > Self.indexedCount { reindex(from: 0) }
        } else {
            entries.insert((key, value), at: at)
            if positions != nil { reindex(from: at) } else if entries.count > Self.indexedCount { reindex(from: 0) }
        }
    }

    @discardableResult
    public mutating func removeValue(forKey key: String) -> Value? {
        guard let p = position(of: key) else { return nil }
        let value = entries.remove(at: p).value
        if p < indexKeys { indexKeys -= 1 }
        if positions != nil {
            positions![key] = nil
            reindex(from: p)
        }
        return value
    }

    public mutating func removeAll() { self = NNOrderedMap() }

    public mutating func reserveCapacity(_ n: Int) { entries.reserveCapacity(n) }

    private mutating func reindex(from start: Int) {
        var p = positions ?? Dictionary(minimumCapacity: entries.count)
        for i in start..<entries.count { p[entries[i].key] = i }
        positions = p
    }

    /// An array index as ECMAScript defines it: a canonical decimal integer below 2^32 - 1.
    static func isArrayIndex(_ key: String) -> Bool {
        var u = key.utf8.makeIterator()
        guard let first = u.next(), first >= 0x30, first <= 0x39 else { return false }
        if first == 0x30 { return key.utf8.count == 1 }
        var n = UInt64(first - 0x30), digits = 1
        while let c = u.next() {
            guard c >= 0x30, c <= 0x39, digits < 10 else { return false }
            n = n * 10 + UInt64(c - 0x30)
            digits += 1
        }
        return n < 4_294_967_295
    }

    /// Numeric order of two array indices (canonical: no leading zeros).
    private static func indexLess(_ a: String, _ b: String) -> Bool {
        let la = a.utf8.count, lb = b.utf8.count
        return la != lb ? la < lb : a.utf8.lexicographicallyPrecedes(b.utf8)
    }

    public func makeIterator() -> IndexingIterator<[Element]> { entries.makeIterator() }
    public var underestimatedCount: Int { entries.count }

    public func mapValues<T>(_ transform: (Value) throws -> T) rethrows -> NNOrderedMap<T> {
        var out = NNOrderedMap<T>()
        out.entries = try entries.map { ($0.key, try transform($0.value)) }
        out.indexKeys = indexKeys
        out.positions = positions
        return out
    }

    public func compactMapValues<T>(_ transform: (Value) throws -> T?) rethrows -> NNOrderedMap<T> {
        var out = NNOrderedMap<T>()
        out.entries.reserveCapacity(entries.count)
        for (i, e) in entries.enumerated() {
            guard let t = try transform(e.value) else { continue }
            out.entries.append((e.key, t)) // keys stay unique and in order
            if i < indexKeys { out.indexKeys += 1 }
        }
        if out.entries.count > Self.indexedCount { out.reindex(from: 0) }
        return out
    }

    public func filter(_ isIncluded: (Element) throws -> Bool) rethrows -> NNOrderedMap {
        try compactMapValues { $0 }.retaining(isIncluded)
    }

    private func retaining(_ isIncluded: (Element) throws -> Bool) rethrows -> NNOrderedMap {
        var out = NNOrderedMap()
        for (i, e) in entries.enumerated() where try isIncluded(e) {
            out.entries.append(e)
            if i < indexKeys { out.indexKeys += 1 }
        }
        if out.entries.count > Self.indexedCount { out.reindex(from: 0) }
        return out
    }

    /// The members whose value `transform` maps to non-nil, as a Swift dictionary (no order): one pass, for APIs that
    /// take one (the style table's maps).
    public func dictionary<T>(compactMapping transform: (Value) throws -> T?) rethrows -> [String: T] {
        var d = [String: T](minimumCapacity: entries.count)
        for (k, v) in entries { if let t = try transform(v) { d[k] = t } }
        return d
    }

    public mutating func merge(_ other: NNOrderedMap, uniquingKeysWith combine: (Value, Value) throws -> Value) rethrows {
        for (k, v) in other.entries { if let old = self[k] { set(k, try combine(old, v)) } else { set(k, v) } }
    }

    public func merging(_ other: NNOrderedMap, uniquingKeysWith combine: (Value, Value) throws -> Value) rethrows -> NNOrderedMap {
        var out = self
        try out.merge(other, uniquingKeysWith: combine)
        return out
    }
}

extension NNOrderedMap: Sendable where Value: Sendable {}

extension NNOrderedMap: Equatable where Value: Equatable {
    /// Equal members in the same order (`Object.keys` tells them apart).
    public static func == (a: NNOrderedMap, b: NNOrderedMap) -> Bool {
        a.entries.count == b.entries.count && zip(a.entries, b.entries).allSatisfy { $0.key == $1.key && $0.value == $1.value }
    }
}

extension NNNode {
    /// A root layout below the root segment (`app/[locale]/layout.tsx`, next-intl's setup): its `<html>` comes inside the
    /// segments' boundaries (`nn-segment`, one per level, nothing else beside them). The document's root is then that
    /// `<html>` and its `<body>`, with the boundaries moved inside the body around its children; wrapping the whole tree
    /// in html/body of the renderer's own gave the page two bodies, so two UA margins (16 px, Chrome 8). nil when `top`
    /// is not such a chain (the root layout at the root: its html is the tree's top already). Kotlin: NNNode.hoistedRoot.
    public static func hoistedRoot(_ top: [NNNode]) -> NNNode? {
        var boundaries: [(key: String?, props: NNObject)] = []
        var nodes = top
        while true {
            let shown = nodes.filter { if case .text(let t) = $0 { return !t.allSatisfy(\.isWhitespace) }; return true }
            guard shown.count == 1, case .element(let tag, let key, let props, let children) = shown[0] else { return nil }
            if tag == "html" {
                guard !boundaries.isEmpty else { return nil }
                return .element(tag: "html", key: key, props: props, children: children.map { child in
                    guard case .element("body", let bodyKey, let bodyProps, let content) = child else { return child }
                    let wrapped = boundaries.reversed().reduce(content) { inner, b in [.element(tag: "nn-segment", key: b.key, props: b.props, children: inner)] }
                    return .element(tag: "body", key: bodyKey, props: bodyProps, children: wrapped)
                })
            }
            guard tag == "nn-segment" else { return nil }
            boundaries.append((key, props))
            nodes = children
        }
    }

    /// A segment boundary whose content is the root layout's `<html>` (a locale switch re-renders `[locale]`): the
    /// boundary around the body's children, as `hoistedRoot` placed it. Other nodes as they are.
    public static func unwrappedRootSegment(_ node: NNNode) -> NNNode {
        guard case .element("nn-segment", let key, let props, _) = node,
              let hoisted = hoistedRoot([node]), case .element("html", _, _, let htmlChildren) = hoisted,
              let body = htmlChildren.first(where: { if case .element("body", _, _, _) = $0 { return true }; return false }),
              case .element("body", _, _, let content) = body, content.count == 1, case .element("nn-segment", _, _, let inner) = content[0]
        else { return node }
        return .element(tag: "nn-segment", key: key, props: props, children: inner)
    }

    /// Whether client state sits inside a `<Suspense>` boundary's content in `nodes`: a client component (not a Next
    /// built-in) or a form field, or unparsed rows. A payload that leaves the boundary pending (what a navigation cached:
    /// its static stage) renders the fallback there, dropping that state; a page Next's back/forward cache kept waits for
    /// the complete payload then (NNRouter.render; Chrome keeps the old content under the fallback). `pending`: only the
    /// boundaries with these fallbacks (what a payload leaves pending). Android's twin.
    public static func holdsStateInBoundaries(_ nodes: [NNNode], inside: Bool = false, pending: [[NNNode]]? = nil) -> Bool {
        nodes.contains { node in
            switch node {
            case let .element(tag, _, _, children):
                return inside && (tag == "input" || tag == "textarea" || tag == "select") || holdsStateInBoundaries(children, inside: inside, pending: pending)
            case let .client(ref, _, _, children):
                return inside && ref.builtin == nil || holdsStateInBoundaries(children, inside: inside, pending: pending)
            case let .suspense(fallback, children): return holdsStateInBoundaries(children, inside: inside || pending?.contains(fallback) ?? true, pending: pending)
            case .lazyRows: return inside
            default: return false
            }
        }
    }
}

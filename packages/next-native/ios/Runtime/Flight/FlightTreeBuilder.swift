import Foundation

/// Applies Next's App Router semantics to a chunk table (the reference's `NextTreeBuilder`): renders the root
/// segment through LayoutRouter substitution, passes through or drops Next internals, hoists `<link>`, `<script>`,
/// `<title>` and `<meta>` into resources and metadata, and converts props to `NNValue`. One builder per build.
///
/// Route segments arrive in one of two shapes. Next 16.3: `f[0]` = `[...segmentPath, routerState, seedData, head,
/// isHeadPartial]` with seed data `[rsc, slots {key: seedData}, loading, isPartial, varyParams]`. Next 16.4:
/// `t` = `{t: node, h: {r: head, …}}` with transport nodes `{s: segment, h?: hints, d?: {r: rsc, p, v}, c?: Map}`
/// (`shared/lib/rsc-transport.d.ts`); `d` absent = no claim about the segment, `d.r` null = skipped.
final class FlightTreeBuilder {
    private typealias Failure = FlightChunkTable.Failure

    /// One route segment in either shape: its output (nil when the payload carries none) and its child segments.
    /// A class, so that the Context copied at every render step stays small.
    private final class Segment {
        let rsc: FlightValue?
        let slots: FlightValue    // 16.3: {key: seedData}; 16.4: Map entries [[key, node], …]
        let loading: FlightValue  // 16.3 seed data's loading.tsx; newer payloads use LoadingBoundaryProvider

        init(rsc: FlightValue, slots: FlightValue, loading: FlightValue = .null) {
            self.rsc = rsc.isNullish ? nil : rsc
            self.slots = slots
            self.loading = loading
        }

        func child(_ key: String) -> FlightValue? {
            switch slots {
            case .object(let o): return o[key]
            case .array(let entries):
                for case .array(let entry) in entries where entry.count == 2 && entry[0].stringValue == key { return entry[1] }
                return nil
            default: return nil
            }
        }
    }

    private struct Context {
        var segment: Segment?             // the segment being rendered; its LayoutRouters render its children
        var tree: FlightValue?            // 16.3: the router state of `segment` (names its children's markers)
        var loading: FlightValue?         // a LoadingBoundaryProvider's [loadingRsc, styles, scripts] for `segment`
        var templateChildren: [NNNode]?   // what RenderFromTemplateContext renders
        var inHead = false                // harvesting metadata from the head; nothing here becomes a view
        var inSVG = false                 // inside an <svg>: its <title> names the drawing (React keeps it in place)
        var depth = 0                     // of `segment`: the root layout's is 0, its child segment's 1, …
        var slot: Slot?                   // the innermost parallel slot other than `children` whose subtree `segment` is in
        var place: HeadPlace?             // where head elements found here go (nil: by React's hoisting rules)
    }

    /// Where Chrome's DOM has a head element: the head, or <body> (metadata streamed after the shell).
    private enum HeadPlace { case head, body }

    /// A parallel slot (`modal`) and the depth of its boundary: islands in its subtree get it as `$nnInSlot`, their
    /// `children` segments are that slot's chain (useSelectedLayoutSegment(s) in a modal or a slot's own layout).
    private struct Slot { let name: String; let depth: Int }

    private enum Handling: Equatable {
        case layoutRouter, loadingBoundary, templateOutlet, passthrough, drop, clientPage, clientSegment, island
        case builtin(String)

        init(builtin: String?, internal kind: String?, exportName: String) {
            if let builtin { self = .builtin(builtin); return }
            switch kind {
            case "layout-router": self = exportName == "LoadingBoundaryProvider" ? .loadingBoundary : .layoutRouter
            case "template-outlet": self = .templateOutlet
            case "passthrough": self = .passthrough
            case "drop": self = .drop
            case "client-page": self = .clientPage
            case "client-segment": self = .clientSegment
            default: self = .island
            }
        }
    }

    private let chunks: FlightChunkTable
    private let moduleMap: NNModuleMap
    private var metadata = NNRouteMetadata()
    private var head: [NNHeadItem] = []
    private var headScripts: [NNNode] = [] // next/script islands found in the layout's <head>, for <body> (nextScript)
    /// The route's metadata (MetadataBoundary) is in the page's HTML head: a fully prerendered route's (row 0 `S`); else
    /// Next streams it into <body> after the shell, and React leaves it there. (After a client navigation React puts the
    /// next route's in the head: the screen moves it, NNHeadItem.hoistingMetadata.)
    private var metadataInHead = true
    private var css = UniqueList()
    private var scripts = UniqueList()
    private var clientModules: [NNClientRef] = []
    private var clientModuleKeys: Set<String> = []
    private var templateIds: Set<String> = []
    private var sawPending = false
    /// The model references being converted (row and path, "9:props:testProp"): one met again inside its own value is a
    /// cycle (React writes a self-reference as a path to the object), a `Cycle` back-reference to it (islands revive the
    /// object once: `$nnId` / `$nnCycle`); never expanded again, which never ended. Android: FlightTreeBuilder.kt.
    private var expanding: [FlightRef] = []
    private var cycled: Set<String> = []
    /// The objects being converted (their members' storage, shared with the parsed row the table keeps) and the key a
    /// reference back into one of them closed the loop with. React writes an object inline the first time and a later
    /// mention as its row and path (`"$9:props:testProp"`, or deep in a segment's markup
    /// `"$b:0:1:d:r:props:children:0:props:testProp"`), which resolves to that same parsed object: a `Cycle` to it, the
    /// object itself marked `$nnId` (`p.self === p`, as in Chrome). Arrays too (`arr.push(arr)`); `via`: the reference
    /// each was entered through (nil: inline). Android: FlightTreeBuilder.kt.
    private var open: [(storage: UnsafeRawPointer, key: String?, via: FlightRef?)] = []
    /// The reference `plain` is about to enter (plainRef's model references).
    private var entering: FlightRef?
    /// An object's or array's identity while its row is kept parsed: its buffer (nil when empty: nothing to cycle through).
    private static func storage(_ o: FlightObject) -> UnsafeRawPointer? {
        o.isEmpty ? nil : o.entries.withUnsafeBufferPointer { $0.baseAddress.map(UnsafeRawPointer.init) }
    }
    private static func storage(_ a: [FlightValue]) -> UnsafeRawPointer? {
        a.isEmpty ? nil : a.withUnsafeBufferPointer { $0.baseAddress.map(UnsafeRawPointer.init) }
    }
    private static func storage(_ v: FlightValue) -> UnsafeRawPointer? {
        switch v { case .object(let o): storage(o); case .array(let a): storage(a); default: nil }
    }
    /// The first server error row a client element's props reference (`clientNode`): React's client makes that element
    /// throw the error (a tainted value, a prop the server could not serialize), so error.tsx shows in its place.
    private var erroredProp: Failure?
    /// The tree references a row the bytes never had (not a halted prerender row, which is there and empty): a live
    /// response that is not partial (`~`) was then cut short between rows (FlightStreamParser.finalPayload's `response`).
    private(set) var missedRow = false
    /// Rows `reach` walked.
    private var reached: Set<Int> = []
    private var transport = false // Next 16.4 transport tree (else 16.3 seed data)
    /// Segments deeper than this are rendered as pending (`Flight.parseLoadingState`).
    private let pendingBelow: Int?
    /// Long lists stay unparsed (`NNLazyRows`); off for snapshots of a stream that is still being fed.
    private let lazyLists: Bool
    private(set) var madeLazyRows = false
    /// Lazy rows are parsed later, on another thread than the build, through this builder and its chunk table.
    private let lock = NSRecursiveLock()

    /// Reads the params the segments read (`varyParams`): prefetch responses only.
    private let readsVaryParams: Bool
    // A shell may still be waiting for its parent layout. Read its page directly
    // so the segment cache can graft it under a later, reusable layout.
    var pageOnly = false

    init(chunks: FlightChunkTable, moduleMap: NNModuleMap, pendingBelow: Int? = nil, lazyLists: Bool = false, varyParams: Bool = false) {
        self.chunks = chunks
        self.moduleMap = moduleMap
        self.pendingBelow = pendingBelow
        self.lazyLists = lazyLists
        self.readsVaryParams = varyParams
    }

    func build() throws(FlightPayloadError) -> NNRoutePayload {
        let rootValue: FlightValue
        do throws(Failure) {
            rootValue = try chunks.unwrap(chunks.value(of: 0))
        } catch {
            switch error {
            case .pending: throw .missingRoot
            case .error(_, let digest, let message): throw .invalidRoot(message ?? digest ?? "server error")
            }
        }
        guard case .object(let root) = rootValue else { throw .invalidRoot("row 0 is not an object") }

        var fromRoot = false
        var payload = NNRoutePayload(kind: .unknown, buildId: nil, canonicalUrl: nil, tree: [], metadata: NNRouteMetadata(),
                                     resources: NNRouteResources(), clientModules: [], isComplete: false)
        for href in chunks.styleHints { css.insert(href) }
        payload.resources.fonts = chunks.fontHints
        payload.deploymentId = chunks.deploymentId

        if case .array(let flightData)? = root["f"] {
            // InitialRSCPayload (static .rsc, has P/c/G/m) or NavigationFlightResponse (dynamic, dev).
            payload.kind = root["c"] == nil ? .navigation : .initial
            payload.buildId = root["b"]?.stringValue
            if case .array(let parts)? = root["c"] { payload.canonicalUrl = "/" + parts.dropFirst().map(\.jsString).joined(separator: "/") }
            // FlightDataPath = [...segmentPath, segment, routerState, seedData, head, isHeadPartial]; only the first is
            // rendered. segmentPath (`children`, `[locale, en, d]`, `children`: parallel route keys and the segments
            // between them, below the root) leads to the segment a navigation response starts at: its depth, and its
            // boundary says where it goes (as 16.4's transport tree does).
            if case .array(let path)? = flightData.first, path.count >= 4 {
                let n = path.count
                _ = toNodes(path[n - 2], Context(inHead: true)) // fills metadata
                let depth = max(0, (n - 4) / 2)
                // the innermost named slot on the path (keys at 0, 2, …: the key at 2k leads to depth k + 1)
                let slot = Array(stride(from: 0, to: max(0, n - 5), by: 2)).last { path[$0].jsString != "children" }.map { Slot(name: path[$0].jsString, depth: $0 / 2 + 1) }
                let nodes = renderSegment(path[n - 3], key: "", depth: depth, tree: path[n - 4], slot: slot)
                payload.tree = depth == 0 ? nodes : [segmentMarker(slot: path[n - 6].jsString, segment: path[n - 5], depth: depth, children: nodes)]
                fromRoot = depth == 0
            }
        } else if let t = root["t"], case .object(let transportData)? = try? chunks.unwrap(t) {
            // Next 16.4: InitialRSCPayload (has c), navigation response (has q), or a per-segment / route-tree prefetch.
            transport = true
            payload.buildId = root["b"]?.stringValue
            if case .array(let parts)? = root["c"] { payload.canonicalUrl = "/" + parts.dropFirst().map(\.jsString).joined(separator: "/") }
            let head = transportData["h"].flatMap { try? chunks.unwrap($0) }?.member("r")
            // `S` (supportsPerSegmentPrefetching): a prerendered route, whose HTML has its metadata in the head
            metadataInHead = if case .bool(true)? = root["S"] { true } else { false }
            if let head { _ = toNodes(head, Context(inHead: true)) }
            payload.tree = renderTopSegment(transportData["t", default: .undefined], depth: 0)
            fromRoot = true
            payload.kind = root["c"] != nil ? .initial : root["q"] != nil ? .navigation
                : head != nil || !payload.tree.isEmpty ? .segmentPrefetch : .treePrefetch
            payload.routeTree = routeTree(transportData["t"])
            payload.routeTreeHasHints = !hintless
            payload.staleTime = firstNumber(root["s"]) ?? segmentStaleTime(transportData["t"])
            payload.dynamicStaleTime = firstNumber(root["d"])
            payload.cachedStage = firstNumber(root["l"]).map { Int($0) } ?? (firstNumber(root["s"]) != nil ? .max : nil)
            if case .ref(let r)? = root["p"], r.path.isEmpty, let p = chunks.streamBytes(r.id), !p.isEmpty { payload.runtimePrefetch = p }
            // (where `u`'s row ends, before it is read: inline, it is the root row's)
            let uEnd: Int? = if case .ref(let r)? = root["u"], r.path.isEmpty { chunks.rowEnd(r.id) } else { 0 }
            if case .bool(let u)? = settled(root["u"]) { payload.needsRuntimeRequest = u }
            if case .bool(true)? = root["f"] { payload.isFallback = true }
            if readsVaryParams {
                let stages = stageLengths(root["a"])
                payload.shellBoundary = stages.first
                // 16.5: the prefetch stage's `u` (Next decodes the bytes before `a[1]`: a `u` row past it is not settled there)
                if stages.count > 1, let u = payload.needsRuntimeRequest { payload.prefetchNeedsRuntime = u && (uEnd.map { $0 <= stages[1] } ?? false) }
                payload.varyParams = varyParams(root["r"], transportData)
                if case .object(let h)? = settled(transportData["h"]), h["v"] != nil {
                    payload.bodyVaryParams = varyParams(root["r"], transportData, includeHead: false)
                }
                if let end = payload.shellBoundary {
                    payload.layoutVaryParams = varyParams(root["r"], transportData, pageEnd: end)
                }
                payload.shellVaryParams = payload.shellBoundary.map { varyParams(root["r"], transportData, before: $0) } ?? payload.varyParams
            }
        } else if case .array(let data)? = root["data"] {
            // Next 16.3 <route>.segments/<segment>.segment.rsc (per-segment prefetch)
            payload.kind = .segmentPrefetch
            payload.buildId = root["buildId"]?.stringValue
            payload.tree = data.flatMap { toNodes($0.member("rsc"), Context()) }
        } else if let tree = root["tree"], Self.isTruthy(tree) {
            payload.kind = .treePrefetch // Next 16.3 _tree.segment.rsc: route shape only
            payload.buildId = root["buildId"]?.stringValue
        }

        // an error no error.tsx caught (a throwing root layout too): Next's root boundary renders the app's
        // global-error.js in place of everything, with the error (its message is React's production one)
        if fromRoot, payload.kind == .initial || payload.kind == .navigation, let id = moduleMap.globalError,
           let caught = Self.caughtError(in: payload.tree) {
            let digest: String? = if case .error(_, let d, _) = caught { d } else { nil }
            payload.tree = [clientNode(FlightModule(id: id, exportName: "default"), modulePath: moduleMap.resolve(id: id).path,
                                       ["error": .tagged(type: "Error", value: digest ?? "")], [caught], Context(), builtin: nil)]
        }
        if let id = moduleMap.globalError { // (an island's uncaught error shows it: NNScreenController.showGlobalError)
            payload.globalError = NNClientRef(id: id, modulePath: moduleMap.resolve(id: id).path, exportName: "default", builtin: nil)
        }
        // row 0's other fields (16.4's `a`, `l`, `u` promises) are rows Next's router reads
        for (key, value) in root where key != "f" && key != "t" && key != "data" && key != "tree" { reach(value) }
        payload.metadata = metadata
        payload.head = head
        payload.resources.css = css.items
        payload.resources.scripts = scripts.items
        payload.clientModules = clientModules
        if case .ref(let reveal)? = root["_revealAfter"], reveal.kind == .promise, !chunks.has(reveal.id) { payload.awaitsReveal = true }
        payload.isComplete = !sawPending
        return payload
    }

    // MARK: - Nodes

    private func segment(_ value: FlightValue) throws(Failure) -> Segment? {
        switch try chunks.unwrap(value) {
        case .object(let node) where transport:
            return Segment(rsc: try unwrap(node["d"]).member("r"), slots: try unwrap(node["c"]))
        case .array(let seed) where !transport:
            return Segment(rsc: seed.first ?? .undefined, slots: try unwrap(seed.count > 1 ? seed[1] : nil),
                           loading: seed.count > 2 ? seed[2] : .null)
        default:
            return nil
        }
    }

    private func unwrap(_ value: FlightValue?) throws(Failure) -> FlightValue {
        guard let value else { return .undefined }
        return try chunks.unwrap(value)
    }

    /// A segment's output; a segment the payload has no output for is pending, like a slot the client would fetch.
    private func renderSegment(_ value: FlightValue, key: String, depth: Int, tree: FlightValue? = nil, slot: Slot? = nil) -> [NNNode] {
        if let pendingBelow, depth > pendingBelow { return [pendingNode("slot:\(key)")] }
        do throws(Failure) {
            guard let segment = try segment(value), let rsc = segment.rsc else { return [pendingNode("slot:\(key)")] }
            return toNodes(rsc, Context(segment: segment, tree: tree, depth: depth, slot: slot))
        } catch {
            return [failNode(error)]
        }
    }

    /// 16.4: the topmost segment with output. Partial navigations and prefetches omit the ancestors they share; below the
    /// root, that segment's output is wrapped in its marker (`segmentMarker`), so a partial response says where it goes.
    private func renderTopSegment(_ value: FlightValue, depth: Int, key: String = "", slot: Slot? = nil) -> [NNNode] {
        let slot = key.isEmpty || key == "children" ? slot : Slot(name: key, depth: depth)
        do throws(Failure) {
            guard let segment = try segment(value) else { return [] }
            if let rsc = segment.rsc, !pageOnly || segmentName(value)?.stringValue == "__PAGE__" {
                let nodes = toNodes(rsc, Context(segment: segment, depth: depth, slot: slot))
                return depth == 0 ? nodes : [segmentMarker(slot: key, segment: segmentName(value), depth: depth, children: nodes)]
            }
            guard case .array(let entries) = segment.slots else { return [] }
            if pageOnly && (entries.count != 1 || slot != nil) { return [] }
            for case .array(let entry) in entries where entry.count == 2 {
                let nodes = renderTopSegment(entry[1], depth: depth + 1, key: entry[0].jsString, slot: slot)
                if !nodes.isEmpty { return nodes }
            }
            return []
        } catch {
            return [failNode(error)]
        }
    }

    /// A transport node's `s` (16.4): the segment's name, or `{n, t, k?}` for a dynamic one.
    private func segmentName(_ value: FlightValue?) -> FlightValue? {
        guard case .object(let node)? = settled(value) else { return nil }
        return settled(node["s"])
    }

    /// The boundary of a route segment: `<nn-segment slot depth segment param? type?>` around what the segment renders
    /// (template, error and loading boundaries, layout, page). Natively a `display: contents` wrapper that styles see
    /// through; the router swaps one segment's content and keeps the layouts above it (SPEC §4.2, §10.4).
    private func segmentMarker(slot: String, segment: FlightValue?, depth: Int, children: [NNNode]) -> NNNode {
        var props: NNObject = ["slot": .string(slot), "depth": .number(Double(depth))]
        switch segment {
        case .string(let name)?:
            props["segment"] = .string(name)
        case .array(let state)?: // 16.3 router state: [paramName, paramValue, type, …]
            props["segment"] = .string((state.first ?? .undefined).jsString)
            if state.count > 1, case .string(let value) = state[1] { props["param"] = .string(value) }
            if state.count > 2, case .string(let type) = state[2] { props["type"] = .string(type) }
        case .object(let param)?: // 16.4 transport: {n, t, k?, s?}
            props["segment"] = .string(param["n", default: .undefined].jsString)
            if case .string(let value)? = param["k"] { props["param"] = .string(value) }
            if case .string(let type)? = param["t"] { props["type"] = .string(type) }
        default:
            break
        }
        return .element(tag: "nn-segment", key: nil, props: props, children: children)
    }

    /// React's `<ViewTransition>`: `<nn-vt>` (a `display: contents` wrapper, like `nn-segment`) with the props that
    /// choose its animation (`name`, `enter`, `exit`, `update`, `share`, `default`: strings or objects keyed by transition
    /// type) and its key (a keyed boundary is a new one when the key changes). The view transition engine
    /// (Render/NNViewTransition) reads them on a navigation's commit.
    /// Some payload had a `<ViewTransition>`: navigations look for boundaries from then on (an app without any pays nothing).
    nonisolated(unsafe) static var viewTransitionsSeen = false

    private func viewTransition(_ key: String?, _ props: FlightObject, _ ctx: Context) -> NNNode {
        var attrs: NNObject = [:]
        for name in ["name", "enter", "exit", "update", "share", "default"] {
            if let v = props[name] { attrs[name] = plain(v, ctx) }
        }
        if let key { attrs["key"] = .string(key) }
        Self.viewTransitionsSeen = true
        return .element(tag: "nn-vt", key: key, props: attrs, children: toNodes(props["children", default: .undefined], ctx))
    }

    // MARK: - Cache Components fields (16.4)

    /// A transport node's identity and prefetch hints, recursively; slots whose node has not arrived are left out.
    /// A node of the route tree came without its hints (`h`).
    private var hintless = false

    private func routeTree(_ value: FlightValue?) -> NNRouteTree? {
        guard case .object(let node)? = settled(value), let s = node["s"], let segment = settled(s) else { return nil }
        var tree = NNRouteTree(segment: "", paramType: nil, paramValue: nil, hints: 0, slots: [])
        // NEXT-16.4-ONLY: the from164 branch
        if case .number(let hints)? = node["h"] { tree.hints = moduleMap.hints164 ? NNPrefetchHint.from164(Int(hints)) : Int(hints) } else { hintless = true }
        switch segment {
        case .string(let name): tree.segment = name
        case .object(let param):
            tree.segment = param["n", default: .undefined].jsString
            tree.paramType = param["t", default: .undefined].jsString
            tree.paramValue = param["k"]?.stringValue
        default: return nil
        }
        for case .array(let entry) in slotEntries(node) where entry.count == 2 {
            if let child = routeTree(entry[1]) { tree.slots.append(.init(key: entry[0].jsString, node: child)) }
        }
        return tree
    }

    /// The params a response's segments and head read (vary-params-decoding.js): the root's `r` and every data node's
    /// `v`, async iterables of names (0: the search params, `?` here); only values in rows before byte `end` (a shell's
    /// part). Nil when the root or a data node does not say.
    private func varyParams(_ root: FlightValue?, _ data: FlightObject, before end: Int = .max, pageEnd: Int = .max, includeHead: Bool = true) -> Set<String>? {
        func items(_ value: FlightValue?, until limit: Int = .max) -> [FlightValue]? {
            guard case .ref(let r)? = value, r.path.isEmpty else { return nil }
            return chunks.iterableValues(r.id, before: min(end, limit))
        }
        guard let rootItems = items(root) else { return nil }
        var all = Set<String>()
        func add(_ values: [FlightValue]) { for v in values { if case .number(0) = v { all.insert("?") } else { all.insert(v.jsString) } } }
        add(rootItems)
        func walk(_ value: FlightValue?) -> Bool {
            guard case .object(let node)? = settled(value) else { return true }
            // (a segment the answer does not render, `{"r": null, "v": null}`: a navigation's answer from a segment
            // down keeps it; Next writes no entry for it)
            if case .object(let d)? = settled(node["d"]), !Self.isUnrendered(d) {
                let page = settled(node["s"])?.stringValue == "__PAGE__"
                guard let v = items(d["v"], until: page ? pageEnd : .max) else { return false }
                add(v)
            }
            for case .array(let entry) in slotEntries(node) where entry.count == 2 { if !walk(entry[1]) { return false } }
            return true
        }
        if includeHead, case .object(let head)? = settled(data["h"]), head["v"] != nil {
            guard let v = items(head["v"]) else { return nil }
            add(v)
        }
        return walk(data["t"]) ? all : nil
    }

    private static func isUnrendered(_ data: FlightObject) -> Bool {
        if case .null? = data["r"], case .null? = data["v"] { return true }
        return false
    }

    /// Per-segment prefetch responses carry staleTime per data node: the topmost one's.
    private func segmentStaleTime(_ value: FlightValue?) -> Double? {
        guard case .object(let node)? = settled(value) else { return nil }
        if case .object(let data)? = settled(node["d"]), let s = data["s"], !s.isNullish, let seconds = firstNumber(s) { return seconds }
        for case .array(let entry) in slotEntries(node) where entry.count == 2 {
            if let seconds = segmentStaleTime(entry[1]) { return seconds }
        }
        return nil
    }

    private func slotEntries(_ node: FlightObject) -> [FlightValue] {
        if case .array(let entries)? = settled(node["c"]) { return entries }
        return []
    }

    /// The value of a reference whose row arrived (a settled promise), else nil.
    private func settled(_ value: FlightValue?) -> FlightValue? {
        guard let value else { return nil }
        return try? chunks.unwrap(value)
    }

    /// `a`, the App Shell's byte length: a number (Next 16.4; null: the whole response, 0: unstaged), or the stage
    /// lengths (16.5: `[shell]`, `[shell, prefetch]`; `[]`: the whole response; no `a`: unstaged). Empty for the whole
    /// response or none (as 16.4's null).
    private func stageLengths(_ value: FlightValue?) -> [Int] {
        // NEXT-16.4-ONLY: `a` as a number (firstNumber stays: the staleTime `s`)
        if let n = firstNumber(value) { return [Int(n)] }
        var v = value
        var hops = 0
        while case .ref(let r)? = v, r.path.isEmpty, chunks[r.id].map({ if case .stream = $0 { false } else { true } }) ?? false {
            hops += 1; if hops > 1000 { return [] }
            v = try? chunks.value(of: r.id)
        }
        guard case .array(let stages)? = settled(v) else { return [] }
        var lengths: [Int] = []
        for stage in stages { guard case .number(let n)? = settled(stage) else { break }; lengths.append(Int(n)) }
        return lengths
    }

    /// A number, or the last value of an async iterable so far (`s`, the staleTime: Next's resolveStaleAt).
    private func firstNumber(_ value: FlightValue?) -> Double? {
        var v = value
        var hops = 0
        while case .ref(let r)? = v, r.path.isEmpty {
            hops += 1; if hops > 1000 { return nil }
            if case .stream? = chunks[r.id] {
                if case .number(let n)? = chunks.lastStreamValue(r.id) { return n }
                return nil
            }
            v = try? chunks.value(of: r.id)
        }
        if case .number(let n)? = settled(v) { return n }
        return nil
    }

    private func toNodes(_ value: FlightValue, _ ctx: Context) -> [NNNode] {
        var out: [NNNode] = []
        render(value, ctx, into: &out)
        return out
    }

    /// The references being rendered: one met again inside itself (an element row holding itself: no React server
    /// writes one, a hostile payload may) renders nothing; following it never ended (a stack overflow: the app crashed,
    /// where a browser's React throws a RangeError). A row referenced twice side by side (not inside itself) renders twice.
    private struct Rendering: Hashable { let id: Int; let path: [String] }
    private var rendering: Set<Rendering> = []

    /// Appends the nodes for any renderable value (arrays are flattened).
    private func render(_ value: FlightValue, _ ctx: Context, into out: inout [NNNode]) {
        var entered: Rendering?
        if case .ref(let r) = value {
            let key = Rendering(id: r.id, path: r.path)
            guard rendering.insert(key).inserted else { return }
            entered = key
        }
        defer { if let entered { rendering.remove(entered) } }
        let v: FlightValue
        do throws(Failure) { v = try chunks.unwrap(value) } catch { out.append(failNode(error)); return }
        switch v {
        case .string(let s): if !s.isEmpty { Self.append(.text(s), to: &out) }
        case .number(let n): Self.append(.text(FlightJSON.numberString(n)), to: &out)
        case .tagged(_, let s): Self.append(.text(s), to: &out)
        case .array(let items): for item in items { render(item, ctx, into: &out) }
        case .element(let type, let key, let props): renderElement(type, key, props, ctx, into: &out)
        case .null, .undefined, .bool, .object, .symbol, .clientModule, .stream, .binary, .ref: break
        }
    }

    private func renderElement(_ typeValue: FlightValue, _ key: String?, _ props: FlightObject, _ ctx: Context,
                               into out: inout [NNNode]) {
        let type: FlightValue
        do throws(Failure) { type = try chunks.unwrap(typeValue) } catch { out.append(failNode(error)); return }
        var props = props
        if case .ref = typeValue { // a lazy type: a client module's long plain lists may be text, values for anything else
            if case .clientModule = type {} else { props = Self.listValues(props) }
        }
        switch type {
        case .string(let tag):
            appendKeyed(key, into: &out) { host(tag, props, ctx, into: &$0) }
        case .symbol("react.suspense"):
            out.append(.suspense(fallback: toNodes(props["fallback", default: .undefined], ctx),
                                 children: toNodes(props["children", default: .undefined], ctx)))
        case .symbol("react.view_transition"):
            out.append(viewTransition(key, props, ctx))
        case .clientModule(let module):
            appendKeyed(key, into: &out) { client(module, props, ctx, into: &$0) }
        case .element: // the type as written (a row reference stays one: an element row typed by itself ends in `rendering`)
            render(typeValue, ctx, into: &out)
        default: // react.fragment, react.activity, react.strict_mode, react.profiler, …
            render(props["children", default: .undefined], ctx, into: &out)
        }
    }

    private func host(_ tag: String, _ props: FlightObject, _ ctx: Context, into out: inout [NNNode]) {
        // React DOM hoists these; natively they are side data, not views.
        switch tag {
        case "link":
            let rel = props["rel"]?.stringValue
            if rel == "stylesheet", let href = props["href"]?.stringValue {
                css.insert(href)
            } else if rel == "icon" || rel == "apple-touch-icon" {
                metadata.icons.append(props["href", default: .undefined].jsString)
            }
            keepInert(tag, props, ctx)
            return
        case "script":
            if let src = props["src"]?.stringValue { scripts.insert(src) }
            keepInert(tag, props, ctx)
            return
        case "title" where !ctx.inSVG:
            metadata.title = textOf(props["children", default: .undefined], ctx)
            keepInert(tag, props, ctx)
            return
        case "meta":
            keepInert(tag, props, ctx)
            let content = props["content", default: .undefined].jsString
            switch props["name"]?.stringValue ?? props["property"]?.stringValue {
            case "description"?: metadata.description = content
            case "viewport"?: metadata.viewport = content
            // `theme-color` per color scheme (Next's viewport export): "theme-color (prefers-color-scheme: dark)"
            case let name? where !name.isEmpty:
                let media = props["media"]?.stringValue ?? ""
                metadata.other[media.isEmpty ? name : name + " " + media] = content
            default: break
            }
            return
        case "style", "base": // document boot applies the inline CSS from the installed head
            keepInert(tag, props, ctx)
            return
        case "head": // the root layout's own <head>: its elements are the head's, nothing in it is shown
            var inner = ctx
            inner.place = .head
            _ = toNodes(props["children", default: .undefined], inner)
            return
        case "noscript", "template":
            return
        default:
            break
        }
        if ctx.inHead { return render(props["children", default: .undefined], ctx, into: &out) } // <div hidden> around metadata
        if case .bool(true)? = props["hidden"] { return }
        var rest = props
        let children = rest.removeValue(forKey: "children") ?? .undefined
        var inner = ctx
        if tag == "svg" { inner.inSVG = true }
        var nodes = lazyRows(children, inner).map { [.lazyRows($0)] } ?? toNodes(children, inner)
        if tag == "body", !headScripts.isEmpty { nodes = headScripts + nodes; headScripts = [] } // (nextScript)
        out.append(.element(tag: tag, key: nil, props: plainProps(rest, ctx), children: nodes))
    }

    /// The children of a host element as unparsed rows, when they are a long list of static rows (see NNLazyRows).
    private func lazyRows(_ children: FlightValue, _ ctx: Context) -> NNLazyRows? {
        guard lazyLists, case .array(let top)? = try? chunks.unwrap(children) else { return nil }
        func count(_ values: [FlightValue]) -> Int {
            values.reduce(0) { if case .array(let inner) = $1 { $0 + count(inner) } else { $0 + 1 } }
        }
        guard count(top) >= NNLazyRows.threshold else { return nil }
        var items: [FlightValue] = []
        func flatten(_ values: [FlightValue]) {
            for v in values { if case .array(let inner) = v { flatten(inner) } else { items.append(v) } }
        }
        flatten(top)
        var scanner = FlightRowScanner(chunks: chunks, moduleMap: moduleMap)
        var keys: [(tag: String, className: String)] = [], kindOf: [String: Int32] = [:], kinds: [Int32] = []
        var introducing: [Int] = [] // rows using a client module first: parsed now, so `clientModules` keeps its order
        kinds.reserveCapacity(items.count)
        for (i, item) in items.enumerated() {
            let known = scanner.modules.count
            guard let key = scanner.key(item) else { return nil }
            if scanner.modules.count > known { introducing.append(i) }
            let id = key.tag + "\u{0}" + key.className
            if kindOf[id] == nil { kindOf[id] = Int32(keys.count); keys.append(key) }
            kinds.append(kindOf[id]!)
        }
        guard NNLazyRows.isHomogeneous(kinds.map { keys[Int($0)] }) else { return nil }
        var rowCtx = ctx
        rowCtx.templateChildren = nil // never used by static rows; would retain the tree around the list
        let row = { [self] (i: Int) -> NNNode? in
            lock.lock()
            defer { lock.unlock() }
            let keeps = chunks.keepsParsedRows
            chunks.keepsParsedRows = false
            defer { chunks.keepsParsedRows = keeps }
            return toNodes(items[i], rowCtx).first
        }
        for i in introducing { _ = row(i) }
        madeLazyRows = true
        return NNLazyRows(kinds: kinds, keys: keys, materialize: row)
    }

    private func client(_ module: FlightModule, _ props: FlightObject, _ ctx: Context, into out: inout [NNNode]) {
        let r = moduleMap.resolve(id: module.id)
        let handling: Handling
        if r.path == nil && r.builtin == nil && r.internal == nil {
            handling = classifyByShape(module, props)
            if byShape.insert(module.id).inserted { Self.recognisedByShape?(module.id, module.exportName) }
        } else {
            handling = Handling(builtin: r.builtin, internal: r.internal, exportName: module.exportName)
        }
        let props = handling == .island ? props : Self.listValues(props) // long plain lists as text: user components only

        if ctx.inHead {
            switch handling {
            case .passthrough, .drop:
                var inner = ctx
                if module.exportName == "MetadataBoundary" { inner.place = metadataInHead ? .head : .body }
                return render(props["children", default: .undefined], inner, into: &out)
            case .island: break // recorded like anywhere else (reference behaviour)
            default: return
            }
        }
        switch handling {
        case .layoutRouter:
            for node in layoutRouter(props, ctx) { Self.append(node, to: &out) }
        case .loadingBoundary:
            // loading.tsx of the current segment, for the LayoutRouters inside
            var inner = ctx
            if let loading = props["loading"], !loading.isNullish { inner.loading = loading }
            render(props["children", default: .undefined], inner, into: &out)
        case .templateOutlet:
            for node in ctx.templateChildren ?? [] { Self.append(node, to: &out) }
        case .passthrough where module.exportName == "HTTPAccessFallbackBoundary":
            for node in httpAccessFallbackBoundary(props, ctx) { Self.append(node, to: &out) }
        case .passthrough:
            render(props["children", default: .undefined], ctx, into: &out)
        case .drop:
            reach(.object(props)) // the metadata outlet's promise: React reads it
            // generateMetadata's redirect() / notFound() reject that promise: the outlet throws it inside the page, so
            // the boundaries around the page handle it as the page's own (layoutRouter)
            if let e = droppedRouterError(.object(props), 0) { out.append(e) }
        case .clientPage, .clientSegment:
            // page.tsx / layout.tsx is itself "use client": props.Component is the real client reference.
            let component: FlightValue
            do throws(Failure) {
                component = try chunks.unwrap(props["Component", default: .undefined])
            } catch {
                out.append(failNode(error))
                return
            }
            guard case .clientModule(let page) = component else { return }
            var rest = props
            rest["Component"] = nil
            let slots = rest.removeValue(forKey: "slots")
            let children = handling == .clientSegment ? toNodes(slots?.member("children") ?? .undefined, ctx) : []
            // a client layout's other parallel slots (`@auth` → props.auth): Next's ClientSegmentRoot spreads `slots`
            // into its props; each renders as server children of the island, as any element prop
            if handling == .clientSegment, case .object(let named)? = slots.flatMap({ try? chunks.unwrap($0) }) {
                for (key, value) in named where key != "children" { rest[key] = value }
            }
            out.append(clientNode(page, modulePath: moduleMap.resolve(id: page.id).path, rest, children, ctx, builtin: nil))
        case .builtin, .island:
            var rest = props
            let builtin: String? = if case .builtin(let name) = handling { name } else { nil }
            if builtin == "next/script" { return nextScript(module, modulePath: r.path, props, ctx, into: &out) }
            let childValue = rest.removeValue(forKey: "children") ?? .undefined
            var kids: NNValue?
            let children = builtin == nil ? childNodes(childValue, ctx, kids: &kids) : toNodes(childValue, ctx)
            if builtin == NNLucideIcon.builtin { return out.append(NNLucideIcon.svg(plainProps(rest, ctx), children: children)) }
            var node = clientNode(module, modulePath: r.path, rest, children, ctx, builtin: builtin)
            if let kids, case .client(let ref, let key, var props, let children) = node {
                props[Self.kidsKey] = kids
                node = .client(ref, key: key, props: props, children: children)
            }
            out.append(node)
        }
    }

    /// The props key (native only: NNTreeRenderer takes it out) of a client component's server children by the React
    /// child that rendered them, `[[nodeCount, key], …]` (key: the child's React key, else its index), when they are an array (one that renders something too: keyed by its place, it keeps its React fiber when a second starts to render, reorder-followups-skeptic): each
    /// becomes its own slot in JS (NNIslandScreen), so `Children.toArray` / `map` / `count` see them one by one, as on
    /// the web (a server component's 100 rows in a client Reorder wrapper). A server component's fragment is one child.
    static let kidsKey = "$nnKids"

    /// `value`'s nodes; `kids` the groups (`kidsKey`) when it is an array with a child that renders something.
    private func childNodes(_ value: FlightValue, _ ctx: Context, kids: inout NNValue?) -> [NNNode] {
        guard case .array(let top)? = try? chunks.unwrap(value) else { return toNodes(value, ctx) }
        var out: [NNNode] = [], groups: [NNValue] = [], index = 0
        // nested arrays flattened, as Children.toArray does; a row met again inside itself ends as in `render`
        // (`rendering`: an array row holding itself overflowed the stack, reorder-followups-skeptic)
        func add(_ items: [FlightValue], row: FlightValue) {
            var entered: Rendering?
            if case .ref(let r) = row {
                let key = Rendering(id: r.id, path: r.path)
                guard rendering.insert(key).inserted else { return }
                entered = key
            }
            defer { if let entered { rendering.remove(entered) } }
            for item in items {
                if case .array(let inner)? = try? chunks.unwrap(item) { add(inner, row: item); continue }
                let before = out.count
                render(item, ctx, into: &out)
                defer { index += 1 }
                guard out.count > before else { continue } // nothing, or a string joined to the text before it
                var key = "\(index)" // (unkeyed: its place, as Children.toArray's `.0`, `.1`)
                if case .element(_, let k?, _)? = try? chunks.unwrap(item) { key = k }
                groups.append(.array([.number(Double(out.count - before)), .string(key)]))
            }
        }
        add(top, row: value)
        if !groups.isEmpty { kids = .array(groups) }
        return out
    }

    /// User client components also get `$nnDepth`: the depth of the segment whose layout or page renders them, for
    /// useSelectedLayoutSegment(s).
    private func clientNode(_ module: FlightModule, modulePath: String?, _ props: FlightObject, _ children: [NNNode],
                            _ ctx: Context, builtin: String?) -> NNNode {
        let ref = NNClientRef(id: module.id, modulePath: modulePath, exportName: module.exportName, builtin: builtin)
        if clientModuleKeys.insert(module.key).inserted { clientModules.append(ref) }
        var rest = props, data: NNObject = [:]
        if builtin == nil { // a user component's long lists of plain data go to JS as they are: kept as their JSON text
            // (most are text already, read so by FlightJSONReader; these are the others: outlined, with Flight's `$$`…)
            for (key, value) in props {
                guard case .array(let items) = value, items.count >= Self.jsonListMinimum, let text = FlightJSON.plainText(value) else { continue }
                data[key] = .tagged(type: NNValue.jsonType, value: text)
                rest[key] = nil
            }
        }
        let outer = erroredProp
        erroredProp = nil
        defer { erroredProp = outer }
        var props = plainProps(rest, ctx).merging(data) { $1 }
        if let erroredProp { return failNode(erroredProp) } // (the element throws the server's error)
        if builtin == nil {
            props["$nnDepth"] = .number(Double(ctx.depth))
            if let slot = ctx.slot { props["$nnInSlot"] = .array([.string(slot.name), .number(Double(slot.depth))]) }
        }
        return .client(ref, key: nil, props: props, children: children)
    }

    /// Props with the long plain lists the reader kept as text (`FlightJSONReader.plainListText`) read back as values.
    private static func listValues(_ props: FlightObject) -> FlightObject {
        props.contains { if case .tagged(NNValue.jsonType, _) = $0.value { true } else { false } } ? props.mapValues(\.listValues) : props
    }

    /// From this many items a list of plain data (numbers, strings, booleans, null, arrays and objects of them) in a
    /// user client component's props stays JSON text (`NNValue.jsonType`): the Shop's Search hands its island 5,000
    /// product summaries, 4.1 MB as Swift values for the page's lifetime against 0.66 MB of text, which is what JS
    /// receives anyway. Read natively only by native overrides, which get the values (`NNValue.materialized`).
    static let jsonListMinimum = 256

    /// exact-rules: Next's own client modules are recognised by the module map (their path below next/dist: Next's
    /// client reference manifest, NNModuleMap.nextInternals). A client module the map does not have (a payload parsed
    /// without the deployment's map, or of another build) falls back to the shapes and export names below that only
    /// Next's have: called once per module id and payload; the dev client logs a warning (NNDevClient), the Flight tests
    /// check it never happens with a build's own map. Android: FlightTreeBuilder.recognisedByShape (lockstep).
    nonisolated(unsafe) static var recognisedByShape: ((_ id: String, _ exportName: String) -> Void)?
    private var byShape: Set<String> = []

    /// Without a module map, prod ids are opaque numbers: recognise Next internals by shapes and export names
    /// that only they have.
    private func classifyByShape(_ module: FlightModule, _ props: FlightObject) -> Handling {
        if props["parallelRouterKey"] != nil {
            if case .element(let templateType, _, _)? = props["template"],
               case .clientModule(let template)? = try? chunks.unwrap(templateType) {
                templateIds.insert(template.key)
            }
            return .layoutRouter
        }
        if templateIds.contains(module.key) { return .templateOutlet }
        switch module.exportName {
        case "LoadingBoundaryProvider": return .loadingBoundary
        case "OutletBoundary", "ViewportBoundary", "MetadataBoundary", "RootLayoutBoundary", "IconMark": return .drop
        case "SegmentViewNode", "HTTPAccessFallbackBoundary": return .passthrough
        case "ClientPageRoot": return .clientPage
        case "ClientSegmentRoot": return .clientSegment
        default: return .island
        }
    }

    /// LayoutRouter renders the child segment for `parallelRouterKey` here, wrapped by its template.
    private func layoutRouter(_ props: FlightObject, _ ctx: Context) -> [NNNode] {
        let key = props["parallelRouterKey"].flatMap { $0.isNullish ? nil : $0.jsString } ?? "children"
        let childValue = ctx.segment?.child(key)
        // 16.3: the child's router state, [segment, {key: childState}, …]
        var childTree: FlightValue?
        if case .array(let state)? = settled(ctx.tree), state.count > 1, case .object(let slots)? = settled(state[1]) { childTree = slots[key] }
        var child = renderSegment(childValue ?? .undefined, key: key, depth: ctx.depth + 1, tree: childTree,
                                  slot: key == "children" ? ctx.slot : Slot(name: key, depth: ctx.depth + 1))

        // redirect() / notFound() / forbidden() / unauthorized() thrown while rendering the child arrive as E rows
        // with well-known digests; Next catches them in boundaries inside each LayoutRouter.
        if let digest = Self.routerErrorDigest(in: child) {
            let parts = digest.split(separator: ";", omittingEmptySubsequences: false).map(String.init)
            let part = { (i: Int) in i < parts.count ? parts[i] : "" }
            if let redirect = Self.redirectNode(digest) {
                child = [redirect]
            } else { // NEXT_HTTP_ERROR_FALLBACK;404|403|401
                let fallbackKey = switch part(1) {
                case "404": "notFound"
                case "403": "forbidden"
                default: "unauthorized"
                }
                if let fallback = props[fallbackKey], !fallback.isNullish {
                    child = toNodes(fallback, ctx)
                    head.append(.robotsNoindex) // (Next's boundary renders it with the fallback)
                }
            }
        }
        // loading.tsx of this segment = Suspense fallback around its slots: [loadingRsc, styles, scripts] from a
        // LoadingBoundaryProvider (Next ≥ 16.3) or seed[2] (older payloads).
        if let loadingValue = ctx.loading ?? ctx.segment?.loading, case .array(let loading)? = try? chunks.unwrap(loadingValue),
           let fallback = loading.first, !fallback.isNullish {
            child = [.suspense(fallback: toNodes(fallback, ctx), children: child)]
        }
        // error.tsx of this segment (Next's ErrorBoundary, outside the loading boundary): an error thrown below and not
        // caught closer renders the error component; props.error is the caught error, its only child the error node.
        // The boundary keeps the component (`errorComponent`): a client component that throws while rendering renders it
        // in the segment's place too (NNScreenController.showClientError).
        var errorComponent: NNValue?
        if let error = props["error"], case .clientModule(let module)? = try? chunks.unwrap(error) {
            let path = moduleMap.resolve(id: module.id).path
            errorComponent = .object(["id": .string(module.id), "export": .string(module.exportName), "path": path.map(NNValue.string) ?? .null])
            if let caught = Self.caughtError(in: child) {
                let digest: String? = if case .error(_, let d, _) = caught { d } else { nil }
                child = [clientNode(module, modulePath: path, ["error": .tagged(type: "Error", value: digest ?? "")], [caught], ctx, builtin: nil)]
            }
        }
        // template: by default <RenderFromTemplateContext/>; a user template.tsx renders its own tree around it.
        var userTemplate = false
        if let template = props["template"], !template.isNullish {
            if case .element(_, _, let p)? = settled(template), p["children"] == nil {} else { userTemplate = true }
            var templateCtx = ctx
            templateCtx.templateChildren = child
            child = toNodes(template, templateCtx)
        }
        // the child segment's boundary, outermost (its template remounts with it)
        var name: FlightValue?
        if transport { name = segmentName(childValue) } else if case .array(let state)? = settled(childTree) { name = state.first }
        var marker = segmentMarker(slot: key, segment: name, depth: ctx.depth + 1, children: child)
        if let errorComponent, case .element(let tag, let k, var p, let c) = marker {
            p["errorComponent"] = errorComponent
            marker = .element(tag: tag, key: k, props: p, children: c)
        }
        // (a user template.tsx around the content: a request that starts at this segment would lose it, NNSegments.refetchDepth)
        if userTemplate, case .element(let tag, let k, var p, let c) = marker {
            p["template"] = .bool(true)
            marker = .element(tag: tag, key: k, props: p, children: c)
        }
        // an island below can throw notFound() / forbidden() / unauthorized() (next/navigation) while rendering: the
        // boundary keeps the fallbacks it renders then, by status (NNScreenController.showClientError)
        if case .element(let tag, let k, var p, let c) = marker {
            var fallbacks: NNObject = [:]
            for (status, name) in [("404", "notFound"), ("403", "forbidden"), ("401", "unauthorized")] {
                if let f = props[name], !f.isNullish {
                    let shown = metadata, shownHead = head // (kept, not shown: its <title> is not the page's)
                    fallbacks[status] = .nodes(toNodes(f, ctx))
                    metadata = shown
                    head = shownHead
                }
            }
            if !fallbacks.isEmpty {
                p["httpFallbacks"] = .object(fallbacks)
                marker = .element(tag: tag, key: k, props: p, children: c)
            }
        }
        return [marker]
    }

    /// Next's server tree has an HTTPAccessFallbackBoundary of its own only around a root layout with `children` and
    /// another slot (create-component-tree.js: "a hack to support unmatched parallel routes"): a slot's notFound() /
    /// forbidden() / unauthorized() is caught by no LayoutRouter (only `children` gets the fallbacks) and replaces the
    /// whole root layout with this boundary's fallback, the root layout around the root not-found (Chrome shows the 404,
    /// the `@children` page is not rendered). Other boundaries live inside LayoutRouter (`layoutRouter`).
    private func httpAccessFallbackBoundary(_ props: FlightObject, _ ctx: Context) -> [NNNode] {
        let start = head.count, initial = metadata
        var children: [NNNode] = []
        render(props["children", default: .undefined], ctx, into: &children)
        guard let digest = Self.routerErrorDigest(in: children), digest.hasPrefix("NEXT_HTTP_ERROR_FALLBACK;") else { return children }
        let key = switch digest.dropFirst("NEXT_HTTP_ERROR_FALLBACK;".count) {
        case "404": "notFound"
        case "403": "forbidden"
        default: "unauthorized"
        }
        guard let fallback = props[key], !fallback.isNullish else { return children }
        // The rejected tree's head is unmounted too. The replacement layout's
        // own title precedes the route metadata title in the resolved document.
        head.removeSubrange(start...)
        metadata = initial
        head.append(.robotsNoindex)
        let nodes = toNodes(fallback, ctx)
        if head.dropFirst(start).contains(where: { $0.tag == "title" }) {
            let titles = head.prefix(start).filter { $0.depth < 0 && $0.tag == "title" }
            head.removeAll { $0.depth < 0 && $0.tag == "title" }
            head.append(contentsOf: titles)
        }
        return nodes
    }

    /// A head element (or an inline <script> / <style>) as an inert node with its HTML attributes, where Chrome's DOM has
    /// it: in the head when React hoists it (title, meta, link, base, an async script with a src, a style with href and
    /// precedence) or it is in the layout's <head> / the route's metadata; else in <body>. React's resources (stylesheet
    /// links, async scripts) are one element per href (`resourceKey`). Keep the decoded text of a hoisted style for
    /// document.head reads. It stays inert, the style table already applies its rules. `preload`: ReactDOM.preload's link (next/script), one per href.
    private func keepInert(_ tag: String, _ props: FlightObject, _ ctx: Context, preload: Bool = false) {
        func attr(_ name: String) -> String? { settled(props[name])?.stringValue }
        let hoisted = switch tag {
        case "script": Self.isTruthy(settled(props["async"]) ?? .null) && attr("src") != nil
        case "style": attr("href") != nil && attr("precedence") != nil
        // React's isHostHoistableType: a link needs rel and href, a stylesheet link a precedence; else it stays in place
        case "link": attr("rel") != nil && !(attr("href") ?? "").isEmpty && (attr("rel") != "stylesheet" || attr("precedence") != nil)
        default: true
        }
        var attrs: NNObject = [:]
        for (key, value) in props where key != "children" && key != "dangerouslySetInnerHTML" && !key.hasPrefix("on") {
            let name = switch key {
            case "className": "class"
            case "htmlFor": "for"
            case "httpEquiv": "http-equiv"
            case "acceptCharset": "accept-charset"
            default: key.lowercased()
            }
            switch settled(value) {
            case .string(let s)?: attrs[name] = .string(s)
            case .number(let n)?: attrs[name] = .string(FlightJSON.numberString(n))
            case .bool(true)?: attrs[name] = .string("")
            default: break
            }
        }
        // React's resources carry their precedence (a <style>'s href too) as data-* attributes at the end, the rest in
        // order (react-dom stylesheetPropsFromRawProps; a style resource's `data-href`): Chrome's DOM, so `outerHTML`
        // and `[data-precedence]` queries
        if hoisted && (tag == "link" && attr("rel") == "stylesheet" || tag == "style") {
            let href = tag == "style" ? attrs.removeValue(forKey: "href") : nil
            let precedence = attrs.removeValue(forKey: "precedence")
            if let href { attrs["data-href"] = href }
            if let precedence { attrs["data-precedence"] = precedence }
        }
        if let key = Self.resourceKey(tag, attrs, preload: preload),
           head.contains(where: { if case .element(tag, _, let p, _) = $0.node { Self.resourceKey(tag, p, preload: true) == key } else { false } }) {
            return
        }
        let text = settled(props["dangerouslySetInnerHTML"])?.member("__html").stringValue
            ?? settled(props["children"])?.stringValue
            ?? textOf(props["children", default: .undefined], ctx)
        let inBody = ctx.place.map { $0 == .body } ?? (!ctx.inHead && !hoisted)
        head.append(NNHeadItem(node: .element(tag: tag, key: nil, props: attrs, children: text.isEmpty ? [] : [.text(text)]),
                               inBody: inBody, depth: ctx.inHead ? -1 : ctx.depth))
    }

    /// The key React dedupes a head element by (react-dom's getResource / preload), nil for the rest: a stylesheet link
    /// with precedence by href, an async script by src, a `<style href precedence>` by href (its attributes as keepInert
    /// renamed them: `data-precedence`, `data-href`), ReactDOM.preload's link by href (it skips a preload link the document has). Other links are one element each (an icon and an
    /// apple-touch-icon of one URL, canonical and alternate of one URL: Chrome has both).
    private static func resourceKey(_ tag: String, _ attrs: NNObject, preload: Bool) -> String? {
        switch tag {
        case "link":
            guard let href = attrs["href"]?.string, let rel = attrs["rel"]?.string,
                  rel == "stylesheet" && attrs["data-precedence"] != nil || rel == "preload" && preload else { return nil }
            return rel + " " + href
        case "script": return attrs["async"] != nil ? attrs["src"]?.string : nil
        case "style": return attrs["data-precedence"] != nil ? attrs["data-href"]?.string : nil
        default: return nil
        }
    }

    /// next/script in the app router (next/dist/client/script.js), as Chrome's DOM has it once Next's runtime ran:
    /// React's preload of its src in the head (beforeInteractive, afterInteractive) and the `<script>` Next adds with its
    /// props as attributes and `data-nscript` (in the head for beforeInteractive, else in <body>). (What runs it: nextScript.)
    /// next/script: its elements kept inert as Chrome's DOM has them (keepNextScript); `afterInteractive` (the default)
    /// and `lazyOnload` scripts run in JS, as an island of next/script's shim (runtime/shims/next-script.js: Next's
    /// client loader) with the inline code as its `children` text (never shown). One in the layout's <head> (park-ui's
    /// analytics) goes first in <body>: what the head holds is never shown, and Chrome runs it from <body> too.
    private func nextScript(_ module: FlightModule, modulePath: String?, _ props: FlightObject, _ ctx: Context, into out: inout [NNNode]) {
        keepNextScript(props, ctx)
        let strategy = settled(props["strategy"])?.stringValue ?? "afterInteractive"
        var rest = props
        let children = rest.removeValue(forKey: "children") ?? .undefined
        guard strategy == "afterInteractive" || strategy == "lazyOnload" else {
            return out.append(clientNode(module, modulePath: modulePath, rest, toNodes(children, ctx), ctx, builtin: "next/script"))
        }
        let text = textOf(children, ctx)
        if !text.isEmpty { rest["children"] = .string(text) }
        let node = clientNode(module, modulePath: modulePath, rest, [], ctx, builtin: nil)
        if ctx.inHead || ctx.place == .head { headScripts.append(node) } else { out.append(node) }
    }

    private func keepNextScript(_ props: FlightObject, _ ctx: Context) {
        let strategy = settled(props["strategy"])?.stringValue ?? "afterInteractive"
        guard strategy != "worker" else { return }
        var inner = ctx
        inner.place = .head
        if let src = settled(props["src"])?.stringValue, strategy == "beforeInteractive" || strategy == "afterInteractive" {
            var link: FlightObject = ["rel": .string("preload"), "as": .string("script"), "href": .string(src)]
            for key in ["integrity", "crossOrigin"] { if let v = props[key] { link[key] = v } }
            keepInert("link", link, inner, preload: true)
        }
        // its `stylesheets`: ReactDOM.preinit's links (as: "style") in the head, as React renders them (not applied)
        if case .array(let sheets)? = settled(props["stylesheets"]) {
            for case .string(let href) in sheets { keepInert("link", ["rel": .string("stylesheet"), "href": .string(href), "precedence": .string("default")], inner) }
        }
        var attrs = props
        for key in ["strategy", "stylesheets", "onLoad", "onReady", "onError"] { attrs[key] = nil }
        attrs["data-nscript"] = .string(strategy)
        inner.place = strategy == "beforeInteractive" ? .head : .body
        keepInert("script", attrs, inner)
    }

    private func textOf(_ value: FlightValue, _ ctx: Context) -> String {
        var c = ctx
        c.inHead = false
        return toNodes(value, c).reduce(into: "") { if case .text(let s) = $1 { $0 += s } }
    }

    // MARK: - Props

    /// Props → `NNValue`; elements inside props (fallbacks, icons, …) become `.nodes`.
    private func plainProps(_ props: FlightObject, _ ctx: Context) -> NNObject {
        var out: NNObject = [:]
        out.reserveCapacity(props.count)
        for (k, v) in props {
            let p = plain(v, ctx)
            if case .undefined = p { continue }
            out[k] = p
        }
        return out
    }

    private func plain(_ value: FlightValue, _ ctx: Context) -> NNValue {
        let via = entering
        entering = nil
        switch value {
        case .null: return .null
        case .undefined: return .undefined
        case .bool(let b): return .bool(b)
        case .number(let n): return .number(n)
        case .string(let s): return .string(s)
        case .array(let a):
            guard let id = Self.storage(a) else { return .array([]) }
            return converting(id, via) { .array(a.map { plain($0, ctx) }) }
        case .object(let o):
            guard let id = Self.storage(o) else { return .object(plainProps(o, ctx)) }
            return converting(id, via) { .object(plainProps(o, ctx)) }
        case .element: return .nodes(toNodes(value, ctx))
        case .ref(let r): return plainRef(r, ctx)
        case .symbol(let name): return .tagged(type: "Symbol", value: name)
        case .tagged(let type, let v): return .tagged(type: type, value: v)
        case .clientModule(let m): return .tagged(type: "ClientReference", value: m.key)
        case .stream: return .tagged(type: "Stream", value: "")
        case .binary(let tag): return .tagged(type: "Binary", value: String(UnicodeScalar(tag)))
        }
    }

    private static func refKey(_ r: FlightRef) -> String { ([String(r.id, radix: 16)] + r.path).joined(separator: ":") }

    /// A parsed object or array (identity `id`) converted on the open stack. Met again inline while open (a copy of an
    /// object that holds it: `{a, b}` with `a.b = b`, `b.a = a`, prop `b` refers to `a:b`, whose `a` holds `b` inline)
    /// it is a `Cycle` to it, keyed by the reference it was entered through; closed on, it carries `$nnId` (an array as
    /// `{"$nnId", "$nnArr"}`: islands.js). Android: FlightTreeBuilder.kt converting (lockstep).
    private func converting(_ id: UnsafeRawPointer, _ via: FlightRef?, _ convert: () -> NNValue) -> NNValue {
        if let i = open.lastIndex(where: { $0.storage == id }), let k = open[i].key ?? open[i].via.map(Self.refKey) {
            open[i].key = k
            return .tagged(type: "Cycle", value: k)
        }
        open.append((id, nil, via))
        let out = convert()
        guard let k = open.removeLast().key else { return out }
        if case .object(var o) = out { o["$nnId"] = .string(k); return .object(o) }
        return .object(["$nnId": .string(k), "$nnArr": out])
    }

    private func plainRef(_ r: FlightRef, _ ctx: Context) -> NNValue {
        do throws(Failure) {
            let v = try chunks.deref(r)
            switch r.kind {
            case .server: return try serverReference(chunks.unwrap(v))
            case .map: return .tagged(type: "Map", value: plain(v, ctx).flightJSON.text)
            case .set: return .tagged(type: "Set", value: plain(v, ctx).flightJSON.text)
            case .formData: return .tagged(type: "FormData", value: plain(v, ctx).flightJSON.text)
            case .iterator: return .tagged(type: "Iterator", value: plain(v, ctx).flightJSON.text)
            case .blob: return .tagged(type: "Blob", value: "")
            case .error: return .tagged(type: "Error", value: "")
            case .lazy: return .nodes(toNodes(v, ctx))
            case .promise: return promise(r, ["status": .string("fulfilled"), "value": plain(v, ctx)])
            case .model, .debug:
                // (the key string only for a cycle: lists of cards reference their items by path, 50k references a page)
                let key = { Self.refKey(r) }
                if let id = Self.storage(v), let i = open.lastIndex(where: { $0.storage == id }) {
                    let k = open[i].key ?? key() // (a value being converted: the reference closes on it)
                    open[i].key = k
                    return .tagged(type: "Cycle", value: k)
                }
                if expanding.contains(where: { $0.id == r.id && $0.path == r.path }) { let k = key(); cycled.insert(k); return .tagged(type: "Cycle", value: k) }
                expanding.append(r)
                entering = r
                var out = plain(v, ctx)
                expanding.removeLast()
                if !cycled.isEmpty, case .object(var o) = out, cycled.remove(key()) != nil { o["$nnId"] = .string(key()); out = .object(o) }
                return out
            }
        } catch {
            switch error {
            case .pending(let id):
                sawPending = true
                if !chunks.has(id) { missedRow = true }
                if r.kind == .promise { return promise(r, ["status": .string("pending")]) }
                return .tagged(type: "Pending", value: String(id, radix: 16))
            case .error(_, let digest, let message):
                if r.kind == .promise {
                    var reason: NNObject = ["message": .string(message ?? digest ?? "server error")]
                    if let digest { reason["digest"] = .string(digest) }
                    return promise(r, ["status": .string("rejected"), "reason": .object(reason)])
                }
                // a lazy element ($L) throws only where it is rendered (React's createLazyChunkWrapper): the error
                // node in its place; a model reference errors the element that holds it (React taint)
                if r.kind == .lazy { return .nodes([failNode(error)]) }
                if erroredProp == nil { erroredProp = error }
                return .tagged(type: "Error", value: digest ?? "")
            }
        }
    }

    /// A `$@` reference (a Promise a Server Component passed unawaited): `{"$nnPromise": "<row>", status, value |
    /// reason}`, which islands revive as a thenable React's `use()` reads (runtime/promises.js, keyed per screen); a
    /// pending one settles in a later snapshot of the stream. Android: FlightTreeBuilder.kt promise (lockstep).
    private func promise(_ r: FlightRef, _ state: NNObject) -> NNValue {
        var o = state
        o["$nnPromise"] = .string(String(r.id, radix: 16))
        return .object(o)
    }

    /// `{id, bound}` (`$h` row): `ServerAction` = id, or `BoundServerAction` = "id\n" + the bound arguments as the
    /// JSON React's encodeReply sends back (what a form needs for `$ACTION_REF_…`, and an island to call it).
    private func serverReference(_ row: FlightValue) throws(Failure) -> NNValue {
        let id = row.member("id").stringValue ?? ""
        guard case .array(let bound) = try chunks.unwrap(row.member("bound")), !bound.isEmpty else {
            return .tagged(type: "ServerAction", value: id)
        }
        return .tagged(type: "BoundServerAction", value: id + "\n" + (try reply(.array(bound))).text)
    }

    /// Plain values in the reply encoding (the `$` encodings the server emits too); other values (elements,
    /// streams…) are not supported as bound arguments and become undefined.
    private func reply(_ value: FlightValue) throws(Failure) -> FlightJSON {
        switch try chunks.unwrap(value) {
        case .null: return .null
        case .bool(let b): return .bool(b)
        case .number(let n): return .number(n)
        case .string(let s): return .string(s.hasPrefix("$") ? "$" + s : s)
        case .tagged("Date", let iso): return .string("$D" + iso)
        case .tagged("BigInt", let digits): return .string("$n" + digits)
        case .tagged("Number", let n): return .string("$" + n)
        case .array(let items):
            var out: [FlightJSON] = []
            for item in items { out.append(try reply(item)) }
            return .array(out)
        case .object(let members):
            var out: [String: FlightJSON] = [:]
            for (k, v) in members { out[k] = try reply(v) }
            return .object(out)
        default: return .string("$undefined")
        }
    }

    // MARK: - Helpers

    /// Values the tree does not render but React reads (a dropped boundary's children: the metadata outlet's `$@`
    /// promise; row 0's router fields): a row they reference that never came is a `missedRow` too, as React's client
    /// rejects such a chunk with "Connection closed." when it is read after the stream closed (react-server-dom's
    /// `getChunk` once `_closed`), and the nearest error boundary shows. Dev's debug rows are not followed.
    private func reach(_ value: FlightValue) {
        switch value {
        case .array(let items): items.forEach(reach)
        case .object(let members): members.forEach { reach($0.value) }
        case .element(let type, _, let props): reach(type); props.forEach { reach($0.value) }
        case .ref(let r):
            guard r.kind != .debug, reached.insert(r.id).inserted else { return }
            guard chunks.has(r.id) else { missedRow = true; return }
            if let v = try? chunks.value(of: r.id) { reach(v) }
        default: break
        }
    }

    /// The first redirect() / notFound() / forbidden() / unauthorized() row, or app error (`isAppDigest`), a dropped
    /// boundary's children reference (the metadata outlet's `$@` promise when generateMetadata threw), as an error
    /// node; nil without one.
    /// Android: FlightTreeBuilder.kt droppedRouterError (lockstep).
    private func droppedRouterError(_ value: FlightValue, _ depth: Int) -> NNNode? {
        guard depth < 8 else { return nil }
        switch value {
        case .array(let items): return items.lazy.compactMap { self.droppedRouterError($0, depth) }.first
        case .object(let members): return members.keys.sorted().lazy.compactMap { self.droppedRouterError(members[$0]!, depth) }.first
        case .element(_, _, let props): return props.keys.sorted().lazy.compactMap { self.droppedRouterError(props[$0]!, depth) }.first
        case .ref(let r) where r.kind != .debug:
            do throws(Failure) {
                return droppedRouterError(try chunks.value(of: r.id), depth + 1)
            } catch {
                // (an app's own error too, a numeric digest: generateMetadata's throw reaches the page's error.tsx or
                // global-error.js, as Next's outlet rethrows it inside the page; not Next's internal digests)
                if case .error(let id, let digest?, let message) = error, Self.isRouterDigest(digest) || Self.isAppDigest(digest) {
                    return .error(chunk: String(id, radix: 16), digest: digest, message: message)
                }
                return nil
            }
        default: return nil
        }
    }

    private func failNode(_ failure: Failure) -> NNNode {
        switch failure {
        case .pending(let id):
            if !chunks.has(id) { missedRow = true }
            return pendingNode(String(id, radix: 16))
        case .error(let id, let digest, let message): return .error(chunk: String(id, radix: 16), digest: digest, message: message)
        }
    }

    private func pendingNode(_ chunk: String) -> NNNode {
        sawPending = true
        return .pending(chunk: chunk)
    }

    /// React keys (tuple slot 2) stay on a lone host/client result, for native reconciliation across refetches
    /// (HMR/OTA). Unkeyed elements, the common case, render straight into `out`.
    private func appendKeyed(_ key: String?, into out: inout [NNNode], _ render: (inout [NNNode]) -> Void) {
        guard let key else { return render(&out) }
        var nodes: [NNNode] = []
        render(&nodes)
        if nodes.count == 1 {
            switch nodes[0] {
            case let .element(tag, _, props, children): nodes[0] = .element(tag: tag, key: key, props: props, children: children)
            case let .client(ref, _, props, children): nodes[0] = .client(ref, key: key, props: props, children: children)
            default: break
            }
        }
        for node in nodes { Self.append(node, to: &out) }
    }

    /// Adjacent strings are separate React children but one text run natively.
    private static func append(_ node: NNNode, to out: inout [NNNode]) {
        if case .text(let s) = node, case .text(let previous)? = out.last {
            out[out.count - 1] = .text(previous + s)
        } else {
            out.append(node)
        }
    }

    static func isRouterDigest(_ digest: String) -> Bool {
        digest.hasPrefix("NEXT_REDIRECT;") || digest.hasPrefix("NEXT_HTTP_ERROR_FALLBACK;")
    }

    /// An app's own server error: Next's digest is a hash of it (digits); its internal ones are names.
    static func isAppDigest(_ digest: String) -> Bool { !digest.isEmpty && digest.allSatisfy(\.isASCII) && digest.allSatisfy(\.isNumber) }

    /// First redirect / HTTP-fallback digest in a subtree, not crossing Suspense (those resolve independently).
    /// The redirect node of a `NEXT_REDIRECT;replace;/about;307;` digest (the URL may hold `;`: Next's
    /// getURLFromRedirectError), else nil.
    static func redirectNode(_ digest: String) -> NNNode? {
        let parts = digest.split(separator: ";", omittingEmptySubsequences: false).map(String.init)
        guard parts[0] == "NEXT_REDIRECT" else { return nil }
        let part = { (i: Int) in i < parts.count ? parts[i] : "" }
        return .redirect(url: parts.count > 4 ? parts[2..<(parts.count - 2)].joined(separator: ";") : part(2), mode: part(1),
                         status: Int(parts.count > 4 ? parts[parts.count - 2] : part(3)) ?? 0)
    }

    static func routerErrorDigest(in nodes: [NNNode]) -> String? {
        for node in nodes {
            switch node {
            case .error(_, let digest?, _) where digest.hasPrefix("NEXT_REDIRECT;") || digest.hasPrefix("NEXT_HTTP_ERROR_FALLBACK;"):
                return digest
            case .element(_, _, _, let children), .client(_, _, _, let children), .suspense(_, let children):
                // Suspense catches no errors: notFound() in an async child behind <Suspense> reaches the boundary
                if let digest = routerErrorDigest(in: children) { return digest }
            default:
                continue
            }
        }
        return nil
    }

    /// redirect() / notFound() / forbidden() / unauthorized() or an error an error boundary catches, in `nodes`: what
    /// the LayoutRouter above a segment handles, which an answer that starts below it lacks (NNRouter.refresh; Android
    /// FlightTreeBuilder.unhandledError).
    static func unhandledError(in nodes: [NNNode]) -> Bool { routerErrorDigest(in: nodes) != nil || caughtError(in: nodes) != nil }

    /// The first error an error boundary around `nodes` catches: not redirect() / notFound() / forbidden() /
    /// unauthorized() (the router's), not inside a boundary that caught it already; Suspense content included.
    static func caughtError(in nodes: [NNNode]) -> NNNode? {
        for node in nodes {
            switch node {
            case .error(_, let digest, _):
                if let digest, digest.hasPrefix("NEXT_REDIRECT;") || digest.hasPrefix("NEXT_HTTP_ERROR_FALLBACK;") { continue }
                return node
            case .client(_, _, let props, _) where isErrorFallback(props):
                continue
            case .element(_, _, _, let children), .client(_, _, _, let children), .suspense(_, let children):
                if let error = caughtError(in: children) { return error }
            default:
                continue
            }
        }
        return nil
    }

    private static func isErrorFallback(_ props: NNObject) -> Bool {
        if case .tagged("Error", _)? = props["error"] { return true }
        return false
    }

    /// The error an error.tsx client node shows (an error boundary that caught one), else nil.
    static func caughtError(props: NNObject, children: [NNNode]) -> (digest: String?, message: String?)? {
        guard isErrorFallback(props), children.count == 1, case .error(_, let digest, let message) = children[0] else { return nil }
        return (digest, message)
    }

    private static func isTruthy(_ v: FlightValue) -> Bool {
        switch v {
        case .null, .undefined, .bool(false), .number(0), .string(""): return false
        default: return true
        }
    }
}

/// Insertion-ordered list without duplicates (the reference's `Set` of URLs).
private struct UniqueList {
    private(set) var items: [String] = []
    private var seen: Set<String> = []

    mutating func insert(_ s: String) {
        if seen.insert(s).inserted { items.append(s) }
    }
}

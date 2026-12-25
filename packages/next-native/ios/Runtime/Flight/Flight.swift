// Flight (React Server Components payload) → NNRoutePayload.
//
// A Swift port of docs/research/flight-parser-reference.ts for Next 16.3 and 16.4 (React 19.2/19.3) payloads:
// prerendered `.rsc` files, `next start` responses (static and streamed dynamic) and `next dev` responses.
// Foundation only.
//
//     let map = try NNModuleMap(json: moduleMapData)               // nn/module-map.json (SPEC §4.2); nil also works
//     let payload = try Flight.parse(data, moduleMap: map)         // whole payload
//
//     let parser = FlightStreamParser(moduleMap: map)              // streaming
//     parser.feed(bytes)            // any chunking, as bytes arrive
//     render(parser.snapshot())     // best tree so far; rows not received yet are `.pending`
//     parser.finish()               // at end of stream, then a last snapshot()
//     (a stream that ends inside a row was cut short: that row is never parsed, and Flight.parse / finalPayload throw
//     `.truncated`; snapshots show the whole rows received)
//
// Layers: FlightTokenizer (bytes → rows; `T` rows sliced by byte length), FlightChunkTable (rows → chunks; JSON
// parsed on first access), FlightJSONReader (row JSON → FlightValue with `$` encodings revived, references left
// unresolved), FlightTreeBuilder (Next App Router semantics → NNNode).
//
// Tree (see NNNode.swift): `html` → `body` → … host elements; text with adjacent strings merged; `.client` for user
// client components and for next/image, next/link, next/form, next/script (`builtin` set). Next internals are
// substituted (LayoutRouter → the child segment, wrapped by its template and by `loading.tsx` as `.suspense`), passed
// through (error boundaries, dev SegmentViewNode) or dropped (Outlet/Viewport/Metadata boundaries, IconMark,
// global-error); a `"use client"` page or layout becomes a `.client` node for its component. `<link>`, `<script>`,
// `<title>`, `<meta>`, `<style>` and `hidden` elements never become nodes: they fill `resources` and `metadata`.
// Suspense → `.suspense`; missing or halted rows → `.pending(chunk)`, a parallel slot absent from the payload →
// `.pending("slot:<key>")`; `E` rows → `.error`; `redirect()` → `.redirect`; `notFound()` / `forbidden()` /
// `unauthorized()` → the LayoutRouter's fallback UI; any other error below an `error.tsx` → that error component's
// `.client` node with `props.error = .tagged("Error", digest)` and the `.error` node as its only child. User client
// components carry `props["$nnDepth"]`, the depth of the segment that renders them (root layout 0). Element keys are
// kept on host and client nodes.
//
// Cache Components (16.4): a leading `~` / `#` marker byte (partial / complete response) is stripped into `isPartial`;
// transport payloads also give `staleTime` (`s`), `needsRuntimeRequest` (`u`), `isFallback` (`f`) and `routeTree` (segments
// with prefetch hints). Static shells and prefetch responses are ordinary trees whose dynamic holes are `.pending`.
//
// Props: `$undefined` members are dropped (`.undefined` remains only inside arrays); Date, BigInt, Infinity/NaN/-0,
// Symbol → `.tagged`; server action (`$h`) → `.tagged("ServerAction", id)`, or with bound arguments
// `.tagged("BoundServerAction", id + "\n" + their JSON in React's reply encoding)`; Map/Set/FormData/Iterator →
// `.tagged(type, json)` where `json` is the entries/values array as FlightJSON text; React elements →
// `.nodes`; a promise (`$@`) → `.object({"$nnPromise": "<row>", status, value | reason})`; another
// unresolved reference → `.tagged("Pending", chunkHex)`; errored → `.tagged("Error", digest)`;
// ClientReference → `.tagged("ClientReference", "id#export")`; Stream/Blob → `.tagged(type, "")`;
// typed array → `.tagged("Binary", tag)`.
//
// Limitations:
// - Only the first FlightDataPath (16.3) or the topmost segment with output (16.4 transport tree) is rendered, and
//   where it sits in the route is not exposed: request full trees (never send `Next-Router-State-Tree`), as SPEC §4.2
//   prescribes. Segment prefetch files parse but are not meant for rendering.
// - Without a module map, prod client ids stay opaque: Next internals are still recognised by shape and export name,
//   but next/image and next/link become plain islands with `modulePath == nil`.
// - Stream (`X`/`R`) values, typed-array contents and dev debug rows are not surfaced (nor non-plain bound
//   arguments of server actions); dev `$E` function sources are never evaluated. Unpaired UTF-16 surrogates become U+FFFD.
//   A parser made with `debugRequest` (the dev inspector) keeps each dev element's owner and stack row ids as
//   `props["$nnDebug"]` (FlightDebugSlots); the rows themselves come from React's debug channel.
// - `isComplete` is false while anything the builder reached is pending (also halted prerender rows).
// - Not thread-safe: use a parser from one thread or queue. NNRoutePayload is a Sendable value.

import Foundation

public enum Flight {
    /// The deployment id of a payload, where Next's own client meets it: the `?dpl=<id>` of the chunk URLs of its `I`
    /// rows (the chunks Next's client loads, `assetPrefix` included) or of a same-origin `:HL` preload hint (Next's CSS;
    /// Next's shared/lib/deployment-id.js puts the id on both). Nil when none has one. An app with a `deploymentId`
    /// (next.config, `NEXT_DEPLOYMENT_ID`: Vercel's skew protection) gets no build id `b` in row 0 (app-render's
    /// maybeAppendBuildIdToRSCPayload), and a static export's host sends no `x-nextjs-deployment-id`: these URLs are
    /// what names its deployment (client-only-apps fix: such an export never updated). The page's data (element props,
    /// another site's `<img src=".../_next/static/x?dpl=">`) never names it (limits-known-bugs). The caller checks the
    /// id (`NNDeploymentPolicy.isValidKey`, a key compare).
    public static func assetDeployment(_ payload: Data) -> String? {
        let chunks = FlightChunkTable()
        var tokenizer = FlightTokenizer()
        tokenizer.feed([UInt8](payload), chunks.add)
        return chunks.deploymentId
    }

    /// The `?dpl=` of an `I` row's chunk URL: webpack writes them relative to Next's asset prefix (`static/chunks/…`:
    /// its client puts `<assetPrefix>/_next/` in front), Turbopack root-relative or absolute.
    static func chunkDeployment(_ url: String) -> String? {
        urlDeployment(url.hasPrefix("static/") ? "/_next/" + url : url)
    }

    /// The `?dpl=` / `&dpl=` value of a Next asset URL (`…/_next/static/…`, any basePath / assetPrefix in front), nil
    /// for other URLs or an empty id.
    static func urlDeployment(_ url: String) -> String? {
        guard let at = url.range(of: "/_next/static/"),
              let q = url.range(of: "?dpl=", range: at.upperBound..<url.endIndex) ?? url.range(of: "&dpl=", range: at.upperBound..<url.endIndex) else { return nil }
        let id = url[q.upperBound...].prefix { $0 != "&" && $0 != "#" }
        return id.isEmpty ? nil : String(id)
    }

    /// Parses a complete payload. Throws when row 0 is missing or is not a route payload object, and when the bytes end
    /// inside a row (`.truncated`: a response cut short).
    public static func parse(_ data: Data, moduleMap: NNModuleMap?) throws -> NNRoutePayload {
        try parse(FlightDataBytes(data), moduleMap: moduleMap)
    }

    /// Parses a complete payload whose bytes stay readable: the rows of long lists are not parsed now
    /// (`NNNode.lazyRows`) and keep only their range in `bytes`.
    /// `varyParams`: also read the params its segments read (`NNRoutePayload.varyParams`; prefetches only: a walk of
    /// every segment).
    public static func parse(_ bytes: FlightPayloadBytes, moduleMap: NNModuleMap?, varyParams: Bool = false) throws -> NNRoutePayload {
        try FlightStack.run { () throws(FlightPayloadError) in // the parser's row cache is freed there too
            let parser = FlightStreamParser(moduleMap: moduleMap)
            parser.feed(bytes.read(0..<bytes.count))
            parser.finish()
            return try parser.finalPayload(keeping: bytes, varyParams: varyParams)
        }
    }

    /// Only the page segment of a shell prefix, for reuse under a cached layout.
    static func pageShell(_ bytes: [UInt8], length: Int, moduleMap: NNModuleMap?) throws -> NNRoutePayload {
        try FlightStack.run { () throws(FlightPayloadError) in
            var tokenizer = FlightTokenizer()
            let chunks = FlightChunkTable()
            // The embedded prefetch stream's stage lengths exclude its partial
            // marker (Next strips it before decoding response.p).
            let marker = bytes.first == 126 || bytes.first == 35 ? 1 : 0
            guard length > 0, length <= bytes.count - marker else { throw .truncated }
            tokenizer.feed(Array(bytes.dropFirst(marker).prefix(length)), chunks.add)
            guard !tokenizer.isCut else { throw .truncated }
            let builder = FlightTreeBuilder(chunks: chunks, moduleMap: moduleMap ?? .empty)
            builder.pageOnly = true
            return try builder.build()
        }
    }

    /// A live response of the server (a Server Action's): as `parse`, and a reference to a row it never sent (unless it
    /// says it is partial, `~`) or no row 0 means it was cut between rows: `.truncated` (FlightStreamParser.finalPayload's
    /// `response`; Android Flight.parseResponse).
    public static func parseResponse(_ data: Data, moduleMap: NNModuleMap?) throws -> NNRoutePayload {
        try FlightStack.run { () throws(FlightPayloadError) in
            let parser = FlightStreamParser(moduleMap: moduleMap)
            parser.feed(data)
            parser.finish()
            return try parser.finalPayload(keeping: FlightDataBytes(data), response: true)
        }
    }

    /// The payload as its route looks while segments deeper than `depth` load: they are pending, so the loading.tsx
    /// of the segment at `depth` shows (a route's instant loading state, from a payload of the same route).
    public static func parseLoadingState(_ data: Data, moduleMap: NNModuleMap?, depth: Int) throws -> NNRoutePayload {
        try parseLoadingState(FlightDataBytes(data), moduleMap: moduleMap, depth: depth)
    }

    public static func parseLoadingState(_ bytes: FlightPayloadBytes, moduleMap: NNModuleMap?, depth: Int) throws -> NNRoutePayload {
        try FlightStack.run { () throws(FlightPayloadError) in
            let parser = FlightStreamParser(moduleMap: moduleMap)
            parser.feed(bytes.read(0..<bytes.count))
            parser.finish()
            return try parser.finalPayload(keeping: bytes, pendingBelow: depth)
        }
    }
}

public enum FlightPayloadError: Error, Equatable {
    /// Row 0 never arrived (empty, truncated or non-Flight input).
    case missingRoot
    /// Row 0 is malformed, an error row, or not an object.
    case invalidRoot(String)
    /// The bytes end inside a row: a response cut short (React ends every row), never rendered (flight-resilience).
    case truncated
}

extension FlightPayloadError: LocalizedError {
    public var errorDescription: String? {
        switch self {
        case .missingRoot: "The server's response has no route payload."
        case .invalidRoot(let reason): "The server's response is not a route payload (\(reason))."
        case .truncated: "The server's response was cut short."
        }
    }
}

/// Incremental parser for streamed responses (`URLSession` delegate data, `bytes(for:)` chunks).
public final class FlightStreamParser {
    private var tokenizer = FlightTokenizer()
    private let chunks = FlightChunkTable()
    private let moduleMap: NNModuleMap

    /// `debugRequest` (dev inspector, SPEC §13): the id of the request whose React debug channel describes this payload;
    /// element props then carry `$nnDebug` (FlightDebugSlots). Nil (the default) parses exactly as before.
    public init(moduleMap: NNModuleMap?, debugRequest: String? = nil) {
        self.moduleMap = moduleMap ?? .empty
        chunks.debugRequest = debugRequest
    }

    public func feed(_ bytes: Data) {
        feed([UInt8](bytes))
    }

    func feed(_ bytes: [UInt8]) {
        tokenizer.feed(bytes, chunks.add)
    }

    /// Ends the stream. A stream that stops inside a row was cut short: the row is dropped (its cut JSON would render
    /// as an error row) and `finalPayload` throws `.truncated`.
    public func finish() {
        isTruncated = tokenizer.isCut
    }

    /// `finish()` found the stream cut short inside a row.
    public private(set) var isTruncated = false

    /// The best tree for the rows received so far; an empty `.unknown` payload until row 0 has arrived.
    /// Rebuilding is cheap (parsed rows are cached), so call it whenever new bytes were fed. Snapshots parse every
    /// row: they must not share the chunk table with a stream that is still being fed.
    public func snapshot() -> NNRoutePayload {
        (try? FlightStack.run { () throws(FlightPayloadError) in try self.build() }) ?? NNRoutePayload(kind: .unknown, buildId: nil, canonicalUrl: nil, tree: [], metadata: NNRouteMetadata(),
                                         resources: NNRouteResources(), clientModules: [], isComplete: false)
    }

    /// The payload of the finished stream, with long lists left unparsed (`NNNode.lazyRows`). `bytes` holds
    /// everything that was fed: unparsed rows keep their range in it, and the buffers fed are freed. `response`: the
    /// bytes are a live response of the server (a navigation's, a refresh's, a launch's), which sends every row its
    /// tree references unless it says it is partial (`~`): a reference to a row it never sent means the response was cut
    /// between rows (React's "Connection closed." for the chunks still pending when the stream closes) and throws
    /// `.truncated` too, as does one without row 0. Not for prerendered payloads, whose holes are rows Next never sends.
    func finalPayload(keeping bytes: FlightPayloadBytes, pendingBelow: Int? = nil, response: Bool = false, varyParams: Bool = false) throws(FlightPayloadError) -> NNRoutePayload {
        if isTruncated { throw .truncated }
        let builder = FlightTreeBuilder(chunks: chunks, moduleMap: moduleMap, pendingBelow: pendingBelow, lazyLists: true, varyParams: varyParams)
        var payload: NNRoutePayload
        do { payload = try FlightStack.run { () throws(FlightPayloadError) in try builder.build() } } catch {
            throw response && error == .missingRoot ? .truncated : error // a live response always sends row 0
        }
        if response, builder.missedRow, tokenizer.isPartial != true { throw .truncated }
        payload.isPartial = tokenizer.isPartial
        if builder.madeLazyRows, bytes.count == tokenizer.consumed { chunks.keepRows(in: bytes) }
        return payload
    }

    func build() throws(FlightPayloadError) -> NNRoutePayload {
        let builder = FlightTreeBuilder(chunks: chunks, moduleMap: moduleMap)
        var payload = try builder.build()
        payload.isPartial = tokenizer.isPartial
        // a row a value React reads references has not come yet (streamed metadata, a promise a client component
        // gets, a pending node): the answer is still outstanding even with no pending node in the tree
        if builder.missedRow { payload.isComplete = false }
        return payload
    }
}

/// Where whole payloads are built. The JSON reader and the tree builder recurse once per nesting level (about 8 KB of
/// stack per level in -Onone builds, 1 KB with -O), and GCD, Swift concurrency and other secondary threads have 512 KB
/// stacks: a deep page (or ~1,000 nested `[`) would overflow them. Builds run on a thread with a 16 MB stack; the
/// caller waits. (Lazy rows parse one shallow row each, where they are needed.)
enum FlightStack {
    static let size = 16 << 20
    private static let marker = "next-native.flight-stack"

    private final class Job<T>: @unchecked Sendable { // handed to one thread, read back after it signalled
        var work: (() -> T)?
        var result: T?
        let done = DispatchSemaphore(value: 0)
    }

    static func run<T>(_ work: @escaping () throws(FlightPayloadError) -> T) throws(FlightPayloadError) -> T {
        if Thread.current.threadDictionary[marker] != nil { return try work() }
        let job = Job<Result<T, FlightPayloadError>>()
        job.work = { Result { () throws(FlightPayloadError) in try work() } }
        let thread = Thread {
            Thread.current.threadDictionary[marker] = true
            job.result = job.work?()
            job.work = nil
            job.done.signal()
        }
        thread.stackSize = size
        thread.qualityOfService = Thread.current.qualityOfService
        thread.start()
        job.done.wait()
        return try job.result!.get()
    }
}

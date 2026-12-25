import Foundation

/// Row id → chunk (the reference's `FlightResponse`). Model rows stay raw bytes until first accessed; a
/// reference to a row that has not arrived resolves to `.pending`, never to an error.
final class FlightChunkTable {
    enum Chunk {
        /// A model row's JSON and its offset in the stream.
        case model(ArraySlice<UInt8>, at: Int)
        /// A model row's JSON as a range of `bytes` (after `keepRows(in:)`).
        case stored(Range<Int>)
        case value(FlightValue)
        case text(String)
        case module(FlightModule)
        case error(digest: String?, message: String?)
        /// An `R`/`r`/`X`/`x` stream: values enqueued on it never render; the last one is kept (staleTime `s`: the
        /// server yields updated values during the render, Next's resolveStaleAt takes the last).
        case stream(last: ArraySlice<UInt8>?)
        case binary(tag: UInt8)
        case halted
    }

    enum Failure: Error {
        case pending(Int)
        case error(Int, digest: String?, message: String?)
    }

    private var chunks: [Int: Chunk] = [:]
    /// The whole payload, once model rows refer to it by range.
    private var bytes: FlightPayloadBytes?
    /// Whether parsed model rows replace their bytes; off while list rows are built (they would add up).
    var keepsParsedRows = true
    /// `className` values of every row, stored once (a 10,000-row list repeats a few class lists 100,000 times).
    private var classNames: Set<String> = []
    /// The values of the lists kept as text that path references read (`deref`), by row id and path.
    private var lists: [ListPath: FlightValue] = [:]
    private struct ListPath: Hashable { var id: Int; var path: ArraySlice<String> } // no string built per reference
    /// `:HL[href, "style"]` and `:HL[href, "font", …]` preload hints, in row order.
    private(set) var styleHints: [String] = []
    private(set) var fontHints: [String] = []
    /// The `?dpl=` of the chunk URLs of its I rows or a same-origin preload hint (`Flight.assetDeployment`).
    private(set) var deploymentId: String?
    /// Dev inspector: element tuples keep their debug slots, tagged with this request (FlightDebugSlots).
    var debugRequest: String?
    /// The values of async iterables (`X` rows: Next's vary params, a few names each) with their rows' offsets.
    private var iterables: [Int: [(body: ArraySlice<UInt8>, at: Int)]] = [:]
    /// The bytes enqueued on byte streams (`R`/`r` with typed-array chunks: Next's embedded runtime prefetch, `p`).
    private var byteStreams: [Int: [UInt8]] = [:]

    func add(_ row: FlightRow) {
        switch Unicode.Scalar(row.tag) {
        case "\0":
            if case .stream? = chunks[row.id] { // a value enqueued on an X/R stream
                // its own copy: a slice of the fed buffer would keep the whole payload alive after keepRows (a baked
                // 10,000-row page: 13 MB, SPEC §4.1)
                let value = ArraySlice(Array(row.body))
                chunks[row.id] = .stream(last: value)
                iterables[row.id]?.append((value, row.offset))
                return
            }
            chunks[row.id] = row.body.isEmpty ? .halted : .model(row.body, at: row.offset) // empty = prerender halted
        case "I": chunks[row.id] = module(row.body)
        case "H": hint(row.body)
        case "E": chunks[row.id] = error(row.body)
        case "T":
            if case .stream? = chunks[row.id] { // a text value enqueued on a stream
                chunks[row.id] = .stream(last: ArraySlice(FlightJSON.string(String(decoding: row.body, as: UTF8.self)).text.utf8))
                iterables[row.id]?.append((ArraySlice(FlightJSON.string(String(decoding: row.body, as: UTF8.self)).text.utf8), row.offset))
                return
            }
            chunks[row.id] = .text(String(decoding: row.body, as: UTF8.self))
        case "D", "J", "W", "N": break // dev: debug info, async I/O, console replay, time origin
        case "R", "r", "X", "x":
            chunks[row.id] = .stream(last: nil)
            if row.tag == UInt8(ascii: "X") { iterables[row.id] = [] }
        case "C": // closes a stream (an iterator's return value may come with it); stream values never render
            if case .stream(nil)? = chunks[row.id], !row.body.isEmpty { chunks[row.id] = .stream(last: ArraySlice(Array(row.body))) } // own copy, as above
        default:
            // Typed arrays are kept as opaque binaries (chunks of a byte stream belong to it); React treats any other
            // tag as a model row.
            if FlightTokenizer.isBinary(row.tag), case .stream? = chunks[row.id] { byteStreams[row.id, default: []] += row.body; return }
            chunks[row.id] = FlightTokenizer.isBinary(row.tag) ? .binary(tag: row.tag) : .model(row.body, at: row.offset)
        }
    }

    subscript(id: Int) -> Chunk? { chunks[id] }

    /// The bytes enqueued on byte stream `id` so far; nil when it has none.
    func streamBytes(_ id: Int) -> [UInt8]? { byteStreams[id] }

    /// The last value enqueued on stream `id` so far, if one arrived.
    func lastStreamValue(_ id: Int) -> FlightValue? {
        guard case .stream(let last?)? = chunks[id] else { return nil }
        return try? FlightJSONReader.parse(last, revive: true)
    }

    /// The values enqueued on the async iterable `id` in rows that start before byte `end` (Next drains what arrived:
    /// a truncated shell decode sees the values before its boundary); nil when `id` is no async iterable.
    func iterableValues(_ id: Int, before end: Int = .max) -> [FlightValue]? {
        iterables[id].map { $0.filter { $0.at < end }.compactMap { try? FlightJSONReader.parse($0.body, revive: true) } }
    }

    /// The JSON of a model row not parsed yet.
    func modelBytes(_ id: Int) -> ArraySlice<UInt8>? {
        switch chunks[id] {
        case .model(let body, _)?: return body
        case .stored(let range)?: return bytes.map { ArraySlice($0.read(range)) }
        default: return nil
        }
    }

    /// Unparsed model rows keep only their range in `bytes` (everything fed, readable again), so the buffers fed can
    /// be freed while lazily built list rows still need their JSON.
    func keepRows(in bytes: FlightPayloadBytes) {
        self.bytes = bytes
        for (id, chunk) in chunks {
            if case .model(let body, let offset) = chunk { chunks[id] = .stored(offset..<offset + body.count) }
        }
    }

    /// A row with this id arrived (a halted prerender row too: an empty row).
    func has(_ id: Int) -> Bool { chunks[id] != nil }

    /// Where model row `id`'s JSON ends in the stream, while it is not parsed yet (nil after, or for other rows): Next
    /// 16.5 reads a static response's `u` as of a stage's end (`a`), so a row past it is not that stage's.
    func rowEnd(_ id: Int) -> Int? {
        switch chunks[id] {
        case .model(let body, let at)?: return at + body.count
        case .stored(let range)?: return range.upperBound
        default: return nil
        }
    }

    func value(of id: Int) throws(Failure) -> FlightValue {
        guard let chunk = chunks[id] else { throw .pending(id) }
        switch chunk {
        case .model, .stored:
            guard let body = modelBytes(id), let v = try? FlightJSONReader.parse(body, revive: true, classNames: &classNames, debugRequest: debugRequest) else {
                let message = "malformed Flight row \(String(id, radix: 16))"
                chunks[id] = .error(digest: nil, message: message)
                throw .error(id, digest: nil, message: message)
            }
            if keepsParsedRows { chunks[id] = .value(v) }
            return v
        case .value(let v): return v
        case .text(let s): return .string(s)
        case .module(let m): return .clientModule(m)
        case .error(let digest, let message): throw .error(id, digest: digest, message: message)
        case .stream: return .stream
        case .binary(let tag): return .binary(tag: tag)
        case .halted: throw .pending(id) // never resolves; render like pending
        }
    }

    /// Follows a reference and its property path.
    ///
    /// A long plain list kept as text (FlightJSONReader.plainListText) that the path reaches is built at its first
    /// reference, once, and later references step into those values (`lists`): production React passes an item of a
    /// list it already wrote as a path into it (`$<id>:…:props:<list>:<n>`, a client filter's list and client cards'
    /// items), and into a collection inside an item too (`…:groups:<g>:products:<p>`). Reading the text per reference
    /// re-parsed the whole list per card (417 cards: 40 ms), then the whole item (300 groups × 20 cards: 48 ms; built
    /// once: 1.0 and 15 ms, and 1.0 and 16 before lists were kept as text). Lists no path reads stay text only.
    func deref(_ r: FlightRef, hops: inout Int) throws(Failure) -> FlightValue {
        var v = try value(of: r.id)
        for (n, key) in r.path.enumerated() {
            v = try unwrap(v, hops: &hops)
            if case .tagged(NNValue.jsonType, _) = v {
                let list = ListPath(id: r.id, path: r.path[..<n])
                if let values = lists[list] { v = values } else { v = v.listValues; lists[list] = v }
            }
            v = v.member(key)
        }
        return v
    }

    func deref(_ r: FlightRef) throws(Failure) -> FlightValue {
        var hops = 0
        return try deref(r, hops: &hops)
    }

    /// Dereferences until the value is not a reference.
    func unwrap(_ value: FlightValue) throws(Failure) -> FlightValue {
        var hops = 0
        return try unwrap(value, hops: &hops)
    }

    private func unwrap(_ value: FlightValue, hops: inout Int) throws(Failure) -> FlightValue {
        var v = value
        while case .ref(let r) = v {
            hops += 1
            if hops > 1000 { throw .error(r.id, digest: nil, message: "reference cycle") }
            v = try deref(r, hops: &hops)
        }
        return v
    }

    private func module(_ body: ArraySlice<UInt8>) -> Chunk {
        // [id, chunkUrls, exportName] or [id, chunkUrls, exportName, 1] (async module).
        // Prod ids are numbers, dev ids are module paths.
        guard case .array(let f)? = try? FlightJSONReader.parse(body, revive: false), f.count >= 3,
              let exportName = f[2].stringValue.flatMap(importString) else { return .error(digest: nil, message: "malformed I row") }
        if deploymentId == nil, case .array(let urls) = f[1] { // the chunks Next's client loads (Flight.assetDeployment)
            deploymentId = urls.lazy.compactMap { $0.stringValue.flatMap(self.importString).flatMap(Flight.chunkDeployment) }.first
        }
        switch f[0] {
        case .string(let id):
            guard let id = importString(id) else { return .error(digest: nil, message: "malformed I row") }
            return .module(FlightModule(id: id, exportName: exportName))
        case .number(let id): return .module(FlightModule(id: FlightJSON.numberString(id), exportName: exportName))
        default: return .error(digest: nil, message: "malformed I row")
        }
    }

    /// A string in an I row. React 19.3 outlines strings of 16+ characters (dev ids, long export names) into string
    /// rows sent before the I row (`"$<hex>"`) and escapes a leading `$` (`"$$…"`).
    private func importString(_ s: String) -> String? {
        switch FlightValue.revive(s) {
        case .string(let plain): return plain
        case .ref(let r) where r.kind == .model && r.path.isEmpty: return try? value(of: r.id).stringValue
        default: return nil
        }
    }

    private func error(_ body: ArraySlice<UInt8>) -> Chunk {
        // prod {"digest"}; dev adds name, message, stack, env, owner
        guard case .object(let o)? = try? FlightJSONReader.parse(body, revive: false) else {
            return .error(digest: nil, message: "malformed E row")
        }
        return .error(digest: o["digest"]?.stringValue, message: o["message"]?.stringValue)
    }

    private func hint(_ body: ArraySlice<UInt8>) {
        // code byte + JSON: "L" preload [href, as, options?]; other codes (D, C, m, X, S, M) are not needed natively
        guard body.first == UInt8(ascii: "L"),
              case .array(let a)? = try? FlightJSONReader.parse(body.dropFirst(), revive: false), a.count >= 2,
              let href = a[0].stringValue else { return }
        if deploymentId == nil, href.hasPrefix("/"), !href.hasPrefix("//") { deploymentId = Flight.urlDeployment(href) } // same origin only
        switch a[1].stringValue {
        case "style": styleHints.append(href)
        case "font": fontHints.append(href)
        default: break
        }
    }
}

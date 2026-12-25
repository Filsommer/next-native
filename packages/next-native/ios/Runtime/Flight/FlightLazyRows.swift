import Foundation

/// A whole payload's bytes, readable again after parsing: the rows of long lists keep a range in it instead of the
/// buffers the parser was fed (`Flight.parse(_:moduleMap:)`).
public protocol FlightPayloadBytes: AnyObject, Sendable {
    var count: Int { get }
    func read(_ range: Range<Int>) -> [UInt8]
}

/// Bytes in memory (a payload from the network or a dev cache file).
public final class FlightDataBytes: FlightPayloadBytes {
    public let data: Data

    public init(_ data: Data) { self.data = data }

    public var count: Int { data.count }

    public func read(_ range: Range<Int>) -> [UInt8] {
        data.withUnsafeBytes { Array(UnsafeRawBufferPointer(rebasing: $0[range])) }
    }
}

/// The rows of a long list in a server payload (`NNNode.lazyRows`), kept as Flight data until a renderer shows them:
/// a 10,000-row payload then costs its bytes (compressed in the app bundle, `NNPayloadFile`) and a few bytes per row,
/// instead of a node tree, and parsing it skips the rows. A list qualifies, as NNVirtualList detects lists, when it
/// has at least `threshold` rows and `homogeneity` of them share the most common tag and class list; and every row
/// renders without JavaScript: host elements, text, next/link and next/image, nothing pending, no `link`, `script`,
/// `meta`, `title`, `style`, `noscript` or `template` (those feed the payload's resources and metadata) and no
/// form fields, options or disclosures. Rows are checked from their bytes without parsing them (`FlightRowScanner`).
public final class NNLazyRows: @unchecked Sendable, Equatable {
    public static let threshold = 64
    public static let homogeneity = 0.9

    /// A tag match in a string only rules out lazy parsing. The renderer confirms
    /// the actual elements in HTML before deciding which elements to retain. Raw Flight may also
    /// contain an escaped tag name. In that case defer classification to the JSON reader.
    static func possiblePersistentTag(_ bytes: UnsafeBufferPointer<UInt8>) -> Bool {
        guard let base = bytes.baseAddress else { return false }
        var start = 0
        while start < bytes.count, let mark = memchr(base + start, Int32(UInt8(ascii: "<")), bytes.count - start) {
            start = base.distance(to: mark.assumingMemoryBound(to: UInt8.self)) + 1
            for tag in persistentTags where bytes.count - start >= tag.utf8.count {
                var j = start
                for c in tag.utf8 {
                    if bytes[j] == UInt8(ascii: "\\") { return true }
                    if (bytes[j] | 0x20) != c { break } // ASCII tag names ignore case
                    j += 1
                }
                if j - start == tag.utf8.count { return true }
            }
        }
        return false
    }

    static func possiblePersistentTag(_ html: String) -> Bool {
        html.utf8.withContiguousStorageIfAvailable { possiblePersistentTag($0) } ?? true
    }

    // Form values and a disclosure's open state can change independently of the server props.
    // Keep the elements alive across row recycling. Layout can still use a virtual window.
    static let persistentTags: Set<String> = ["input", "select", "textarea", "option", "details"]

    public let count: Int
    private let kinds: [Int32]
    private let keys: [(tag: String, className: String)]
    /// Parses row `i`; serialized by the builder's lock (rows are built on the main thread, the payload elsewhere).
    private let materialize: (Int) -> NNNode?

    init(kinds: [Int32], keys: [(tag: String, className: String)], materialize: @escaping (Int) -> NNNode?) {
        count = kinds.count
        self.kinds = kinds
        self.keys = keys
        self.materialize = materialize
    }

    /// Row `i`, parsed now (not kept: a row the renderer frees costs nothing). nil when the row renders nothing.
    public func row(_ i: Int) -> NNNode? { materialize(i) }

    /// Tag (as the renderer builds it: `a` for next/link, `img` for next/image) and classes of row `i`, known without
    /// parsing it.
    public func key(_ i: Int) -> (tag: String, className: String) { keys[Int(kinds[i])] }
    /// The kinds of rows there are, each once (NNVirtualList.fits checks each kind's style).
    public var distinctKeys: [(tag: String, className: String)] { keys }

    /// Every row: the children an eager parse would have given the list's element.
    public var nodes: [NNNode] { (0..<count).compactMap(row) }

    /// Whether `homogeneity` of `keys` are one kind.
    public static func isHomogeneous(_ keys: [(tag: String, className: String)]) -> Bool {
        guard let first = keys.first else { return false }
        let needed = homogeneity * Double(keys.count)
        if Double(keys.lazy.filter { $0 == first }.count) >= needed { return true }
        var counts: [String: Int] = [:] // the first row is an outlier: find the most common kind
        for k in keys { counts[k.tag + "\u{0}" + k.className, default: 0] += 1 }
        return Double(counts.values.max() ?? 0) >= needed
    }

    // Compare the same sequence as nodes, stopping at the first difference without retaining either tree.
    public static func == (a: NNLazyRows, b: NNLazyRows) -> Bool {
        a === b || a.kinds.indices.lazy.compactMap(a.row).elementsEqual(b.kinds.indices.lazy.compactMap(b.row))
    }
}

/// Decides from a list row's bytes (or its value, when it was parsed already) whether it can stay unparsed: one
/// element tuple whose whole subtree, including the rows it references, is static as NNLazyRows describes. The JSON
/// is not parsed: every string starting with `$` (found with memchr) is a Flight encoding, which says what the row
/// references.
struct FlightRowScanner {
    private let chunks: FlightChunkTable
    private let moduleMap: NNModuleMap
    /// The built-in client modules (next/link, next/image) the rows use, in order of first use.
    private(set) var modules: [FlightModule] = []
    private var checked: [Int: Bool] = [:]

    private static let eagerTags = NNLazyRows.persistentTags.union(["link", "script", "meta", "title", "style", "noscript", "template"])
    private static let symbols: Set<String> = ["react.fragment", "react.strict_mode", "react.profiler"]

    init(chunks: FlightChunkTable, moduleMap: NNModuleMap) {
        self.chunks = chunks
        self.moduleMap = moduleMap
    }

    /// The row's tag and classes, nil when it must be parsed now.
    mutating func key(_ row: FlightValue) -> (tag: String, className: String)? {
        switch row {
        case .element(let type, _, let props):
            guard let tag = tag(type), isStatic(row) else { return nil }
            switch props["className"] {
            case .string(let s)?: return (tag, s)
            case nil: return (tag, "")
            default: return nil
            }
        case .ref(let r) where (r.kind == .lazy || r.kind == .model) && r.path.isEmpty:
            guard let body = chunks.modelBytes(r.id) else {
                guard case .value(let v)? = chunks[r.id] else { return nil }
                return key(v)
            }
            guard let head = FlightJSONReader.elementHead(body), let tag = tag(FlightValue.revive(head.type)) else { return nil }
            let className: String
            switch FlightValue.revive(head.className) {
            case .string(let s): className = s
            case .undefined: className = ""
            default: return nil
            }
            guard follow(r.id) else { return nil }
            return (tag, className)
        default:
            return nil
        }
    }

    /// A host tag that can be deferred, or the tag the renderer draws for next/link and next/image.
    private mutating func tag(_ type: FlightValue) -> String? {
        switch type {
        case .string(let tag): return Self.eagerTags.contains(tag) ? nil : tag
        case .ref(let r) where r.path.isEmpty:
            guard case .module(let m)? = chunks[r.id] else { return nil }
            switch builtin(m) {
            case "next/link": return "a"
            case "next/image": return "img"
            case NNLucideIcon.builtin: return "svg"
            default: return nil
            }
        default: return nil
        }
    }

    private mutating func builtin(_ m: FlightModule) -> String? {
        let b = moduleMap.resolve(id: m.id).builtin
        guard b == "next/link" || b == "next/image" || b == NNLucideIcon.builtin else { return nil }
        if !modules.contains(where: { $0.key == m.key }) { modules.append(m) }
        return b
    }

    /// Row `id` and everything it references are static.
    private mutating func follow(_ id: Int) -> Bool {
        if let known = checked[id] { return known }
        checked[id] = false // a cycle is not static
        let ok: Bool
        switch chunks[id] {
        case .model?, .stored?: ok = chunks.modelBytes(id).map { isStatic($0) } ?? false
        case .value(let v)?: ok = isStatic(v)
        case .module(let m)?: ok = builtin(m) != nil
        case .text?: ok = true
        default: ok = false // pending, halted, errored, streams, binaries
        }
        checked[id] = ok
        return ok
    }

    /// A referenced type can require a persistent element. Keep deferring shared React symbols and client modules.
    private func knownType(_ id: Int) -> Bool {
        switch chunks[id] {
        case .module?, .value(.symbol)?: return true
        case .model?, .stored?: return chunks.modelBytes(id)?.starts(with: #""$S"#.utf8) == true
        default: return false
        }
    }

    private mutating func isStatic(_ v: FlightValue) -> Bool {
        switch v {
        case .null, .undefined, .bool, .number, .string: return true
        case .tagged(let type, _): return type != "TemporaryRef"
        case .symbol(let name): return Self.symbols.contains(name)
        case .array(let items): return items.allSatisfy { isStatic($0) }
        case .object(let members):
            if let html = members["__html"] {
                guard case .string(let s) = html, !NNLazyRows.possiblePersistentTag(s) else { return false }
            }
            return members.allSatisfy { isStatic($0.value) }
        case .element(let type, _, let props):
            if case .string(let tag) = type, Self.eagerTags.contains(tag) { return false }
            if case .ref(let r) = type, !r.path.isEmpty || !knownType(r.id) { return false }
            return isStatic(type) && props.allSatisfy { isStatic($0.value) }
        case .ref(let r):
            switch r.kind {
            case .lazy, .promise, .model, .debug: return follow(r.id)
            default: return false // server references, Map/Set/FormData…, errors: the builder resolves those
            }
        case .clientModule(let m): return builtin(m) != nil
        case .stream, .binary: return false
        }
    }

    /// The same check over unparsed JSON.
    private mutating func isStatic(_ body: ArraySlice<UInt8>) -> Bool {
        body.withUnsafeBufferPointer { buf in
            guard let base = buf.baseAddress else { return true }
            let quote = UInt8(ascii: "\""), backslash = UInt8(ascii: "\\")
            // Only a model with a possible __html key can inject markup. Plain text
            // such as a code example containing "<input>" remains eligible for lazy parsing.
            var possibleHTML = false
            var offset = 0
            while offset < buf.count, let found = memchr(base + offset, Int32(UInt8(ascii: "_")), buf.count - offset) {
                let j = base.distance(to: found.assumingMemoryBound(to: UInt8.self))
                if j > 0, buf[j - 1] == quote, j + 1 < buf.count, buf[j + 1] == UInt8(ascii: "_") || buf[j + 1] == backslash {
                    possibleHTML = true
                    break
                }
                offset = j + 1
            }
            if possibleHTML && NNLazyRows.possiblePersistentTag(buf) { return false }
            // The JSON reader handles escaped underscores in __html, opening angle
            // brackets in markup, and dollar signs at the start of references.
            var start = 0
            while start + 5 < buf.count, let slash = memchr(base + start, Int32(backslash), buf.count - start - 5) {
                let j = base.distance(to: slash.assumingMemoryBound(to: UInt8.self))
                if buf[j + 1] == UInt8(ascii: "u"), buf[j + 2] == UInt8(ascii: "0"), buf[j + 3] == UInt8(ascii: "0") {
                    if buf[j + 4] == UInt8(ascii: "5"), (buf[j + 5] | 0x20) == UInt8(ascii: "f") { return false }
                    if possibleHTML, buf[j + 4] == UInt8(ascii: "3"), (buf[j + 5] | 0x20) == UInt8(ascii: "c") { return false }
                    if j > 0, buf[j - 1] == quote, buf[j + 4] == UInt8(ascii: "2"), buf[j + 5] == UInt8(ascii: "4") { return false }
                }
                start = j + 1
            }
            var i = 0, typeAt = -1
            while i < buf.count, let hit = memchr(base + i, Int32(UInt8(ascii: "$")), buf.count - i) {
                let at = base.distance(to: hit.assumingMemoryBound(to: UInt8.self))
                i = at + 1
                // An unescaped quote right before `$` opens a string: after a closing quote JSON allows no `$`.
                guard at > 0, buf[at - 1] == quote else { continue }
                var slashes = 0
                while at - 2 - slashes >= 0, buf[at - 2 - slashes] == backslash { slashes += 1 }
                guard slashes % 2 == 0 else { continue }
                var end = at + 1
                while end < buf.count, buf[end] != quote, buf[end] != backslash { end += 1 }
                guard end < buf.count else { return false }
                let encoding = UnsafeBufferPointer(rebasing: buf[(at + 1)..<end])
                if buf[end] == backslash { // escapes only in a literal string ("$$…")
                    if encoding.first == UInt8(ascii: "$") { continue }
                    return false
                }
                i = end + 1
                if encoding.isEmpty { // the element marker: `"$","<tag>"` must be safe to defer
                    // Let the JSON reader handle whitespace or escapes in the element head.
                    guard end + 3 < buf.count, buf[end + 1] == UInt8(ascii: ","), buf[end + 2] == quote else { return false }
                    if buf[end + 3] == UInt8(ascii: "$") { typeAt = end + 3; continue } // checked as the next encoding
                    var tagEnd = end + 3
                    while tagEnd < buf.count, buf[tagEnd] != quote, buf[tagEnd] != backslash { tagEnd += 1 }
                    guard tagEnd < buf.count, buf[tagEnd] == quote else { return false }
                    let tag = String(decoding: UnsafeBufferPointer(rebasing: buf[(end + 3)..<tagEnd]), as: UTF8.self)
                    if Self.eagerTags.contains(tag) { return false }
                    continue
                }
                // A reference may provide the HTML string from another chunk.
                if possibleHTML { return false }
                guard isStatic(encoding: encoding, type: at == typeAt) else { return false }
            }
            return true
        }
    }

    /// One `$` encoding (without the `$`), see FlightValue.revive.
    private mutating func isStatic(encoding e: UnsafeBufferPointer<UInt8>, type: Bool) -> Bool {
        let tag = Unicode.Scalar(e[0])
        switch tag {
        case "$", "u", "D", "n", "I", "-", "N", "E", "Y": return true // literal "$…", undefined, dates, numbers, dev-only
        case "S": return Self.symbols.contains(String(decoding: UnsafeBufferPointer(rebasing: e[1...]), as: UTF8.self))
        case "L", "@", "P", "0"..."9", "a"..."f":
            let id = Self.hex(tag == "L" || tag == "@" || tag == "P" ? e.dropFirst() : e[...])
            if type, e.contains(UInt8(ascii: ":")) || !knownType(id) { return false }
            return follow(id)
        default: return false
        }
    }

    /// The hex id at the start of a reference (a `:path` after it is ignored: the whole row is checked); -1 if none.
    private static func hex(_ s: Slice<UnsafeBufferPointer<UInt8>>) -> Int {
        var id = 0, digits = 0
        for c in s {
            switch c {
            case UInt8(ascii: "0")...UInt8(ascii: "9"): id = id * 16 + Int(c - 48)
            case UInt8(ascii: "a")...UInt8(ascii: "f"): id = id * 16 + Int(c - 87)
            default: return digits > 0 ? id : -1
            }
            digits += 1
        }
        return digits > 0 ? id : -1
    }
}

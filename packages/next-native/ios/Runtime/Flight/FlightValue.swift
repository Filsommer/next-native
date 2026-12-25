import Foundation

/// A Flight model value: JSON with React's `$`-string encodings revived (port of `parseModelString` and
/// `reviveModel`). References stay unresolved until the tree builder reaches them, because rows arrive out of
/// order and dev payloads point at debug rows that never arrive.
typealias FlightObject = NNOrderedMap<FlightValue>

enum FlightValue {
    case null
    case undefined
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([FlightValue])
    case object(FlightObject)
    /// `["$", type, key, props]`; dev's debug slots 4–6 are read but never resolved.
    indirect case element(type: FlightValue, key: String?, props: FlightObject)
    case ref(FlightRef)
    case symbol(String)
    /// Date, BigInt, Number (`Infinity`, `-Infinity`, `NaN`, `-0`), Function, TemporaryRef, Omitted.
    case tagged(type: String, value: String)
    // Only produced when a chunk is resolved:
    case clientModule(FlightModule)
    case stream
    case binary(tag: UInt8)

    var stringValue: String? { if case .string(let s) = self { return s }; return nil }

    var isNullish: Bool {
        switch self {
        case .null, .undefined: return true
        default: return false
        }
    }

    /// A long list of plain data the reader kept as its JSON text (`FlightJSONReader.plainListText`) as values.
    var listValues: FlightValue {
        guard case .tagged(NNValue.jsonType, let text) = self,
              let values = try? FlightJSONReader.parse(ArraySlice(text.utf8), revive: false) else { return self }
        return values
    }

    /// One step of a `$<id>:<key>:<key>…` property path (`props` works on elements, indices on arrays; a list kept as
    /// text is built by FlightChunkTable.deref, once).
    func member(_ key: String) -> FlightValue {
        switch self {
        case .object(let o): return o[key] ?? .undefined
        case .array(let a): return Int(key).flatMap { a.indices.contains($0) ? a[$0] : nil } ?? .undefined
        case .element(let type, let k, let props):
            switch key {
            case "type": return type
            case "key": return k.map(FlightValue.string) ?? .null
            case "props": return .object(props)
            default: return .undefined
            }
        default: return .undefined
        }
    }

    /// JavaScript `String(value)` for the scalar cases payloads use in hrefs, meta content and keys.
    var jsString: String {
        switch self {
        case .string(let s): return s
        case .number(let n): return FlightJSON.numberString(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .undefined: return "undefined"
        case .array(let a): return a.map { $0.isNullish ? "" : $0.jsString }.joined(separator: ",")
        default: return "[object Object]"
        }
    }

    /// Port of React 19.2/19.3's `parseModelString`, including the dev-only encodings.
    static func revive(_ s: String) -> FlightValue {
        let u = s.utf8
        guard u.count > 1, u.first == UInt8(ascii: "$") else { return .string(s) } // includes the "$" marker
        let tag = u[u.index(after: u.startIndex)]
        let rest = u.dropFirst(2)
        let text = { String(decoding: rest, as: UTF8.self) }
        switch Unicode.Scalar(tag) {
        case "$": return .string(String(decoding: u.dropFirst(), as: UTF8.self)) // escaped literal "$…"
        case "L": return ref(.lazy, rest)       // lazy node, may arrive later
        case "@": return ref(.promise, rest)    // promise (use(), metadata outlet)
        case "w": return ref(.promise, rest)    // 19.3 experimental channel: weak promise
        case "S": return .symbol(text())        // react.fragment, react.suspense, …
        case "h": return ref(.server, rest)     // server reference → row {id, bound}
        case "H": return ref(.server, rest)     // 19.3 experimental channel: server object reference → row {id}
        case "T": return .tagged(type: "TemporaryRef", value: text())
        case "Q": return ref(.map, rest)        // row = [[k, v], …]
        case "W": return ref(.set, rest)        // row = [v, …]
        case "B": return ref(.blob, rest)
        case "K": return ref(.formData, rest)
        case "i": return ref(.iterator, rest)
        case "Z": return rest.isEmpty ? .tagged(type: "Omitted", value: "error") : ref(.error, rest)
        case "I": return .tagged(type: "Number", value: "Infinity")
        case "-": return .tagged(type: "Number", value: s == "$-0" ? "-0" : "-Infinity")
        case "N": return .tagged(type: "Number", value: "NaN")
        case "u": return .undefined             // "$undefined"
        case "D": return .tagged(type: "Date", value: text())
        case "n": return .tagged(type: "BigInt", value: text())
        case "P": return ref(.debug, rest)      // dev: class instance (debug info)
        case "E": return .tagged(type: "Function", value: text()) // dev: function source, never evaluated
        case "Y": return .tagged(type: "Omitted", value: text())  // dev: omitted debug object
        default: return ref(.model, u.dropFirst()) // "$<hex>[:key:key…]"
        }
    }

    /// `<hex>[:key:key…]`
    private static func ref(_ kind: FlightRef.Kind, _ s: Substring.UTF8View) -> FlightValue {
        let colon = s.firstIndex(of: UInt8(ascii: ":")) ?? s.endIndex
        let id = Int(String(decoding: s[..<colon], as: UTF8.self), radix: 16) ?? -1
        let path = colon == s.endIndex ? [] : s[s.index(after: colon)...]
            .split(separator: UInt8(ascii: ":"), omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) }
        return .ref(FlightRef(kind: kind, id: id, path: path))
    }
}

struct FlightRef {
    enum Kind { case lazy, promise, model, map, set, server, iterator, blob, formData, error, debug }
    var kind: Kind
    var id: Int
    var path: [String]
}

/// An `I` row (`[id, chunkUrls, exportName, async?]`). Chunk URLs are irrelevant natively.
struct FlightModule {
    var id: String
    var exportName: String
    var key: String { "\(id)#\(exportName)" }
}

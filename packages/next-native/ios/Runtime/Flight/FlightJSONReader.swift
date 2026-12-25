import Foundation

/// Single-pass JSON reader for row bodies. With `revive` it produces Flight values directly (strings go through
/// `FlightValue.revive`, element tuples become `.element`, `$undefined` object members are dropped), which
/// avoids JSONSerialization's NSNumber/NSDictionary boxing and a second conversion pass.
struct FlightJSONReader {
    struct SyntaxError: Error {}

    static func parse(_ bytes: ArraySlice<UInt8>, revive: Bool) throws -> FlightValue {
        var classNames: Set<String> = []
        return try parse(bytes, revive: revive, classNames: &classNames)
    }

    /// `classNames`: `className` strings seen so far; equal ones share one storage. `debugRequest` (dev inspector): dev
    /// element tuples keep their owner and stack slots as `props["$nnDebug"]` (`FlightDebugSlots`).
    static func parse(_ bytes: ArraySlice<UInt8>, revive: Bool, classNames: inout Set<String>,
                      debugRequest: String? = nil) throws -> FlightValue {
        try bytes.withUnsafeBufferPointer { buf in
            var reader = FlightJSONReader(buf: buf, revive: revive)
            reader.debugRequest = debugRequest
            swap(&reader.classNames, &classNames)
            defer { swap(&reader.classNames, &classNames) }
            let value = try reader.value()
            reader.skipSpace()
            guard reader.i == buf.count else { throw SyntaxError() }
            return value
        }
    }

    /// JSON as `JSONSerialization.jsonObject` returns it (numbers and booleans as NSNumber, null as NSNull; strings,
    /// arrays and dictionaries), read by this reader: JSONSerialization allocated and freed ~28 MB (7,000 4-KB buffers)
    /// for the Shop's 137 KB style table at every launch, and ~10 MB for a 120 KB islands commit, in twice the time.
    /// `ordered`: objects as `NNOrderedMap<Any>` in their JSON order (an islands commit: style objects, props), not
    /// dictionaries.
    static func foundationValue(_ bytes: ArraySlice<UInt8>, ordered: Bool = false) throws -> Any {
        func foundation(_ v: FlightValue) -> Any {
            switch v {
            case .bool(let b): return NSNumber(value: b)
            case .number(let n): return NSNumber(value: n)
            case .string(let s): return s
            case .array(let a): return a.map(foundation)
            case .object(let o):
                if ordered { return o.mapValues(foundation) }
                var d = [String: Any](minimumCapacity: o.count)
                for (k, x) in o { d[k] = foundation(x) }
                return d
            default: return NSNull()
            }
        }
        return foundation(try parse(bytes, revive: false))
    }

    /// Type and `className` of a row that is one element tuple (`["$", type, key, {…}]`), as raw JSON strings, read
    /// without parsing the rest of the row; nil for anything else. A missing or non-string className is "".
    static func elementHead(_ bytes: ArraySlice<UInt8>) -> (type: String, className: String)? {
        bytes.withUnsafeBufferPointer { buf in
            var r = FlightJSONReader(buf: buf, revive: false)
            return try? r.elementHead()
        }
    }

    private let buf: UnsafeBufferPointer<UInt8>
    private let revive: Bool
    private var i = 0
    private var classNames: Set<String> = []
    private var debugRequest: String?
    /// Arrays and objects open around the current value: deeper rows are malformed (each level is a recursion, even
    /// on FlightStack's 16 MB thread).
    private var depth = 0
    private static let maxDepth = 2048

    private init(buf: UnsafeBufferPointer<UInt8>, revive: Bool) {
        self.buf = buf
        self.revive = revive
    }

    private var peek: UInt8 { i < buf.count ? buf[i] : 0 }

    private mutating func skipSpace() {
        while i < buf.count, buf[i] == 0x20 || buf[i] == 0x0A || buf[i] == 0x0D || buf[i] == 0x09 { i += 1 }
    }

    private mutating func value() throws -> FlightValue {
        skipSpace()
        switch Unicode.Scalar(peek) {
        case "{": return try object()
        case "[": return try array()
        case "\"":
            let s = try string()
            return revive ? FlightValue.revive(s) : .string(s)
        case "t": try literal("true"); return .bool(true)
        case "f": try literal("false"); return .bool(false)
        case "n": try literal("null"); return .null
        default: return try number()
        }
    }

    /// `listsAsText`: the props of a client component's element; a member that is a long list of plain data stays its
    /// JSON text (`plainListText`).
    private mutating func object(listsAsText: Bool = false) throws -> FlightValue {
        i += 1
        depth += 1
        defer { depth -= 1 }
        guard depth <= Self.maxDepth else { throw SyntaxError() }
        var members: FlightObject = [:]
        skipSpace()
        if peek == UInt8(ascii: "}") { i += 1; return .object(members) }
        while true {
            skipSpace()
            guard peek == UInt8(ascii: "\"") else { throw SyntaxError() }
            let key = try string()
            skipSpace()
            guard peek == UInt8(ascii: ":") else { throw SyntaxError() }
            i += 1
            skipSpace()
            var member = try listsAsText && key != "children" && peek == UInt8(ascii: "[")
                ? plainListText().map { .tagged(type: NNValue.jsonType, value: $0) } ?? value() : value()
            if key == "className", case .string(let s) = member { member = .string(classNames.insert(s).memberAfterInsert) }
            // a repeated key keeps its first position and its last value; `$undefined` deletes it (JSON.parse's reviver)
            if case .undefined = member { members[key] = nil } else if key != "__proto__" { members[key] = member }
            skipSpace()
            let c = peek
            i += 1
            if c == UInt8(ascii: "}") { return .object(members) }
            guard c == UInt8(ascii: ",") else { throw SyntaxError() }
        }
    }

    private mutating func array() throws -> FlightValue {
        i += 1
        depth += 1
        defer { depth -= 1 }
        guard depth <= Self.maxDepth else { throw SyntaxError() }
        skipSpace()
        // React element tuple ["$", type, key, props, …dev debug slots]; the raw marker is exactly "$" ("$$" is a
        // literal). Debug slots (owner, stack, validated) reference rows of React's debug channel, which arrive elsewhere
        // (Next's HMR socket), so they are skipped rather than built, or kept as row ids for the dev inspector.
        let isElement = revive && i + 2 < buf.count && buf[i] == UInt8(ascii: "\"") && buf[i + 1] == UInt8(ascii: "$")
            && buf[i + 2] == UInt8(ascii: "\"")
        var items: [FlightValue] = []
        var debug: [FlightValue] = []
        if peek == UInt8(ascii: "]") { i += 1; return .array(items) }
        items.reserveCapacity(4)
        while true {
            if isElement && items.count == 4 {
                if debugRequest != nil && debug.count < 2 { debug.append(try value()) } else { try skipValue() }
            } else if isElement && items.count == 3, case .ref(let type) = items[1], type.kind == .lazy {
                skipSpace()
                items.append(try peek == UInt8(ascii: "{") ? object(listsAsText: true) : value()) // a client component's props
            } else {
                items.append(try value())
            }
            skipSpace()
            let c = peek
            i += 1
            if c == UInt8(ascii: "]") { break }
            guard c == UInt8(ascii: ",") else { throw SyntaxError() }
        }
        guard isElement, items.count == 4 else { return .array(items) }
        var props: FlightObject = if case .object(let p) = items[3] { p } else { [:] }
        if let debugRequest, let slots = FlightDebugSlots.prop(debug, request: debugRequest) { props[FlightDebugSlots.key] = slots }
        return .element(type: items[1], key: items[2].stringValue, props: props)
    }

    private mutating func elementHead() throws -> (type: String, className: String)? {
        func expect(_ c: Unicode.Scalar) throws {
            skipSpace()
            guard peek == UInt8(ascii: c) else { throw SyntaxError() }
            i += 1
        }
        try expect("[")
        skipSpace()
        guard try string() == "$" else { return nil }
        try expect(",")
        skipSpace()
        guard peek == UInt8(ascii: "\"") else { return nil }
        let type = try string()
        try expect(",")
        try skip() // key
        try expect(",")
        try expect("{")
        while true {
            skipSpace()
            if peek == UInt8(ascii: "}") { return (type, "") }
            let key = try string()
            try expect(":")
            skipSpace()
            if key == "className" { return (type, peek == UInt8(ascii: "\"") ? try string() : "") }
            try skip()
            skipSpace()
            if peek == UInt8(ascii: ",") { i += 1 }
        }
    }

    // MARK: Long lists of plain data as text

    /// A list of at least FlightTreeBuilder.jsonListMinimum items of plain data (no `$`-encoded strings, no `__proto__`
    /// key, finite numbers, strings that JSON.parse reads as this reader does) as its JSON text, a slice of the row,
    /// without building its values: only the tree builder's user client components keep it so (FlightValue.listValues
    /// for everyone else). The Shop's Search list (5,000 summaries, 0.66 MB) built ~7 MB of values on the way to the
    /// same text. Nil, and the position unchanged, for anything else.
    private mutating func plainListText() -> String? {
        let start = i
        var count = 0
        i += 1
        skipSpace()
        if peek == UInt8(ascii: "]") { i = start; return nil }
        while skipPlain() {
            count += 1
            skipSpace()
            let c = peek
            i += 1
            if c == UInt8(ascii: "]") {
                guard count >= FlightTreeBuilder.jsonListMinimum else { break }
                return String(decoding: UnsafeBufferPointer(rebasing: buf[start..<i]), as: UTF8.self)
            }
            guard c == UInt8(ascii: ",") else { break }
        }
        i = start
        return nil
    }

    /// Skips one value of plain data (see plainListText); false at anything else.
    private mutating func skipPlain(_ level: Int = 0) -> Bool {
        skipSpace()
        guard i < buf.count, depth + level < Self.maxDepth else { return false }
        switch buf[i] {
        case UInt8(ascii: "\""):
            return i + 1 < buf.count && buf[i + 1] != UInt8(ascii: "$") && skipPlainString()
        case UInt8(ascii: "["), UInt8(ascii: "{"):
            let isObject = buf[i] == UInt8(ascii: "{"), close = isObject ? UInt8(ascii: "}") : UInt8(ascii: "]")
            i += 1
            skipSpace()
            if peek == close { i += 1; return true }
            while true {
                if isObject {
                    skipSpace()
                    let key = i + 1
                    guard peek == UInt8(ascii: "\""), skipPlainString(),
                          !(i - key == 10 && memcmp(buf.baseAddress! + key, "__proto__", 9) == 0) else { return false }
                    skipSpace()
                    guard peek == UInt8(ascii: ":") else { return false }
                    i += 1
                }
                guard skipPlain(level + 1) else { return false }
                skipSpace()
                let c = peek
                i += 1
                if c == close { return true }
                guard c == UInt8(ascii: ",") else { return false }
            }
        case UInt8(ascii: "t"): return (try? literal("true")) != nil
        case UInt8(ascii: "f"): return (try? literal("false")) != nil
        case UInt8(ascii: "n"): return (try? literal("null")) != nil
        default: return skipPlainNumber()
        }
    }

    /// A string JSON.parse reads as `string()` does: no raw control characters, no unpaired surrogate escapes.
    private mutating func skipPlainString() -> Bool {
        i += 1
        while i < buf.count {
            let c = buf[i]
            i += 1
            if c == UInt8(ascii: "\"") { return true }
            if c < 0x20 { return false }
            guard c == UInt8(ascii: "\\"), i < buf.count else { continue }
            let e = buf[i]
            i += 1
            switch Unicode.Scalar(e) {
            case "\"", "\\", "/", "b", "f", "n", "r", "t": continue
            case "u":
                guard let code = try? hex4() else { return false }
                guard (0xD800..<0xE000).contains(code) else { continue }
                guard code < 0xDC00, i + 1 < buf.count, buf[i] == UInt8(ascii: "\\"), buf[i + 1] == UInt8(ascii: "u") else { return false }
                i += 2
                guard let low = try? hex4(), (0xDC00..<0xE000).contains(low) else { return false }
            default: return false
            }
        }
        return false
    }

    /// A JSON number (no leading zeros) that a Double holds finitely.
    private mutating func skipPlainNumber() -> Bool {
        let start = i
        func digits() -> Int {
            let from = i
            while i < buf.count, (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(buf[i]) { i += 1 }
            return i - from
        }
        if peek == UInt8(ascii: "-") { i += 1 }
        let first = i, n = digits()
        guard n > 0, n == 1 || buf[first] != UInt8(ascii: "0") else { return false }
        var simple = n <= 15
        if peek == UInt8(ascii: ".") { i += 1; guard digits() > 0 else { return false } }
        if peek == UInt8(ascii: "e") || peek == UInt8(ascii: "E") {
            i += 1
            if peek == UInt8(ascii: "+") || peek == UInt8(ascii: "-") { i += 1 }
            guard digits() > 0 else { return false }
            simple = false
        }
        return simple || Double(String(decoding: UnsafeBufferPointer(rebasing: buf[start..<i]), as: UTF8.self))?.isFinite == true
    }

    /// Skips any value without building it.
    private mutating func skip() throws {
        skipSpace()
        var depth = 0
        repeat {
            guard i < buf.count else { throw SyntaxError() }
            switch buf[i] {
            case UInt8(ascii: "\""): try skipString()
            case UInt8(ascii: "["), UInt8(ascii: "{"): depth += 1; i += 1
            case UInt8(ascii: "]"), UInt8(ascii: "}"): depth -= 1; i += 1
            case UInt8(ascii: ","), UInt8(ascii: ":"): i += 1
            default:
                if depth == 0 { // a literal or number ends before a delimiter
                    while i < buf.count, ![UInt8(ascii: ","), UInt8(ascii: "]"), UInt8(ascii: "}")].contains(buf[i]) { i += 1 }
                } else {
                    i += 1
                }
            }
        } while depth > 0
    }

    private mutating func skipString() throws {
        i += 1
        while i < buf.count {
            switch buf[i] {
            case UInt8(ascii: "\\"): i += 2
            case UInt8(ascii: "\""): i += 1; return
            default: i += 1
            }
        }
        throw SyntaxError()
    }

    private mutating func skipValue() throws {
        skipSpace()
        guard peek == UInt8(ascii: "\"") else { _ = try value(); return }
        i += 1
        while i < buf.count {
            switch buf[i] {
            case UInt8(ascii: "\\"): i += 2
            case UInt8(ascii: "\""): i += 1; return
            default: i += 1
            }
        }
        throw SyntaxError()
    }

    private mutating func string() throws -> String {
        i += 1
        let start = i
        while i < buf.count {
            switch buf[i] {
            case UInt8(ascii: "\""):
                let s = String(decoding: UnsafeBufferPointer(rebasing: buf[start..<i]), as: UTF8.self)
                i += 1
                return s
            case UInt8(ascii: "\\"):
                return try escapedString(from: start)
            default:
                i += 1
            }
        }
        throw SyntaxError()
    }

    private mutating func escapedString(from start: Int) throws -> String {
        var out = Array(buf[start..<i])
        while i < buf.count {
            let c = buf[i]
            i += 1
            if c == UInt8(ascii: "\"") { return String(decoding: out, as: UTF8.self) }
            guard c == UInt8(ascii: "\\") else { out.append(c); continue }
            guard i < buf.count else { break }
            let e = buf[i]
            i += 1
            switch Unicode.Scalar(e) {
            case "\"", "\\", "/": out.append(e)
            case "b": out.append(0x08)
            case "f": out.append(0x0C)
            case "n": out.append(0x0A)
            case "r": out.append(0x0D)
            case "t": out.append(0x09)
            case "u":
                var code = try hex4()
                // A high surrogate combines with an immediately following \u low surrogate.
                if (0xD800..<0xDC00).contains(code), i + 1 < buf.count, buf[i] == UInt8(ascii: "\\"), buf[i + 1] == UInt8(ascii: "u") {
                    let mark = i
                    i += 2
                    let low = try hex4()
                    if (0xDC00..<0xE000).contains(low) { code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00) } else { i = mark }
                }
                UTF8.encode(Unicode.Scalar(code) ?? "\u{FFFD}") { out.append($0) }
            default:
                throw SyntaxError()
            }
        }
        throw SyntaxError()
    }

    private mutating func hex4() throws -> UInt32 {
        guard i + 4 <= buf.count else { throw SyntaxError() }
        var v: UInt32 = 0
        for _ in 0..<4 {
            let c = buf[i]
            i += 1
            switch c {
            case UInt8(ascii: "0")...UInt8(ascii: "9"): v = v << 4 | UInt32(c - 48)
            case UInt8(ascii: "a")...UInt8(ascii: "f"): v = v << 4 | UInt32(c - 87)
            case UInt8(ascii: "A")...UInt8(ascii: "F"): v = v << 4 | UInt32(c - 55)
            default: throw SyntaxError()
            }
        }
        return v
    }

    private mutating func number() throws -> FlightValue {
        let start = i
        if peek == UInt8(ascii: "-") { i += 1 }
        var integer = 0
        var digits = 0
        while i < buf.count, (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(buf[i]) {
            integer = integer &* 10 &+ Int(buf[i] - 48)
            digits += 1
            i += 1
        }
        guard digits > 0 else { throw SyntaxError() }
        let integerEnd = i
        while i < buf.count, Self.isNumberTail(buf[i]) { i += 1 }
        // Fast path for plain integers that a Double holds exactly.
        if i == integerEnd && digits <= 15 { return .number(Double(buf[start] == UInt8(ascii: "-") ? -integer : integer)) }
        guard let d = Double(String(decoding: UnsafeBufferPointer(rebasing: buf[start..<i]), as: UTF8.self)) else {
            throw SyntaxError()
        }
        return .number(d)
    }

    private static func isNumberTail(_ c: UInt8) -> Bool {
        switch Unicode.Scalar(c) {
        case "0"..."9", ".", "e", "E", "+", "-": return true
        default: return false
        }
    }

    private mutating func literal(_ word: StaticString) throws {
        let n = word.utf8CodeUnitCount
        guard i + n <= buf.count, memcmp(buf.baseAddress! + i, word.utf8Start, n) == 0 else { throw SyntaxError() }
        i += n
    }
}

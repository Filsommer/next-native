import Foundation

/// One Flight row, `<hexId>:<tag><body>`. `tag` is 0 for model (JSON) rows.
struct FlightRow {
    var id: Int
    var tag: UInt8
    var body: ArraySlice<UInt8>
    /// Where `body` starts in the whole stream.
    var offset: Int
}

/// Incremental row splitter, a port of React's `processBinaryChunk` state machine.
///
/// Length-prefixed tags (`T` text and the typed arrays) carry `<hexByteLength>,` followed by exactly that many
/// bytes and no newline; every other row runs to `\n`. Rows may span `feed` calls. Bodies stay bytes, so a
/// chunk boundary inside a multi-byte UTF-8 sequence is harmless. A row is emitted only once it is whole: a stream that
/// stops inside one was cut short (`isCut`), and that row is never parsed.
struct FlightTokenizer {
    private enum State { case id, tag, length, line, fixed }

    private var state = State.id
    private var id = 0
    private var tag: UInt8 = 0
    private var remaining = 0          // `.fixed`: body bytes still expected
    private var carry: [UInt8] = []    // start of a row that began in an earlier chunk
    /// Bytes of the earlier chunks, and where the current row's body starts (stream offsets).
    private(set) var consumed = 0
    private var bodyStart = 0
    /// A row's first byte (its id) was read and the row is not whole yet.
    private var inRow = false
    /// Next 16.4: responses the router may cache start with a marker byte before the first row, `~` (partial: dynamic
    /// holes left) or `#` (complete). Nil when the stream has none.
    private(set) var isPartial: Bool?

    mutating func feed(_ bytes: [UInt8], _ emit: (FlightRow) -> Void) {
        bytes.withUnsafeBufferPointer { buf in
            let n = buf.count
            var i = 0
            if consumed == 0, let first = buf.first, first == UInt8(ascii: "#") || first == UInt8(ascii: "~") {
                isPartial = first == UInt8(ascii: "~")
                i = 1
            }
            while i < n {
                switch state {
                case .id:
                    let c = buf[i]
                    i += 1
                    inRow = true
                    if c == UInt8(ascii: ":") { state = .tag } else { id = id &* 16 &+ Self.hexValue(c) }
                case .tag:
                    let c = buf[i]
                    if Self.isLengthPrefixed(c) {
                        tag = c; state = .length; i += 1
                    } else if (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(c) || c == UInt8(ascii: "#")
                                || c == UInt8(ascii: "r") || c == UInt8(ascii: "x") {
                        tag = c; state = .line; i += 1
                    } else {
                        tag = 0; state = .line // model row: the JSON starts at this byte
                    }
                    bodyStart = consumed + i
                case .length:
                    let c = buf[i]
                    i += 1
                    // a non-hex byte or a wrapped length must not make `.fixed` slice backwards (never crash)
                    if c == UInt8(ascii: ",") { state = .fixed; bodyStart = consumed + i } else { remaining = max(0, remaining &* 16 &+ Self.hexValue(c)) }
                case .line:
                    if let nl = memchr(buf.baseAddress! + i, 0x0A, n - i) {
                        let end = buf.baseAddress!.distance(to: nl.assumingMemoryBound(to: UInt8.self))
                        finishRow(bytes[i..<end], emit)
                        i = end + 1
                    } else {
                        carry += bytes[i...]
                        i = n
                    }
                case .fixed:
                    if n - i >= remaining {
                        let end = i + remaining
                        finishRow(bytes[i..<end], emit)
                        i = end
                    } else {
                        carry += bytes[i...]
                        remaining -= n - i
                        i = n
                    }
                }
            }
        }
        consumed += bytes.count
    }

    /// The bytes fed so far stop inside a row. React ends every row (a newline; `T` and typed-array rows after their
    /// byte length), so at the end of a stream this means the response was cut short: a dropped connection the HTTP
    /// stack did not report, or an intermediary that ended the body early (flight-resilience).
    var isCut: Bool { inRow }

    /// Typed-array rows (`A O o U S s L l G g M m V b`): length-prefixed like `T`, but binary.
    static func isBinary(_ tag: UInt8) -> Bool { tag != UInt8(ascii: "T") && isLengthPrefixed(tag) }

    private static func isLengthPrefixed(_ c: UInt8) -> Bool {
        switch Unicode.Scalar(c) {
        case "T", "A", "O", "o", "b", "U", "S", "s", "L", "l", "G", "g", "M", "m", "V": return true
        default: return false
        }
    }

    private static func hexValue(_ c: UInt8) -> Int {
        Int(c) - (c > 96 ? 87 : c > 64 ? 55 : 48)
    }

    private mutating func finishRow(_ tail: ArraySlice<UInt8>, _ emit: (FlightRow) -> Void) {
        let body = carry.isEmpty ? tail : ArraySlice(carry + tail)
        emit(FlightRow(id: id, tag: tag, body: body, offset: bodyStart))
        state = .id
        inRow = false
        id = 0
        tag = 0
        remaining = 0
        carry = []
    }
}

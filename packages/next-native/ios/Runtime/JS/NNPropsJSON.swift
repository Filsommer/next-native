// Island props as JSON text for `__nnMountIsland` / `__nnUpdateIsland` (islands.js JSON.parses them), as Android's
// NNJSONWriter writes them, members in the server's order (NNOrderedMap; JSON.parse puts index keys first itself). Plain Flight data (arrays and objects of strings, numbers, booleans, null) is written
// straight from its Flight values (`Raw`); only the props' markers (slots of server children, client elements, dates,
// Server Actions) go through Swift dictionaries. JSONSerialization took 38 ms and 8 MB of Foundation objects for the
// Shop's Search page (its island gets all 5,000 product summaries); this writes the same 775 KB of text directly.

import Foundation

enum NNPropsJSON {
    /// JSON text of a plain Flight value, embedded as is by `serialize`.
    struct Raw { let text: String }
    /// An object whose members are written in this order (a web island's server children: the same text every render).
    struct Ordered { let pairs: [(String, Any)] }

    /// `value` as JSON text, or nil when it holds what `NNIslandScreen.json` turns into markers (React elements,
    /// tagged values). `undefined` is the islands' `"$undefined"` marker, as there.
    static func plain(_ value: NNValue) -> Raw? {
        var out = ""
        return write(value, to: &out) ? Raw(text: out) : nil
    }

    private static func write(_ v: NNValue, to out: inout String) -> Bool {
        switch v {
        case .null: out += "null"
        case .undefined: out += "\"$undefined\""
        case .bool(let b): out += b ? "true" : "false"
        case .number(let n): number(n, to: &out)
        case .string(let s): string(s, to: &out)
        case .array(let a):
            out += "["
            for (i, x) in a.enumerated() {
                if i > 0 { out += "," }
                guard write(x, to: &out) else { return false }
            }
            out += "]"
        case .object(let o):
            out += "{"
            var first = true
            for (k, x) in o {
                if !first { out += "," }
                first = false
                string(k, to: &out)
                out += ":"
                guard write(x, to: &out) else { return false }
            }
            out += "}"
        case .nodes, .tagged: return false
        }
        return true
    }

    /// The props `NNIslandScreen` describes: ordered maps (written in their order), marker dictionaries, arrays and scalars, `Raw` text, and Foundation values
    /// (a bound Server Action's arguments), which JSONSerialization writes.
    static func serialize(_ value: Any) -> String {
        var out = ""
        serialize(value, to: &out)
        return out
    }

    private static func serialize(_ v: Any, to out: inout String) {
        switch v {
        case let raw as Raw: out += raw.text
        case let o as Ordered:
            out += "{"
            for (i, (k, x)) in o.pairs.enumerated() {
                if i > 0 { out += "," }
                string(k, to: &out)
                out += ":"
                serialize(x, to: &out)
            }
            out += "}"
        case let s as String: string(s, to: &out)
        case let o as NNOrderedMap<Any>: // props in the server's order
            out += "{"
            for (i, (k, x)) in o.enumerated() {
                if i > 0 { out += "," }
                string(k, to: &out)
                out += ":"
                serialize(x, to: &out)
            }
            out += "}"
        case let o as [String: Any]: // markers ({"$nnDate": …}, slots): their order does not matter
            out += "{"
            var first = true
            for (k, x) in o {
                if !first { out += "," }
                first = false
                string(k, to: &out)
                out += ":"
                serialize(x, to: &out)
            }
            out += "}"
        case let a as [Any]:
            out += "["
            for (i, x) in a.enumerated() {
                if i > 0 { out += "," }
                serialize(x, to: &out)
            }
            out += "]"
        case is NSNull: out += "null"
        default:
            // exact Swift types first: an NSNumber also casts to Bool, Int and Double
            if type(of: v) == Bool.self, let b = v as? Bool { out += b ? "true" : "false" }
            else if type(of: v) == Int.self, let i = v as? Int { out += String(i) }
            else if type(of: v) == Double.self, let d = v as? Double { number(d, to: &out) }
            else if let data = try? JSONSerialization.data(withJSONObject: v, options: .fragmentsAllowed) { out += String(decoding: data, as: UTF8.self) }
            else { out += "null" }
        }
    }

    /// JSON numbers: integers without a fraction, others in Swift's shortest round-trip form (valid JSON, read back
    /// exactly); NaN and infinities, which JSON lacks, as null (JSON.stringify's choice).
    private static func number(_ n: Double, to out: inout String) {
        if !n.isFinite { out += "null" } else if n == n.rounded(), n.magnitude < 1e15 { out += String(Int64(n)) } else { out += n.description }
    }

    private static func string(_ s: String, to out: inout String) {
        out += "\""
        if !s.utf8.contains(where: { $0 < 0x20 || $0 == 0x22 || $0 == 0x5C }) {
            out += s // nothing to escape (most strings)
        } else {
            for scalar in s.unicodeScalars {
                switch scalar {
                case "\"": out += "\\\""
                case "\\": out += "\\\\"
                case "\n": out += "\\n"
                case "\r": out += "\\r"
                case "\t": out += "\\t"
                case "\u{00}"..."\u{1F}": out += String(format: "\\u%04x", scalar.value)
                default: out.unicodeScalars.append(scalar)
                }
            }
        }
        out += "\""
    }
}

import Foundation

/// JSON in the reference parser's output shape (`{"t":"el",…}`, tagged values as `{"$type","value"}`),
/// serialized canonically: sorted keys, JavaScript number and string formatting, so equal trees give equal
/// text. Encodes the JSON inside `.tagged("Map"|"Set"|…, json)` values; also handy for debug dumps and tests.
indirect enum FlightJSON {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([FlightJSON])
    case object([String: FlightJSON])

    var text: String {
        var out = ""
        write(to: &out)
        return out
    }

    private func write(to out: inout String) {
        switch self {
        case .null: out += "null"
        case .bool(let b): out += b ? "true" : "false"
        case .number(let n): out += n.isFinite ? Self.numberString(n) : "null"
        case .string(let s): Self.writeString(s, to: &out)
        case .array(let items):
            out += "["
            for (i, item) in items.enumerated() {
                if i > 0 { out += "," }
                item.write(to: &out)
            }
            out += "]"
        case .object(let members):
            out += "{"
            // JavaScript sorts strings by UTF-16 code units.
            for (i, key) in members.keys.sorted(by: { $0.utf16.lexicographicallyPrecedes($1.utf16) }).enumerated() {
                if i > 0 { out += "," }
                Self.writeString(key, to: &out)
                out += ":"
                members[key]!.write(to: &out)
            }
            out += "}"
        }
    }

    /// `String(n)` as JavaScript prints it (ECMAScript Number::toString over the shortest round-trip digits).
    static func numberString(_ n: Double) -> String {
        if n.isNaN { return "NaN" }
        if n.isInfinite { return n < 0 ? "-Infinity" : "Infinity" }
        if n == 0 { return "0" }
        if n == n.rounded(), n.magnitude < 1e15 { return String(Int64(n)) }
        // Swift prints the same shortest digits in another layout ("1.5e-07", "1.2345678901234568e+17", "0.0025").
        let swift = String(n.magnitude).split(separator: "e")
        let mantissa = swift[0]
        var point = (mantissa.firstIndex(of: ".").map { mantissa.distance(from: mantissa.startIndex, to: $0) } ?? mantissa.count)
            + (swift.count > 1 ? Int(swift[1]) ?? 0 : 0)
        var digits = Array(mantissa.filter { $0 != "." })
        while digits.count > 1, digits.first == "0" { digits.removeFirst(); point -= 1 }
        while digits.count > 1, digits.last == "0" { digits.removeLast() }
        let d = String(digits), k = digits.count
        let text: String
        if k <= point && point <= 21 {
            text = d + String(repeating: "0", count: point - k)
        } else if 0 < point && point <= 21 {
            text = d.prefix(point) + "." + d.dropFirst(point)
        } else if -6 < point && point <= 0 {
            text = "0." + String(repeating: "0", count: -point) + d
        } else {
            let e = point - 1
            text = d.prefix(1) + (k > 1 ? "." + d.dropFirst() : "") + (e < 0 ? "e-" : "e+") + String(abs(e))
        }
        return n < 0 ? "-" + text : text
    }

    private static func writeString(_ s: String, to out: inout String) {
        out += "\""
        defer { out += "\"" }
        guard s.utf8.contains(where: { $0 < 0x20 || $0 == 0x22 || $0 == 0x5C }) else { return out += s } // nothing to escape
        for scalar in s.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{00}"..."\u{1F}": out += String(format: "\\u%04x", scalar.value)
            default: out.unicodeScalars.append(scalar)
            }
        }
    }
}

extension FlightJSON {
    /// `value` as JSON text if it is plain data (null, booleans, numbers, strings, arrays and objects of them), else
    /// nil. Numbers in Swift's shortest round-trip form (valid JSON, read back exactly).
    static func plainText(_ value: FlightValue) -> String? {
        var out = ""
        return write(value, to: &out) ? out : nil
    }

    private static func write(_ v: FlightValue, to out: inout String) -> Bool {
        switch v {
        case .null: out += "null"
        case .bool(let b): out += b ? "true" : "false"
        case .number(let n):
            guard n.isFinite else { return false }
            out += n == n.rounded() && n.magnitude < 1e15 ? String(Int64(n)) : n.description
        case .string(let s): writeString(s, to: &out)
        case .array(let items):
            out += "["
            for (i, item) in items.enumerated() {
                if i > 0 { out += "," }
                guard write(item, to: &out) else { return false }
            }
            out += "]"
        case .object(let members):
            out += "{"
            var first = true
            for (key, member) in members {
                if !first { out += "," }
                first = false
                writeString(key, to: &out)
                out += ":"
                guard write(member, to: &out) else { return false }
            }
            out += "}"
        default: return false // undefined, elements, references, tagged values
        }
        return true
    }
}

extension NNValue {
    /// `.tagged(type: jsonType, value: text)`: plain data kept as its JSON text (FlightTreeBuilder.jsonListMinimum).
    static let jsonType = "JSON"

    /// The value with plain data kept as JSON text read back into values (a native override's props).
    var materialized: NNValue {
        guard case .tagged(Self.jsonType, let text) = self,
              let parsed = try? FlightJSONReader.parse(ArraySlice(text.utf8), revive: false) else { return self }
        func plain(_ v: FlightValue) -> NNValue {
            switch v {
            case .bool(let b): return .bool(b)
            case .number(let n): return .number(n)
            case .string(let s): return .string(s)
            case .array(let a): return .array(a.map(plain))
            case .object(let o): return .object(o.mapValues(plain))
            default: return .null
            }
        }
        return plain(parsed)
    }

    var flightJSON: FlightJSON {
        if case .tagged(Self.jsonType, _) = self { return materialized.flightJSON } // as it was parsed
        switch self {
        case .null, .undefined: return .null // undefined only survives inside arrays, where JSON has null
        case .bool(let b): return .bool(b)
        case .number(let n): return .number(n)
        case .string(let s): return .string(s)
        case .array(let a): return .array(a.map(\.flightJSON))
        case .object(let o): return .object(o.mapValues(\.flightJSON).dictionary)
        case .nodes(let nodes): return .object(["$type": .string("Nodes"), "nodes": NNNode.flightJSON(nodes)])
        case .tagged(let type, let value): return .object(["$type": .string(type), "value": .string(value)])
        }
    }
}

extension NNNode {
    /// Lazy rows are written as the nodes they stand for, so the JSON matches an eager parse.
    var flightJSON: FlightJSON {
        switch self {
        case let .element(tag, key, props, children):
            var o: [String: FlightJSON] = ["t": .string("el"), "tag": .string(tag), "props": Self.props(props),
                                           "children": Self.flightJSON(children)]
            if let key { o["key"] = .string(key) }
            return .object(o)
        case .text(let v):
            return .object(["t": .string("text"), "v": .string(v)])
        case let .client(ref, key, props, children):
            var o: [String: FlightJSON] = ["t": .string("client"), "id": .string(ref.id), "export": .string(ref.exportName),
                                           "modulePath": ref.modulePath.map(FlightJSON.string) ?? .null,
                                           "props": Self.props(props), "children": Self.flightJSON(children)]
            if let builtin = ref.builtin { o["builtin"] = .string(builtin) }
            if let key { o["key"] = .string(key) }
            return .object(o)
        case let .suspense(fallback, children):
            return .object(["t": .string("suspense"), "fallback": Self.flightJSON(fallback), "children": Self.flightJSON(children)])
        case .lazyRows(let rows):
            return Self.flightJSON(rows.nodes)
        case .pending(let chunk):
            return .object(["t": .string("pending"), "chunk": .string(chunk)])
        case let .error(chunk, digest, message):
            var o: [String: FlightJSON] = ["t": .string("error"), "chunk": .string(chunk)]
            if let digest { o["digest"] = .string(digest) }
            if let message { o["message"] = .string(message) }
            return .object(o)
        case let .redirect(url, mode, status):
            return .object(["t": .string("redirect"), "url": .string(url), "mode": .string(mode), "status": .number(Double(status))])
        }
    }

    private static func props(_ props: NNObject) -> FlightJSON { .object(props.mapValues(\.flightJSON).dictionary) }

    static func flightJSON(_ nodes: [NNNode]) -> FlightJSON {
        .array(nodes.flatMap { node -> [FlightJSON] in
            if case .lazyRows(let rows) = node { return rows.nodes.map(\.flightJSON) }
            return [node.flightJSON]
        })
    }
}

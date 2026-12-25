#if DEBUG
// React's debug channel for the dev inspector (SPEC §13). Next 16 renders dev payloads with a separate debug stream:
// the server components' ReactComponentInfo rows (`{name, env, owner, stack, props}`) and every element's creation
// stack (`[[function, file, line, column, enclosing line, enclosing column, async]]`) are not in the RSC response but go
// to the HMR socket of the document that made the request, as binary frames `[0][id length][request id][Flight rows]`
// (an empty chunk ends a request). The shell's HMR socket connects with `?id=<session>`, its route requests send that
// session and their own id (`x-nextjs-html-request-id`, `x-nextjs-request-id`), and dev payloads keep the row ids their
// elements point at (FlightDebugSlots).

import Foundation

@MainActor
final class NNDebugChannel {
    static let shared = NNDebugChannel()

    /// The "document" this shell is to `next dev`.
    let session = "nn-" + UUID().uuidString.prefix(8).lowercased()
    private var requests = 0
    /// Raw rows per request id, oldest first; the last `keep` requests are kept.
    private var streams: [(id: String, bytes: [UInt8])] = []
    private var parsed: [String: [Int: Any]] = [:]
    private let keep = 32

    func nextRequestId() -> String {
        requests += 1
        return "\(session)-\(requests)"
    }

    /// One binary frame of the HMR socket.
    func receive(_ frame: Data) {
        let bytes = [UInt8](frame)
        guard bytes.count >= 2, bytes[0] == 0 else { return } // 0: REACT_DEBUG_CHUNK
        let n = Int(bytes[1])
        guard bytes.count >= 2 + n else { return }
        let id = String(decoding: bytes[2..<2 + n], as: UTF8.self)
        guard id.hasPrefix(session), bytes.count > 2 + n else { return }
        if let i = streams.firstIndex(where: { $0.id == id }) {
            streams[i].bytes += bytes[(2 + n)...]
        } else {
            streams.append((id, Array(bytes[(2 + n)...])))
            if streams.count > keep { parsed[streams.removeFirst().id] = nil }
        }
        parsed[id] = nil
    }

    /// A model row of `request`'s debug stream as JSON (`"$<hex>"` references left as strings), nil if it never came.
    func row(_ hex: String, request: String) -> Any? {
        guard let id = Int(hex, radix: 16) else { return nil }
        return rows(request)[id]
    }

    /// Resolves `"$<hex>"` against the request's rows; any other value is returned as is.
    func deref(_ value: Any?, request: String) -> Any? {
        guard let s = value as? String, s.hasPrefix("$"), let id = Int(s.dropFirst(), radix: 16) else { return value }
        return rows(request)[id]
    }

    private func rows(_ request: String) -> [Int: Any] {
        if let hit = parsed[request] { return hit }
        guard let bytes = streams.first(where: { $0.id == request })?.bytes else { return [:] }
        var out: [Int: Any] = [:]
        var tokenizer = FlightTokenizer()
        let add = { (row: FlightRow) in
            guard row.tag == 0, let json = try? JSONSerialization.jsonObject(with: Data(row.body), options: .fragmentsAllowed) else { return }
            out[row.id] = json
        }
        tokenizer.feed(bytes, add) // a row still arriving is left out
        parsed[request] = out
        return out
    }
}
#endif

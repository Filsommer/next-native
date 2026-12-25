// Public, unembedded launch pages only. Never read old files, even if cleanup failed.
import Foundation

final class NNLaunchCache: @unchecked Sendable {
    private let file: URL
    private let queue = DispatchQueue(label: "next-native.last-launch", qos: .utility)
    private var generation = 0 // confined to queue, like every access to the file

    init(directory: URL) {
        file = directory.appendingPathComponent("public-launch-v6.rsc")
        // v1 lacked credential checks, v2 misread quoted directives, v3 had no expiry,
        // v4 could outlive Expires or s-maxage, v5 could contain an unchecked Vary variant.
        queue.async {
            for name in ["last-launch.rsc", "public-launch.rsc", "public-launch-v3.rsc", "public-launch-v4.rsc", "public-launch-v5.rsc"] {
                try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
            }
        }
    }

    struct Request {
        fileprivate let generation: Int
        fileprivate let sent: Int64
    }

    struct Permit {
        fileprivate let request: Request
        fileprivate let until: Int64
    }

    /// Take before sending. A sign-out (including one on another route) fences off pending answers.
    func begin(now: Date = Date()) -> Request {
        queue.sync { Request(generation: generation, sent: Int64(now.timeIntervalSince1970 * 1000)) }
    }

    static func anonymous(_ request: URLRequest) -> Bool {
        request.url?.user == nil && request.url?.password == nil && ["Cookie", "Authorization", "Proxy-Authorization"].allSatisfy {
            request.value(forHTTPHeaderField: $0) == nil
        }
    }

    func invalidate() {
        queue.async { [self] in
            generation += 1
            try? FileManager.default.removeItem(at: file)
        }
    }

    // Commas inside quoted extension values are data. A backslash quotes the next
    // character inside a string. Reject an unterminated string even after public.
    private static func directives(_ value: String) -> [Substring]? {
        var fields: [Substring] = []
        var start = value.startIndex
        var quoted = false
        var escaped = false
        let scalars = value.unicodeScalars
        for i in scalars.indices {
            if escaped { escaped = false; continue }
            switch scalars[i] {
            case "\\" where quoted: escaped = true
            case "\"": quoted.toggle()
            case "," where !quoted:
                fields.append(value[start..<i])
                start = scalars.index(after: i)
            default: break
            }
        }
        guard !quoted else { return nil }
        fields.append(value[start...])
        return fields
    }

    // Bound the arithmetic even on a hostile header. Reject overflow instead of truncating Age.
    private static func seconds(_ value: String) -> Int64? {
        guard value.utf8.allSatisfy({ (48...57).contains($0) }), let n = Int64(value), n <= 2_147_483_648 else { return nil }
        return n
    }

    private static func httpDate(_ value: String) -> Int64? {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(secondsFromGMT: 0)
        format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        guard let date = format.date(from: value), format.string(from: date) == value else { return nil }
        return Int64(date.timeIntervalSince1970 * 1000)
    }

    /// A sharing signal and a bounded offline lifetime. Revalidation wins over stale-if-error.
    static func permit(_ response: HTTPURLResponse, started: Request) -> Permit? {
        sharedUntil(response, sent: started.sent, prefetch: false).map { Permit(request: started, until: $0) }
    }

    /// The in-memory prefetch is decoded already, but its referring page (Next-Url) changes.
    static func sharedUntil(_ response: HTTPURLResponse, sent: Int64, prefetch: Bool) -> Int64? {
        guard response.statusCode == 200, response.value(forHTTPHeaderField: "Set-Cookie") == nil,
              let control = response.value(forHTTPHeaderField: "Cache-Control"),
              let fields = directives(control.lowercased()) else { return nil }
        // Only whole-route launches qualify (NNRouter, NNRouteStream): RSC is 1,
        // the other router fields are absent. System headers can change between launches.
        let vary = response.value(forHTTPHeaderField: "Vary") ?? ""
        for field in vary.lowercased().split(separator: ",") {
            switch field.trimmingCharacters(in: .whitespaces) {
            case "", "rsc", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch": continue
            case "next-url" where !prefetch, "accept-encoding" where prefetch: continue
            default: return nil
            }
        }
        var shared = false
        var revalidate = false
        var limits: [String: Int64] = [:]
        for field in fields {
            let pair = field.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            let name = pair[0]
            switch name {
            case "private", "no-store", "no-cache": return nil
            case "public" where pair.count == 1: shared = true
            case "must-revalidate", "proxy-revalidate": revalidate = true
            case "max-age", "s-maxage", "stale-if-error":
                guard limits[name] == nil, pair.count == 2, let n = seconds(pair[1]) else { return nil }
                limits[name] = n
            default: break
            }
        }
        let sharedLimit = limits["s-maxage"]
        guard shared || (sharedLimit ?? 0) > 0 else { return nil }
        // Only max-age overrides Expires on this device. We don't interpret Expires dates.
        guard limits["max-age"] != nil || response.value(forHTTPHeaderField: "Expires") == nil else { return nil }
        let fresh = limits["max-age"] ?? sharedLimit ?? 0
        let grace = prefetch || revalidate ? 0 : (limits["stale-if-error"] ?? 0)
        // Borrowing the shared lifetime also requires revalidation at its deadline (RFC 9111 §5.2.2.10).
        let lifetime = min(fresh + grace, sharedLimit ?? .max)
        guard lifetime > 0,
              let age = seconds(response.value(forHTTPHeaderField: "Age")?.trimmingCharacters(in: .whitespaces) ?? "0") else { return nil }
        // RFC 9111 §4.2.3: count transport and streaming time, including time before the write.
        var origin = sent - age * 1000
        if let date = response.value(forHTTPHeaderField: "Date") {
            guard let stamp = httpDate(date) else { return nil }
            origin = min(origin, stamp)
        }
        let until = origin + lifetime * 1000
        return until > sent ? until : nil
    }

    func save(_ data: Data, key: String, route: String, permit: Permit) {
        queue.async { [self] in
            guard generation == permit.request.generation else { return }
            var out = Data("nn-last-launch 6\n\(key)\n\(route)\n\(permit.request.sent) \(permit.until)\n".utf8)
            out.append(data)
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? out.write(to: file, options: .atomic)
        }
    }

    func read(key: String, route: String, now: Date? = nil) -> Data? {
        queue.sync {
            let prefix = Data("nn-last-launch 6\n\(key)\n\(route)\n".utf8)
            guard let data = try? Data(contentsOf: file), data.starts(with: prefix),
                  let end = data.dropFirst(prefix.count).prefix(42).firstIndex(of: 10) else { return nil }
            let times = String(decoding: data[prefix.count..<end], as: UTF8.self).split(separator: " ", omittingEmptySubsequences: false)
            let ms = Int64((now ?? Date()).timeIntervalSince1970 * 1000)
            guard times.count == 2, let sent = Int64(times[0]), let until = Int64(times[1]),
                  sent <= ms, ms < until else { return nil }
            return Data(data.dropFirst(end + 1))
        }
    }
}

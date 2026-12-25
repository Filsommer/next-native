#if DEBUG
// Dev log: JS console output (NNIslandsRuntime.onLog), the shell's own errors and everything written to stderr
// (NSLog, Swift runtime warnings). Kept in a ring buffer for the agent `logs` method and forwarded to the companion.

import Foundation

@MainActor
final class NNDevLog {
    struct Entry {
        let t: Double // ms since 1970
        let level: String
        let msg: String
        var json: [String: Any] { ["t": t, "level": level, "msg": msg] }
    }

    static let shared = NNDevLog()
    private static let capacity = 500
    private static let jsLevels = ["log", "info", "warn", "error", "debug"]

    private(set) var entries: [Entry] = []
    /// Entries ever added (the ring buffer keeps the last `capacity`).
    private(set) var total = 0
    /// Delivers each new entry (the dev client sends it to the companion).
    var forward: ((Entry) -> Void)?
    private var capturing = false

    func add(_ level: String, _ msg: String) {
        let entry = Entry(t: Date().timeIntervalSince1970 * 1000, level: level, msg: msg)
        entries.append(entry)
        total += 1
        if entries.count > Self.capacity { entries.removeFirst(entries.count - Self.capacity) }
        forward?(entry)
    }

    /// JS console levels: 0 log, 1 info, 2 warn, 3 error, 4 debug.
    func addJS(_ level: Int, _ msg: String) {
        add(Self.jsLevels.indices.contains(level) ? Self.jsLevels[level] : "log", msg)
    }

    func entries(since: Double?) -> [[String: Any]] {
        entries.filter { $0.t > since ?? 0 }.map(\.json)
    }

    /// Tees stderr into the log, line by line; the original stderr (Xcode, `simctl launch --console`) still gets it.
    func captureStandardError() {
        guard !capturing else { return }
        capturing = true
        Self.teeStandardError()
    }

    /// Nonisolated: the pipe's handler runs on a background queue.
    nonisolated private static func teeStandardError() {
        let pipe = Pipe()
        let original = dup(STDERR_FILENO)
        _ = fcntl(original, F_SETNOSIGPIPE, 1) // simctl's stderr pipe may have no reader: EPIPE, not SIGPIPE
        setvbuf(stderr, nil, _IOLBF, 0)
        dup2(pipe.fileHandleForWriting.fileDescriptor, STDERR_FILENO)
        let reader = LineReader()
        pipe.fileHandleForReading.readabilityHandler = { _ in
            let chunk = pipe.fileHandleForReading.availableData // capturing `pipe` keeps the read end open
            _ = chunk.withUnsafeBytes { write(original, $0.baseAddress, $0.count) }
            let lines = reader.lines(appending: chunk).map(stripNSLogPrefix)
            guard !lines.isEmpty else { return }
            Task { @MainActor in lines.forEach { NNDevLog.shared.add("native", $0) } }
        }
    }

    /// Splits a byte stream into lines (used on the pipe's reader queue only).
    private final class LineReader: @unchecked Sendable {
        private var pending = Data()

        func lines(appending chunk: Data) -> [String] {
            pending.append(chunk)
            guard let end = pending.lastIndex(of: UInt8(ascii: "\n")) else { return [] }
            let text = String(decoding: pending[..<end], as: UTF8.self)
            pending.removeSubrange(...end)
            return text.split(separator: "\n").map(String.init)
        }
    }

    /// `2026-10-06 21:00:00.123 NextNative[123:456] msg` → `msg`.
    nonisolated private static func stripNSLogPrefix(_ line: String) -> String {
        guard let r = line.range(of: #"^\d{4}-\d\d-\d\d [\d:.]+(?:[+-]\d{4})? \S+\[\d+:\w+\] "#, options: .regularExpression) else {
            return line
        }
        return String(line[r.upperBound...])
    }
}
#endif

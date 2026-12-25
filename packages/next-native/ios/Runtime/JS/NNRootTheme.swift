// What scripts put on <html> (its class, attributes and style: a theme, a font choice), kept for the next launch's first
// frame: a browser runs the document's theme script before its first paint, JavaScript starts after the first frame here
//. The launch's first render takes the last values; the launch's scripts write them
// again, and one no script wrote by the time the first screen's islands mounted is removed. A launch screen that runs no
// JavaScript shows none of them. One file (Caches), the deployment's: another deployment's launch (and `next dev`) starts
// plain. Android twin: js/NNRootTheme.kt (the same file).

import Foundation

@MainActor
enum NNRootTheme {
    /// Caches/next-native/root-theme: the deployment's key, then each attribute (NNDocument.setRootTheme's) and its value,
    /// NUL-separated.
    static var file: URL? = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
        .appendingPathComponent("next-native/root-theme")
    private static let queue = DispatchQueue(label: "next-native.root-theme", qos: .utility)
    private static var key: String?
    private static var restored = false
    private static var kept: [String: String] = [:]
    /// Restored attributes no script has written in this launch.
    private static var unset: Set<String> = []

    /// Before the process's first render.
    static func restore(_ bundleKey: String?) {
        guard !restored else { return }
        restored = true
        key = bundleKey
        guard let key, let file, let data = try? Data(contentsOf: file) else { return }
        let parts = String(decoding: data, as: UTF8.self).components(separatedBy: "\0")
        guard parts[0] == key else { return }
        for i in stride(from: 1, to: parts.count - 1, by: 2) {
            kept[parts[i]] = parts[i + 1]
        }
        unset = Set(kept.keys)
        show(true)
    }

    /// The launch screen was rendered, before its first frame: whether its JavaScript runs (client components, or scripts
    /// its document holds). Without any, nothing would write the state again: as in a browser, none is on <html> (the file
    /// keeps it for a launch that runs some).
    static func launchRuns(_ scripts: Bool) { show(scripts) }

    /// Puts the restored values on <html>, or takes them off (no script's write).
    private static func show(_ on: Bool) {
        showing = true
        for a in unset { NNDocument.setRootTheme(attribute: a, value: on ? kept[a] ?? "" : "") }
        showing = false
    }
    private static var showing = false

    /// A script set `attribute` (NNDocument.setRootTheme); <body>'s state and custom properties are not kept.
    static func set(_ attribute: String, _ value: String) {
        guard let key, !showing, !attribute.hasPrefix("body") else { return }
        unset.remove(attribute)
        let new: String? = value.isEmpty ? nil : value
        guard kept[attribute] != new else { return }
        kept[attribute] = new
        guard let file else { return }
        let data = kept.isEmpty ? nil : Data(([key] + kept.flatMap { [$0.key, $0.value] }).joined(separator: "\0").utf8)
        queue.async {
            guard let data else { try? FileManager.default.removeItem(at: file); return }
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: file, options: .atomic)
        }
    }

    /// The launch's scripts ran: what none of them wrote goes.
    static func settle() {
        for a in unset { NNDocument.setRootTheme(attribute: a, value: "") }
    }

    /// Tests: a new process.
    static func reset() { restored = false; key = nil; kept = [:]; unset = [] }
}

// localStorage persistence: one JSON file per app, loaded on first use, written atomically off the main thread a
// moment after the last change (and on `flushAll`, which the iOS shell calls when the app goes to the background).
// `session`: sessionStorage, in memory for the app process (the native "tab": a JS reload keeps it, a cold launch
// starts empty).
// The JS side keeps its own copy for reads, so this only sees loads and writes. Keys keep their order (insertion, as
// the JS Map; the file is an array of [key, value] pairs): a relaunch reads them in the order the last run had, the same
// order on both twins (a Swift Dictionary's order is seeded per process: twin-parity-code-read JS-12; the spec leaves the
// order to the user agent, and Chrome's is its hash table's, which can move over a relaunch). Any thread (the bundle may
// evaluate on the launch thread).

import Foundation

final class NNWebStorage {
    private static var instances: [URL: NNWebStorage] = [:]
    private static let instancesLock = NSLock()

    /// One store per file: a reloaded JS context gets the same one.
    static func shared(at url: URL) -> NNWebStorage {
        instancesLock.lock()
        defer { instancesLock.unlock() }
        if let s = instances[url] { return s }
        let s = NNWebStorage(url: url)
        instances[url] = s
        return s
    }

    static let session = NNWebStorage(url: nil)

    static func flushAll() {
        instancesLock.lock()
        let all = Array(instances.values)
        instancesLock.unlock()
        all.forEach { $0.flush() }
    }

    private let url: URL?
    private let lock = NSLock()
    private var items: [String: String]?
    /// `items`' keys in insertion order.
    private var order: [String] = []
    private var dirty = false
    private let queue = DispatchQueue(label: "dev.nextnative.web-storage", qos: .utility)

    private init(url: URL?) { self.url = url }

    /// All entries as JSON ("" when there are none): `pairs` an array of [key, value] in order (`__nnWeb.storageEntries`),
    /// else an object (`__nnWeb.storageLoad`: what runtime JS built before storageEntries reads, content being OTA).
    func load(pairs: Bool) -> String {
        lock.lock()
        defer { lock.unlock() }
        let items = loaded()
        let json: Any = pairs ? Self.pairs(items, order) : items
        guard !items.isEmpty, let data = try? JSONSerialization.data(withJSONObject: json) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    func value(_ key: String) -> String? {
        lock.lock()
        defer { lock.unlock() }
        return loaded()[key]
    }

    func set(_ key: String, _ value: String?) {
        mutate { items, order in
            if let value {
                if items.updateValue(value, forKey: key) == nil { order.append(key) }
            } else if items.removeValue(forKey: key) != nil {
                order.removeAll { $0 == key }
            }
        }
    }

    func clear() {
        mutate { $0.removeAll(); $1.removeAll() }
    }

    private static func pairs(_ items: [String: String], _ order: [String]) -> [[String]] { order.map { [$0, items[$0]!] } }

    /// Writes pending changes now.
    func flush() {
        queue.sync { write() }
    }

    private func mutate(_ change: (inout [String: String], inout [String]) -> Void) {
        lock.lock()
        #if NN_EXPERIMENTAL_JS_WORKER
        // A retiring worker can still finish a callback. Check under the store
        // lock so a write admitted before invalidation finishes before the
        // replacement engine can read or change this store.
        if NNJSChannel.current?.isOpen == false { lock.unlock(); return }
        #endif
        var items = loaded()
        change(&items, &order)
        self.items = items
        let schedule = !dirty && url != nil
        dirty = url != nil
        lock.unlock()
        if schedule { queue.asyncAfter(deadline: .now() + 0.1) { self.write() } }
    }

    /// Lock held.
    private func loaded() -> [String: String] {
        if let items { return items }
        var read: [String: String] = [:]
        // [[key, value], …]; an older file's object keeps its (unordered) keys
        switch url.flatMap({ try? Data(contentsOf: $0) }).flatMap({ try? JSONSerialization.jsonObject(with: $0) }) {
        case let pairs as [[String]]:
            for p in pairs where p.count == 2 && read.updateValue(p[1], forKey: p[0]) == nil { order.append(p[0]) }
        case let object as [String: String]:
            read = object
            order = Array(object.keys)
        default: break
        }
        items = read
        return read
    }

    /// On `queue`.
    private func write() {
        lock.lock()
        guard dirty, let items, let url else { return lock.unlock() }
        let snapshot = Self.pairs(items, order)
        dirty = false
        lock.unlock()
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: snapshot).write(to: url, options: .atomic)
        } catch {
            NSLog("next-native: could not save localStorage: %@", "\(error)")
        }
    }
}

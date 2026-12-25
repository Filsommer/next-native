// The Origin Private File System's native half (src/runtime/web/opfs.js: the API's logic, names, locks and errors live
// there; Android's twin is js/NNFileSystem.kt): plain file operations under the app's storage directory, on paths
// opfs.js builds ("opfs/…" for the file system, "opfs-swap/…" for writables' swap files; nothing else is reachable).
// `__nnWeb.opfs(op, path, path2, number, bytes)`: "stat" → "" | "d" | "f <size> <mtime ms>"; "list" → JSON
// [[name, "f" | "d"], …] or "" when no directory; "mkdir", "touch", "remove" (number 1: recursive), "move" (rename(2):
// replaces a file atomically), "copy", "write" (bytes at offset number), "truncate" → "" or "NotFound" | "NotEmpty" | a
// message; "read" → a Uint8Array or null; "usage" → the bytes of the files under opfs/. Foundation + POSIX only (also
// built into the macOS JSC test harness). Nothing is created until a script calls navigator.storage.getDirectory().

import Foundation
import JavaScriptCore

enum NNWebFileSystem {
    #if NN_EXPERIMENTAL_JS_WORKER
    // JS file locks belong to one context. Finish any admitted operation
    // before a replacement context can access the same files.
    private static let lock = NSLock()
    #endif

    static func call(_ directory: URL, _ op: String, _ path: String, _ path2: String, _ number: Double, _ bytes: JSValue) -> JSValue {
        let context = JSContext.current()!
        // Resolve typed-array arguments and construct JS values outside the file lock.
        func run(_ raw: UnsafeRawBufferPointer?) -> Result {
            access(directory, op, path, path2, number, raw)
        }
        let result = op == "write" ? NNJSBytes.withBytes(bytes) { run($0) } ?? run(nil) : run(nil)
        switch result {
        case .string(let s): return JSValue(object: s, in: context)
        case .data(let data): return NNJSBytes.uint8Array(data, in: context)
        case .missing: return JSValue(nullIn: context)
        }
    }

    private enum Result { case string(String), data(Data), missing }

    private static func access(_ directory: URL, _ op: String, _ path: String, _ path2: String, _ number: Double, _ bytes: UnsafeRawBufferPointer?) -> Result {
        #if NN_EXPERIMENTAL_JS_WORKER
        lock.lock()
        defer { lock.unlock() }
        if NNJSChannel.current?.isOpen == false {
            switch op {
            case "stat", "list": return .string("")
            case "read": return .missing
            case "usage": return .string("0")
            default: return .string("closed")
            }
        }
        #endif
        guard let url = resolve(directory, path) else { return .string("bad path") }
        let p = url.path
        let fm = FileManager.default
        switch op {
        case "stat":
            var st = stat()
            guard lstat(p, &st) == 0 else { return .string("") }
            if st.st_mode & S_IFMT == S_IFDIR { return .string("d") }
            let ms = Int64(st.st_mtimespec.tv_sec) * 1000 + Int64(st.st_mtimespec.tv_nsec) / 1_000_000
            return .string("f \(st.st_size) \(ms)")
        case "list":
            guard isDirectory(p), let names = try? fm.contentsOfDirectory(atPath: p) else { return .string("") }
            let list = names.map { [$0, isDirectory(p + "/" + $0) ? "d" : "f"] }
            return .string(NNWebHost.json(list))
        case "read":
            guard !isDirectory(p), let data = try? Data(contentsOf: url) else { return .missing }
            return .data(data)
        case "usage":
            var total = 0
            if let e = fm.enumerator(at: directory.appendingPathComponent("opfs"), includingPropertiesForKeys: [.fileSizeKey]) {
                for case let f as URL in e { total += (try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
            }
            return .string(String(total))
        default:
            return .string(change(op, url, p, path2, number, bytes, directory))
        }
    }

    private static func change(_ op: String, _ url: URL, _ p: String, _ path2: String, _ number: Double, _ bytes: UnsafeRawBufferPointer?, _ directory: URL) -> String {
        let fm = FileManager.default
        switch op {
        case "mkdir":
            if url.lastPathComponent == "opfs" || url.lastPathComponent == "opfs-swap" {
                try? fm.createDirectory(atPath: directory.path, withIntermediateDirectories: true)
            }
            return mkdir(p, 0o755) == 0 || errno == EEXIST ? "" : failure()
        case "touch":
            let fd = open(p, O_WRONLY | O_CREAT, 0o644)
            guard fd >= 0 else { return failure() }
            close(fd)
            return ""
        case "remove":
            var st = stat()
            guard lstat(p, &st) == 0 else { return "NotFound" }
            if st.st_mode & S_IFMT == S_IFDIR, number != 1, !((try? fm.contentsOfDirectory(atPath: p))?.isEmpty ?? true) { return "NotEmpty" }
            do { try fm.removeItem(atPath: p) } catch { return "\(error)" }
            return ""
        case "move", "copy":
            guard let to = resolve(directory, path2) else { return "bad path" }
            if op == "move" { return rename(p, to.path) == 0 ? "" : failure() }
            do { try fm.copyItem(atPath: p, toPath: to.path) } catch { return fm.fileExists(atPath: p) ? "\(error)" : "NotFound" }
            return ""
        case "write":
            guard let baseOffset = safeOffset(number) else { return "invalid offset" }
            let fd = open(p, O_WRONLY | O_CREAT, 0o644)
            guard fd >= 0 else { return failure() }
            defer { close(fd) }
            guard let raw = bytes, let base = raw.baseAddress else { return "" }
            var at = 0
            while at < raw.count {
                let n = pwrite(fd, base + at, raw.count - at, baseOffset + off_t(at))
                if n <= 0 { return failure() }
                at += n
            }
            return ""
        case "truncate":
            guard let size = safeOffset(number) else { return "invalid size" }
            return truncate(p, size) == 0 ? "" : failure()
        default:
            return "unknown op \(op)"
        }
    }

    private static func safeOffset(_ n: Double) -> off_t? {
        guard n.isFinite, n >= 0, n <= Double(Int64.max / 2) else { return nil }
        return off_t(n)
    }

    /// `path` under `directory` when it is "opfs[/…]" or "opfs-swap[/…]" without empty, "." or ".." components, and
    /// without a NUL (a C path ends there: "opfs/..\0x" would be the storage folder; opfs.js' names allow one).
    private static func resolve(_ directory: URL, _ path: String) -> URL? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard !path.utf8.contains(0), let first = parts.first, first == "opfs" || first == "opfs-swap", !parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) else { return nil }
        return directory.appendingPathComponent(path)
    }

    private static func isDirectory(_ p: String) -> Bool {
        var st = stat()
        return lstat(p, &st) == 0 && st.st_mode & S_IFMT == S_IFDIR
    }

    private static func failure() -> String { errno == ENOENT || errno == ENOTDIR ? "NotFound" : String(cString: strerror(errno)) }
}

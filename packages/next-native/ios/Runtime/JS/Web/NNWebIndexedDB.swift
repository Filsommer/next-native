// IndexedDB's storage (src/runtime/web/idb/backend.js): one SQLite file per app (the system libsqlite3), opened on the
// first `__nnWeb.idbExec`, so an app that never touches `indexedDB` never opens it. The IndexedDB semantics are all
// JS (shared with Android's NNIndexedDB.kt); this runs batches: a JSON array of [sql, ...args] (string args bound,
// null allowed), answered with a JSON array of each statement's rows (arrays of column values) or null, or
// {"error": message} (the batch stops at the failing statement). "@reset" rolls back a transaction a previous JS
// context left open. WAL with synchronous=NORMAL: a committed transaction survives the app being killed.
// Any JS of the app's context can call idbExec, so it runs only the statements backend.js writes (`allowed`, the same
// rule as Android's NNIndexedDB.kt), under an authorizer (no ATTACH / DETACH / PRAGMA / trigger / view / virtual table,
// functions backend.js uses only) and SQLITE_DBCONFIG_DEFENSIVE: no file of the app's container reachable through it
// (ATTACH / VACUUM INTO), no schema writes (sec-runtime-native, review-2 #9).
// Any thread (one lock); Foundation only (also built into the macOS JSC test harness).

import Foundation
import SQLite3

final class NNWebIndexedDB {
    private static var instances: [URL: NNWebIndexedDB] = [:]
    private static let instancesLock = NSLock()

    static func shared(at url: URL) -> NNWebIndexedDB {
        instancesLock.lock()
        defer { instancesLock.unlock() }
        if let s = instances[url] { return s }
        let s = NNWebIndexedDB(url: url)
        instances[url] = s
        return s
    }

    private let url: URL
    private let lock = NSLock()
    private var db: OpaquePointer?
    private var statements: [String: OpaquePointer] = [:]
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self) // SQLITE_TRANSIENT

    private init(url: URL) { self.url = url }

    func exec(_ batchJSON: String) -> String {
        lock.lock()
        defer { lock.unlock() }
        #if NN_EXPERIMENTAL_JS_WORKER
        // The replacement context resets the same connection. A retired
        // callback must not change or end the new context's transaction.
        if NNJSChannel.current?.isOpen == false { return #"{"error":"closed"}"# }
        #endif
        do {
            guard let batch = try JSONSerialization.jsonObject(with: Data(batchJSON.utf8)) as? [[Any]] else { throw Failure("bad batch") }
            let db = try open()
            var out: [Any] = []
            for item in batch {
                guard let sql = item.first as? String else { throw Failure("bad statement") }
                guard sql == "@reset" || Self.allowed(sql) else { throw Failure("not an IndexedDB statement: \(sql.prefix(40))") }
                if sql == "@reset" {
                    if sqlite3_get_autocommit(db) == 0 { sqlite3_exec(db, "ROLLBACK", nil, nil, nil) }
                    out.append(NSNull())
                    continue
                }
                out.append(try run(db, sql, Array(item.dropFirst())))
            }
            return Self.json(out)
        } catch {
            return Self.json(["error": "\(error)"])
        }
    }

    private struct Failure: Error, CustomStringConvertible {
        let description: String
        init(_ d: String) { description = d }
    }

    private func open() throws -> OpaquePointer {
        if let db { return db }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        var handle: OpaquePointer?
        guard sqlite3_open_v2(url.path, &handle, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX, nil) == SQLITE_OK, let handle else {
            let message = handle.map { String(cString: sqlite3_errmsg($0)) } ?? "cannot open"
            sqlite3_close(handle)
            throw Failure(message)
        }
        sqlite3_exec(handle, "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA trusted_schema=OFF", nil, nil, nil)
        Self.defensive(handle)
        sqlite3_set_authorizer(handle, Self.authorize, nil) // after the pragmas above: every later PRAGMA is denied
        db = handle
        return handle
    }

    /// The statements backend.js writes: SELECT / INSERT / DELETE, its own tables and index, a transaction's BEGIN /
    /// COMMIT / ROLLBACK; one statement (no `;`: every value is a bound argument). Android: NNIndexedDB.allowed.
    static func allowed(_ sql: String) -> Bool {
        !sql.contains(";") && sql.range(of: #"^(?:(?:SELECT|INSERT|DELETE) |CREATE (?:TABLE|INDEX) IF NOT EXISTS idb_[a-z_]+[ (]|(?:BEGIN|COMMIT|ROLLBACK)$)"#, options: .regularExpression) != nil
    }

    /// What a statement may do once prepared: read and write the main database's tables, create them (and their
    /// index), transactions, backend.js' functions, the two read-only pragmas navigator.storage.estimate() reads. Not:
    /// ATTACH / DETACH, another PRAGMA, triggers, views, virtual tables, ALTER / DROP, temp objects, another function
    /// (load_extension, …).
    private static let authorize: @convention(c) (UnsafeMutableRawPointer?, Int32, UnsafePointer<CChar>?, UnsafePointer<CChar>?, UnsafePointer<CChar>?, UnsafePointer<CChar>?) -> Int32 = { _, action, a, b, database, _ in
        switch action {
        case SQLITE_PRAGMA: // storage-manager.js: pragma_page_count(), pragma_page_size(), read only
            return b == nil && ["page_count", "page_size"].contains(a.map { String(cString: $0).lowercased() } ?? "") ? SQLITE_OK : SQLITE_DENY
        case SQLITE_SELECT, SQLITE_TRANSACTION: return SQLITE_OK
        case SQLITE_READ, SQLITE_INSERT, SQLITE_UPDATE, SQLITE_DELETE, SQLITE_CREATE_TABLE, SQLITE_CREATE_INDEX, SQLITE_REINDEX: // (CREATE INDEX asks REINDEX)
            return database.map { String(cString: $0) == "main" } ?? true ? SQLITE_OK : SQLITE_DENY
        case SQLITE_FUNCTION:
            return ["count", "max", "min", "coalesce"].contains(b.map { String(cString: $0).lowercased() } ?? "") ? SQLITE_OK : SQLITE_DENY
        default: return SQLITE_DENY
        }
    }

    /// SQLITE_DBCONFIG_DEFENSIVE on: sqlite3_db_config is variadic, which Swift does not import, so it is called through
    /// its address with the arguments where a variadic call puts them (Apple arm64: every variadic argument in its own
    /// 8-byte stack slot, after x0-x7; x86-64: the next registers, as fixed arguments).
    static func defensive(_ db: OpaquePointer) {
        guard let address = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "sqlite3_db_config") else { return } // RTLD_DEFAULT
        let SQLITE_DBCONFIG_DEFENSIVE: Int32 = 1010
        #if arch(arm64)
        typealias Config = @convention(c) (OpaquePointer, Int32, Int, Int, Int, Int, Int, Int, Int, Int) -> Int32
        _ = unsafeBitCast(address, to: Config.self)(db, SQLITE_DBCONFIG_DEFENSIVE, 0, 0, 0, 0, 0, 0, 1, 0)
        #else
        typealias Config = @convention(c) (OpaquePointer, Int32, Int32, UnsafeMutablePointer<Int32>?) -> Int32
        _ = unsafeBitCast(address, to: Config.self)(db, SQLITE_DBCONFIG_DEFENSIVE, 1, nil)
        #endif
    }

    private func run(_ db: OpaquePointer, _ sql: String, _ args: [Any]) throws -> Any {
        let stmt: OpaquePointer
        if let cached = statements[sql] {
            stmt = cached
        } else {
            var s: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &s, nil) == SQLITE_OK, let s else { throw Failure(String(cString: sqlite3_errmsg(db))) }
            statements[sql] = s
            stmt = s
        }
        defer { sqlite3_reset(stmt); sqlite3_clear_bindings(stmt) }
        for (i, arg) in args.enumerated() {
            if let s = arg as? String { sqlite3_bind_text(stmt, Int32(i + 1), s, -1, Self.transient) } else { sqlite3_bind_null(stmt, Int32(i + 1)) }
        }
        var rows: [[Any]] = []
        let columns = sqlite3_column_count(stmt)
        while true {
            let rc = sqlite3_step(stmt)
            if rc == SQLITE_DONE { break }
            guard rc == SQLITE_ROW else { throw Failure("\(String(cString: sqlite3_errmsg(db))) (code \(rc))") }
            var row: [Any] = []
            for c in 0..<columns {
                switch sqlite3_column_type(stmt, c) {
                case SQLITE_INTEGER: row.append(sqlite3_column_int64(stmt, c))
                case SQLITE_FLOAT: row.append(sqlite3_column_double(stmt, c))
                case SQLITE_NULL: row.append(NSNull())
                default: row.append(sqlite3_column_text(stmt, c).map { String(cString: $0) } ?? NSNull()) // NULL: out of memory
                }
            }
            rows.append(row)
        }
        return columns > 0 ? rows : NSNull()
    }

    private static func json(_ v: Any) -> String {
        (try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed])).map { String(decoding: $0, as: UTF8.self) } ?? "{\"error\":\"encoding\"}"
    }
}

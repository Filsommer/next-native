// OTA by deployment on a full disk (App/NNDeploymentStore.swift's prepare), the twin of android/tests/kotlin/OTADiskTests.kt
// (the android-ota post-merge skeptic's disk-full must-fix, which iOS's store shared): run by ../run.sh under bash's
// `ulimit -f 128`, so a write past 128 KB fails part way (SIGXFSZ ignored) and leaves the bytes it wrote, as ENOSPC does.
// A deployment whose style table is 200 KB is prepared three times on that "disk" (a URLProtocol serves it): none of the
// failed attempts may leave a partial file in tmp/; a prepare that fails for another reason (a 503) with stale partials
// in tmp/ empties it; a deployment whose files fit is prepared with nothing left in tmp/.
import Compression
import CryptoKit
import Foundation

signal(SIGXFSZ, SIG_IGN)
var failures: [String] = [], checks = 0
func check(_ ok: Bool, _ message: @autoclosure () -> String) { checks += 1; if !ok { failures.append(message()) } }

func blob(_ text: String, _ ext: String) -> (String, Data) {
    let data = Data(text.utf8)
    return (NNOTAStore.hashName(data) + "." + ext, data)
}
let (bigName, big) = blob("{\"rules\":\"" + String(repeating: "x", count: 200_000) + "\"}", "json")
let (mapName, map) = blob("{\"modules\":{}}", "json")
let (sName, sData) = blob("{\"rules\":\"" + String(repeating: "s", count: 20_000) + "\"}", "json")
func manifest(_ key: String, _ files: [String: String]) -> Data {
    try! JSONSerialization.data(withJSONObject: ["v": 2, "mode": "release", "deployment": key, "pinnable": true, "platform": "ios", "initialRoute": "/",
                                                 "routes": [String: String](), "styles": "styles.json", "moduleMap": "modules.json", "actions": [String: String](),
                                                 "files": files] as [String: Any])
}

/// The server: manifests, blobs (or `blobStatus`), and "/" without a static shell (a 404 from the deployment).
final class Server: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var manifests: [String: Data] = [:]
    nonisolated(unsafe) static var blobs: [String: Data] = [:]
    nonisolated(unsafe) static var blobStatus = 200
    nonisolated(unsafe) static var preparing = ""
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path
        var status = 404, body = Data(), headers: [String: String] = [:]
        if path.hasPrefix("/_next/static/nn/b/") {
            if let b = Server.blobs[String(path.dropFirst("/_next/static/nn/b/".count))] { status = Server.blobStatus; if status == 200 { body = b } }
        } else if path.hasPrefix("/_next/static/nn/"), path.hasSuffix("/ios.json") {
            let key = path.dropFirst("/_next/static/nn/".count).dropLast("/ios.json".count)
            if let m = Server.manifests[String(key)] { status = 200; body = m }
        } else {
            headers["x-nextjs-deployment-id"] = Server.preparing
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
Server.manifests = ["C": manifest("C", ["styles.json": bigName, "modules.json": mapName]), "S": manifest("S", ["styles.json": sName, "modules.json": mapName])]
Server.blobs = [bigName: big, mapName: map, sName: sData]
let config = URLSessionConfiguration.ephemeral
config.protocolClasses = [Server.self]
let session = URLSession(configuration: config)

let fm = FileManager.default
let root = fm.temporaryDirectory.appendingPathComponent("nn-ota-disk-\(UUID().uuidString)")
let dir = root.appendingPathComponent("ota"), app = root.appendingPathComponent("App.app/nn")
try! fm.createDirectory(at: app, withIntermediateDirectories: true)
let store = NNOTAStore(dir: dir, embeddedRoot: app, embeddedKey: "A", embeddedFiles: [:], trust: .init(keys: [], unsigned: true))
func tmpFiles() -> [URL] { (try? fm.contentsOfDirectory(at: dir.appendingPathComponent("tmp"), includingPropertiesForKeys: [.fileSizeKey])) ?? [] }
func tmpBytes() -> Int { tmpFiles().reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) } }
func prepare(_ key: String) -> String {
    Server.preparing = key
    do { _ = try store.prepare(key, origin: URL(string: "http://127.0.0.1:9")!, pinnable: false, session: session); return "prepared" }
    catch { return error.localizedDescription }
}

// is the limit in place? (run.sh: ulimit -f 128)
let probe = root.appendingPathComponent("probe")
let limited = (try? Data(count: 150_000).write(to: probe)) == nil
try? fm.removeItem(at: probe)
check(limited, "the harness's file size limit is not in place (run it as ../run.sh does: bash's ulimit -f 128, 128 KB)")

// three cold launches on the full disk: each prepare of C fails at its style table, and leaves nothing behind
for round in 1...3 {
    let outcome = prepare("C")
    check(outcome != "prepared" && !store.runs("C"), "round \(round): C prepared on a full disk (\(outcome))")
    check(tmpFiles().isEmpty, "round \(round) (\(outcome)): tmp/ keeps \(tmpFiles().count) partial file(s), \(tmpBytes()) bytes")
    check(!fm.fileExists(atPath: dir.appendingPathComponent("b/\(bigName)").path), "round \(round): a partial style table stored under its name")
}
check(fm.fileExists(atPath: dir.appendingPathComponent("b/\(mapName)").path) && fm.fileExists(atPath: dir.appendingPathComponent("d/C.json").path),
      "what fit stays for the next attempt (the module map, the manifest)")

// stale partials (an earlier runtime's), then a prepare that fails for another reason: tmp/ emptied all the same
try! fm.createDirectory(at: dir.appendingPathComponent("tmp"), withIntermediateDirectories: true)
try! Data(count: 32_768).write(to: dir.appendingPathComponent("tmp/\(bigName).stale-1"))
try! Data(count: 60_000).write(to: dir.appendingPathComponent("tmp/\(bigName).stale-2"))
Server.blobStatus = 503
let outcome503 = prepare("C")
check(outcome503.contains("503"), "the blob answering 503 fails the prepare (\(outcome503))")
check(tmpFiles().isEmpty, "a prepare after earlier failed ones: tmp/ still holds \(tmpFiles().count) file(s), \(tmpBytes()) bytes (\(outcome503))")
Server.blobStatus = 200

// a deployment whose files fit: prepared, it runs, nothing left in tmp/
let outcomeS = prepare("S")
check(outcomeS == "prepared" && store.runs("S"), "S prepared (\(outcomeS))")
check(tmpFiles().isEmpty, "after a whole prepare tmp/ holds \(tmpFiles().count) file(s)")

// A compressed embedded page fits in the binary. Its expanded bytes cannot fit in this cache.
// The other page in the batch must still download, and the failed page must remain missing.
do {
    let source = [UInt8](big)
    var packed = [UInt8](repeating: 0, count: 8192)
    let size = compression_encode_buffer(&packed, packed.count, source, source.count, nil, COMPRESSION_LZFSE)
    precondition(size > 0)
    var bytes = Data("pbze".utf8)
    for n in [source.count, source.count, size] { withUnsafeBytes(of: UInt64(n).bigEndian) { bytes.append(contentsOf: $0) } }
    bytes.append(contentsOf: packed.prefix(size))
    try! bytes.write(to: app.appendingPathComponent("large.rscz"))
    let local = NNOTAStore.hashName(big) + ".txt", (other, body) = blob("new page", "txt")
    Server.blobs[other] = body
    var m = try! JSONSerialization.jsonObject(with: manifest("R", ["styles.json": sName, "modules.json": mapName])) as! [String: Any]
    m["prerenders"] = ["/large": local, "/new": other]
    try! JSONSerialization.data(withJSONObject: m).write(to: dir.appendingPathComponent("d/R.json"))
    let pages = NNOTAStore(dir: dir, embeddedRoot: app, embeddedKey: "A", embeddedFiles: [:], trust: store.trust,
                           embeddedRoutes: ["/large": "large.rscz"])
    let batch = try? pages.preparePages("R", origin: URL(string: "http://127.0.0.1:9")!, pinnable: false, session: session)
    check(batch?.failure != nil && batch?.stored == 1 && batch?.bytes == body.count, "a local write failure must not stop other pages")
    check(tmpFiles().isEmpty && pages.missingPages("R") == [local] && pages.data(other) == body, "only complete pages survive a disk error")
}

try? fm.removeItem(at: root)
if failures.isEmpty {
    print("OTA disk: \(checks) checks passed")
} else {
    failures.forEach { print("FAIL \($0)") }
    print("OTA disk: \(failures.count) of \(checks) checks failed")
    exit(1)
}

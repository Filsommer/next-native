// NNDeploymentPolicy and NNOTAStore on macOS (SPEC §15). The policy runs the shared JSON vectors; the store runs on a
// temporary directory with an "app bundle" beside it.

import CryptoKit
import Foundation

var failures: [String] = []
var checks = 0
func check(_ ok: Bool, _ message: @autoclosure () -> String) { checks += 1; if !ok { failures.append(message()) } }

let vectors = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [String: Any]
func cases(_ name: String) -> [[String: Any]] { vectors[name] as! [[String: Any]] }
func state(_ json: Any?) -> NNDeploymentState { NNDeploymentState(json: json as? [String: Any] ?? [:]) }
func describe(_ s: NNDeploymentState) -> String { String(decoding: try! JSONSerialization.data(withJSONObject: s.json, options: .sortedKeys), as: UTF8.self) }
func double(_ v: Any?) -> Double? { (v as? NSNumber)?.doubleValue }

// MARK: - Policy (shared vectors)

do {
    let dir = URL(fileURLWithPath: CommandLine.arguments[1]).deletingLastPathComponent()
    let blank = try! Flight.parse(Data(contentsOf: dir.appendingPathComponent("blank.rsc")), moduleMap: nil)
    let pending = try! Flight.parse(Data(contentsOf: dir.appendingPathComponent("pending.rsc")), moduleMap: nil)
    check(blank.isComplete && NNDeploymentPolicy.blankShell(blank), "parsed empty shell")
    check(!pending.isComplete && !NNDeploymentPolicy.blankShell(pending), "an unresolved body can still paint")
    var page = NNRoutePayload(kind: .initial, buildId: "B", canonicalUrl: "/", tree: [], metadata: NNRouteMetadata(),
                              resources: NNRouteResources(), clientModules: [], isComplete: true)
    check(NNDeploymentPolicy.blankShell(page), "no root")
    page.tree = [.element(tag: "body", key: nil, props: [:], children: [.text(" ")])]
    check(NNDeploymentPolicy.blankShell(page), "empty body")
    page.isPartial = true
    check(!NNDeploymentPolicy.blankShell(page), "an empty partial shell can still paint")
    page.isPartial = false
    page.isComplete = false
    check(!NNDeploymentPolicy.blankShell(page), "still streaming")
    page.isComplete = true
    page.tree = [.client(NNClientRef(id: "1", modulePath: "page", exportName: "default", builtin: nil), key: nil, props: [:], children: [])]
    check(!NNDeploymentPolicy.blankShell(page), "client-only page")
    page.tree = [.redirect(url: "/home", mode: "replace", status: 307)]
    check(!NNDeploymentPolicy.blankShell(page), "redirect")
}

for c in cases("launch") {
    var s = state(c["state"])
    let outcome = NNDeploymentPolicy.launch(&s, binary: c["binary"] as! String, embedded: c["embedded"] as! String, failedAttempt: c["failedAttempt"] as? String)
    check(outcome == c["outcome"] as! String, "launch \(c["name"]!): outcome \(outcome)")
    check(s == state(c["expect"]), "launch \(c["name"]!): state \(describe(s))")
}
for c in cases("arm") {
    var s = state(c["state"])
    let armed = NNDeploymentPolicy.arm(&s, embedded: c["embedded"] as! String, now: double(c["now"])!, attempt: "7")
    check(armed == c["armed"] as! Bool, "arm \(c["name"]!): \(armed)")
    check(s == state(c["expect"]), "arm \(c["name"]!): state \(describe(s))")
}
for c in cases("fallback") {
    var s = state(c["state"])
    let complete = Set(c["complete"] as! [String])
    let fellBack = NNDeploymentPolicy.fallback(&s, embedded: c["embedded"] as! String, complete: complete.contains)
    check(fellBack == c["fellBack"] as! Bool, "fallback \(c["name"]!): \(fellBack)")
    check(s == state(c["expect"]), "fallback \(c["name"]!): state \(describe(s))")
}
for c in cases("latest") {
    var s = state(c["state"])
    let decision = NNDeploymentPolicy.latest(&s, key: c["key"] as! String, runs: c["runs"] as! Bool)
    check(decision == c["decision"] as! String, "latest \(c["name"]!): \(decision)")
    if let expect = c["expect"] { check(s == state(expect), "latest \(c["name"]!): state \(describe(s))") }
}
for c in cases("healthy") {
    var s = state(c["state"])
    NNDeploymentPolicy.healthy(&s, launch: c["launch"] as! Bool)
    check(s == state(c["expect"]), "healthy \(c["name"]!): state \(describe(s))")
}
for c in cases("switch") {
    var s = state(c["state"])
    NNDeploymentPolicy.switchTo(&s, c["key"] as! String, now: double(c["now"])!, attempt: "7")
    check(s == state(c["expect"]), "switch \(c["name"]!): state \(describe(s))")
}
for c in cases("safePoint") {
    let safe = NNDeploymentPolicy.safePoint(now: double(c["now"])!, windowStart: double(c["windowStart"]), firstInput: double(c["firstInput"]),
                                            presenting: c["presenting"] as! Bool)
    check(safe == c["safe"] as! Bool, "safePoint \(c["name"]!): \(safe)")
}
for c in cases("resume") {
    let checks = NNDeploymentPolicy.checksOnResume(backgroundSeconds: double(c["backgroundSeconds"])!, resumeMinutes: double(c["resumeMinutes"]))
    check(checks == c["checks"] as! Bool, "resume \(c["name"]!): \(checks)")
}
/// A build number as the vectors give it: a JSON number or string.
func text(_ v: Any?) -> String? { (v as? String) ?? (v as? NSNumber).map { "\($0)" } }
for c in cases("gate") {
    let blocks = NNDeploymentPolicy.blocks(storeHasNewer: c["storeHasNewer"] as! Bool, build: text(c["build"])!, minimumBuild: text(c["minimumBuild"]),
                                           latestRuns: c["latestRuns"] as! Bool, seenDays: double(c["seenDays"]), graceWeeks: double(c["graceWeeks"]))
    check(blocks == c["blocks"] as! Bool, "gate \(c["name"]!): \(blocks)")
}
for c in cases("payloads") {
    let names = NNDeploymentPolicy.payloadDeployment(header: c["header"] as? String, buildId: c["b"] as? String, deploymentId: c["dpl"] as? String, pinnable: c["pinnable"] as! Bool)
    check(names == c["names"] as? String, "payloads \(c["name"]!): \(names ?? "nil")")
}
for c in cases("versions") {
    let a = c["a"] as! String, b = c["b"] as! String, order = c["order"] as! Int
    let expect: ComparisonResult = order < 0 ? .orderedAscending : order > 0 ? .orderedDescending : .orderedSame
    let reverse: ComparisonResult = order < 0 ? .orderedDescending : order > 0 ? .orderedAscending : .orderedSame
    check(NNDeploymentPolicy.compare(a, b) == expect, "versions \(a) vs \(b): \(NNDeploymentPolicy.compare(a, b).rawValue)")
    check(NNDeploymentPolicy.compare(b, a) == reverse, "versions \(b) vs \(a): \(NNDeploymentPolicy.compare(b, a).rawValue)")
}
for c in cases("installable") {
    let installable = NNDeploymentPolicy.installable(minimumOs: c["minimumOs"] as? String, os: c["os"] as! String)
    check(installable == c["installable"] as! Bool, "installable \(c["name"]!): \(installable)")
}
for c in cases("keys") {
    check(NNOTAStore.isValidKey(c["key"] as! String) == c["valid"] as! Bool, "key \(c["key"]!)")
}

// MARK: - Update policy (shared vectors: updates-vectors.json, skew-lab-decisions)

let updates = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))) as! [String: Any]
for c in updates["required"] as! [[String: Any]] {
    let required = NNDeploymentPolicy.required(requiredBefore: double(c["requiredBefore"]), builtAt: double(c["builtAt"])!)
    check(required == c["required"] as! Bool, "required \(c["name"]!): \(required)")
}
for c in updates["arrival"] as! [[String: Any]] {
    let b = { (k: String) in c[k] as! Bool }
    let arrival = NNDeploymentPolicy.arrival(safe: b("safe"), deferred: b("deferred"), required: b("required"), waiting: b("waiting"), action: b("action"),
                                             holdsInput: b("holdsInput"), presenting: b("presenting"))
    check(arrival == c["arrival"] as! String, "arrival \(c["name"]!): \(arrival)")
}
for c in updates["updateState"] as! [[String: Any]] {
    let s = NNDeploymentPolicy.updateState(store: c["store"] as! Bool, required: c["required"] as? String, pending: c["pending"] as! Bool,
                                           downloading: c["downloading"] as! Bool)
    check(s.state == c["state"] as! String && s.reason == c["reason"] as? String, "updateState \(c["name"]!): \(s)")
}
for c in updates["holdsFirstLaunch"] as! [[String: Any]] {
    let h = NNDeploymentPolicy.holdsFirstLaunch(outcome: c["outcome"] as! String, firstLaunch: c["firstLaunch"] as? String,
                                                firstLaunchPending: c["firstLaunchPending"] as! Bool, hasServer: c["hasServer"] as! Bool, bench: c["bench"] as! Bool,
                                                timeoutMs: double(c["timeoutMs"]))
    check(h == c["holds"] as! Bool, "holdsFirstLaunch \(c["name"]!): \(h)")
}
for c in updates["firstLaunchWait"] as! [[String: Any]] {
    let t = NNDeploymentPolicy.firstLaunchWait(timeoutMs: double(c["timeoutMs"]))
    check(t == double(c["seconds"])!, "firstLaunchWait \(c["name"]!): \(t)")
}
for c in updates["firstLaunchEnd"] as! [[String: Any]] {
    let a = NNDeploymentPolicy.firstLaunchEnd(mode: c["mode"] as? String, reason: c["reason"] as! String, working: c["working"] as? Bool ?? false)
    check(a == c["action"] as! String, "firstLaunchEnd \(c["name"]!): \(a)")
}
do {
    let pendingState = NNDeploymentState(current: "e", binary: "1", firstLaunchPending: true)
    check(pendingState.json["firstLaunchPending"] as? Bool == true, "firstLaunchPending serialized when true")
    check(NNDeploymentState(json: pendingState.json).firstLaunchPending == true, "firstLaunchPending round-trips")
    check(NNDeploymentState(current: "e", binary: "1").json["firstLaunchPending"] == nil, "firstLaunchPending omitted when false")
}

// MARK: - Manifest

func manifest(_ fields: [String: Any]) -> NNManifest? {
    var json: [String: Any] = ["v": 2, "mode": "release", "buildId": "dpl_b", "deployment": "dpl_b", "pinnable": true, "platform": "ios",
                               "runtime": ["abi": 1, "minAbi": 1], "initialRoute": "/", "routes": [:], "moduleMap": "module-map.json",
                               "files": ["styles.json": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json", "module-map.json": "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210.json"],
                               "styles": "styles.json", "islands": NSNull(), "actions": [:], "routing": NSNull(), "web": NSNull(), "presentation": NSNull()]
    for (k, v) in fields { json[k] = v }
    return NNOTAStore.manifest(try! JSONSerialization.data(withJSONObject: json), key: "dpl_b")
}
check(manifest([:])?.files?["module-map.json"] != nil, "a published manifest (the embedded manifest's shape)")
check(manifest(["mode": "dev"]) == nil, "a dev manifest is not a deployment")
check(manifest(["deployment": "dpl_c"]) == nil, "a manifest of another deployment")
check((try? NNModuleMap(json: Data(#"{"12":{"path":"[project]/app/x.tsx","builtin":null,"internal":null}}"#.utf8)))?
        .idMap(for: ["[project]/app/x.tsx": "islands/app/x.tsx.js"]) == ["12": "[project]/app/x.tsx"], "id map of the registry")
check(manifest(["files": ["../etc/passwd": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.js"]]) == nil, "a path outside the bundle")
check(manifest(["files": ["/abs.js": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.js"]]) == nil, "an absolute path")
check(manifest(["files": ["a.js": "../../x.js"]]) == nil, "a blob name with a path")
check(manifest(["files": ["a.js": "0123456789ABCDEF0123456789abcdef0123456789ABCDEF0123456789abcdef.js"]]) == nil, "a blob name that is not lowercase hex")
check(manifest(["files": ["styles.json": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json"]]) == nil, "a module map that is not among its files")
check(manifest(["islands": "islands.js"]) == nil, "an islands.js that is not among its files")
check(NNOTAStore.manifest(try! JSONSerialization.data(withJSONObject: ["v": 2, "mode": "release", "deployment": "a/b", "initialRoute": "/", "routes": [:],
                                                                       "styles": "s", "moduleMap": "m", "files": [:]]), key: "a/b") == nil, "an invalid key")
NNRuntime.device = ["kind": "foldable", "model": "iphone-duo", "posture": "closed"]
check(NNRuntime.appHeader.hasSuffix("; kind=foldable; model=iphone-duo; posture=closed"), "Duo request hints")
NNRuntime.device["posture"] = "open"
check(NNRuntime.serverHeaders["X-Next-Native"]?.hasSuffix("; posture=open") == true, "fresh server headers after unfolding")
NNRuntime.device = ["kind": "desktop"]
check(NNRuntime.appHeader.hasSuffix("; kind=desktop") && !NNRuntime.appHeader.contains("posture"), "desktop has no hinge")
check(NNRuntime.runs(.init(abi: 1, minAbi: 1)), "same ABI runs")
check(!NNRuntime.runs(.init(abi: 2, minAbi: 2)), "content for a newer runtime only")
check(NNRuntime.runs(.init(abi: 2, minAbi: 1)), "newer content that still supports this runtime")
check(NNRuntime.runs(nil), "no runtime field")
// a deployment's Next (next.json, which next-version.ts and the Kotlin twin run too)
let nextVectors = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])
    .deletingLastPathComponent().appendingPathComponent("next.json"))) as! [String: Any]
for c in nextVectors["cases"] as! [[String: Any]] {
    let reads = NNRuntime.readsNext(c["version"] as? String, supported: c["supported"] as? [String])
    check(reads == c["reads"] as! Bool, "readsNext \(c["version"] ?? "nil") with \(c["supported"] ?? "nil"): \(reads) (\(c["why"]!))")
}
check(manifest(["next": "16.5.0", "nextSupported": ["16.4", "16.5"]]).map { $0.nextSupported == ["16.4", "16.5"] } == true, "nextSupported read")
check(NNOTAStore.buildId(Data("0:{\"P\":null,\"b\":\"G_sKNy5_2cy2Eko4\",\"c\":[\"\"]}\n".utf8)) == "G_sKNy5_2cy2Eko4", "build id of a payload")
let moduleRows = (1...60).map { "\(String($0, radix: 16)):I[\($0),[\"/_next/static/chunks/0123456789abcdef.js\",\"x\"],\"default\"]\n" }.joined()
check(NNOTAStore.buildId(Data((moduleRows + "0:{\"P\":null,\"t\":{\"s\":\"\"},\"b\":\"qulGsgnOcqY6nIes\"}\n").utf8)) == "qulGsgnOcqY6nIes",
      "build id of a static shell whose row 0 follows \(moduleRows.utf8.count) B of module rows")
check(NNOTAStore.buildId(Data(moduleRows.utf8)) == nil, "no row 0, no build id")
check(Data(SHA256.hash(data: Data("1,/_full,0,0".utf8)).prefix(12)).base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") == NNOTAStore.fullSegmentRSC, "the /_full segment prefetch's _rsc")
check(manifest(["updates": ["graceWeeks": 2, "ios": ["appStoreId": "123"]], "web": ["preload": "idle", "modules": ["k": "use web"]]])
        .map { $0.updates?.graceWeeks == 2 && $0.updates?.ios?.appStoreId == "123" && $0.web?.preload == "idle" && $0.runtime?.abi == 1 } == true,
      "nested parts of a manifest")
// antigravity-security H4: a release page answers module calls only for the modules its code names (web.native); dev / older: any
check(manifest(["web": ["preload": "idle", "modules": ["k": "use web"], "native": ["SecureStore"]]])
        .map { $0.web?.allows(module: "SecureStore") == true && $0.web?.allows(module: "SharedData") == false } == true, "web.native: listed modules only")
check(manifest(["web": ["preload": "idle", "modules": ["k": "use web"], "native": []]]).map { $0.web?.allows(module: "SecureStore") == false } == true, "web.native []: none")
check(manifest(["web": ["preload": "idle", "modules": ["k": "use web"]]]).map { $0.web?.allows(module: "SecureStore") == true } == true, "no web.native: any")
check(manifest(["updates": ["minimumBuild": ["ios": "1.2.3"]]]).map { $0.updates?.minimumBuild?["ios"]?.text == "1.2.3" } == true, "minimumBuild as a string")
check(manifest(["updates": ["minimumBuild": ["ios": 50]]]).map { $0.updates?.minimumBuild?["ios"]?.text == "50" } == true, "minimumBuild as a number")
check(manifest(["updates": ["graceWeeks": "8", "minimumBuild": ["ios": [1]], "ios": 5]]).map { $0.updates?.graceWeeks == nil && $0.updates?.minimumBuild == nil } == true,
      "an updates member of another type is dropped, never a manifest that fails to decode")
check(manifest(["builtAt": 1764590400000, "updates": ["requiredBefore": 1764590400001, "prompt": false]])
        .map { $0.built == 1764590400000 && $0.updates?.requiredBefore == 1764590400001 && $0.updates?.prompt == false } == true, "builtAt, requiredBefore, prompt")
check(manifest([:]).map { $0.built == 0 && $0.updates == nil } == true, "no builtAt: 0")
check(manifest(["builtAt": "yesterday", "updates": ["requiredBefore": "2026-12-01", "prompt": "no"]])
        .map { $0.built == 0 && $0.updates?.requiredBefore == nil && $0.updates?.prompt == nil } == true,
      "builtAt, requiredBefore, prompt of another type are dropped, never a manifest that fails to decode")

// MARK: - Store

let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("nn-ota-\(UUID().uuidString)")
let app = tmp.appendingPathComponent("App.app/nn"), dir = tmp.appendingPathComponent("ota")
try! FileManager.default.createDirectory(at: app.appendingPathComponent("islands"), withIntermediateDirectories: true)
try! Data("embedded".utf8).write(to: app.appendingPathComponent("islands/a.js"))
let embeddedBlob = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.js"
let store = NNOTAStore(dir: dir, embeddedRoot: app, embeddedKey: "A", embeddedFiles: ["islands/a.js": embeddedBlob], trust: .init(keys: [], unsigned: true))
check(store.blob(embeddedBlob)?.path == app.appendingPathComponent("islands/a.js").path, "a blob the app bundle has is its file")
check(store.blob("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js") == nil, "a missing blob")
// state.json that cannot be written (a full disk): `update` says so (the crash guard then refuses to run a deployment)
check(store.update { $0.current = "A" } && store.update { _ in }, "a state written, an unchanged state")
try! FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: dir.path)
check(!store.update { $0.switchedAt = 1 } && store.state.switchedAt == 1, "a state that cannot be written: false, in memory only")
try! FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir.path)
store.state = NNDeploymentState()
try! FileManager.default.createDirectory(at: dir.appendingPathComponent("b"), withIntermediateDirectories: true)
try! FileManager.default.createDirectory(at: dir.appendingPathComponent("d"), withIntermediateDirectories: true)
for name in ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js", "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json", "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js"] {
    try! Data(name.utf8).write(to: dir.appendingPathComponent("b/\(name)"))
}
func writeManifest(_ key: String, _ files: [String: String]) {
    let json: [String: Any] = ["v": 2, "mode": "release", "deployment": key, "pinnable": false, "platform": "ios", "initialRoute": "/", "routes": [:],
                               "files": files, "styles": "styles.json", "actions": [:], "moduleMap": "styles.json"]
    try! JSONSerialization.data(withJSONObject: json).write(to: dir.appendingPathComponent("d/\(key).json"))
    try! Data("0:{}\n".utf8).write(to: dir.appendingPathComponent("d/\(key).initial.rsc"))
}
writeManifest("B", ["islands/a.js": embeddedBlob, "islands/b.js": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js", "styles.json": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"])
writeManifest("C", ["islands/a.js": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js", "styles.json": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"])
check(store.manifest("B").map(store.isComplete) == true, "B's files are on the device (one of them in the app bundle)")
check(store.manifest("../B") == nil, "an invalid key reads nothing")
store.state = NNDeploymentState(current: "B", previous: "A", binary: "1")
let freed = store.evict()
let left = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("b").path)) ?? [])
check(left == ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js", "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"], "eviction keeps current and previous: \(left)")
check(freed > 0 && !FileManager.default.fileExists(atPath: dir.appendingPathComponent("d/C.json").path)
      && !FileManager.default.fileExists(atPath: dir.appendingPathComponent("d/C.initial.rsc").path), "eviction drops another deployment's manifest and payload")
check(NNOTAStore(dir: dir, embeddedRoot: app, embeddedKey: "A", embeddedFiles: [:], trust: .init(keys: [], unsigned: true)).state == NNDeploymentState(current: "B", previous: "A", binary: "1"),
      "state.json survives a relaunch")
check(store.runs("A") && store.runs("B") && !store.runs("C"), "B runs (its files are there), C no longer (evicted), A always")
// Only the marker is unwritable. Falling back for this process must not replace B or evict its files.
do {
    let guardDir = tmp.appendingPathComponent("guard")
    try! FileManager.default.copyItem(at: dir, to: guardDir)
    func reopen() -> NNOTAStore {
        NNOTAStore(dir: guardDir, embeddedRoot: app, embeddedKey: "A", embeddedFiles: ["islands/a.js": embeddedBlob], trust: .init(keys: [], unsigned: true))
    }
    let trial = reopen()
    check(trial.update { _ = NNDeploymentPolicy.arm(&$0, embedded: "A", now: 1, attempt: "42") }, "state.json remains writable")
    trial.runEmbeddedForLaunch()
    check(trial.state.current == "A" && trial.state.attempt == nil, "only this launch runs the unguarded embedded deployment")
    check(reopen().state.current == "B", "a failed marker open must not persist A")
    check(!trial.update { $0.pending = "C" }, "later updates cannot persist the temporary fallback")
    var next = reopen().state
    let result = NNDeploymentPolicy.launch(&next, binary: "1", embedded: "A", failedAttempt: nil)
    check(result == "none" && next.current == "B" && next.previous == "A" && next.bad.isEmpty, "retry B with zero strikes")
    check(trial.evict() == 0 && reopen().runs("B"), "temporary fallback keeps B on disk")
}
// a key made pending before the eviction is kept (NNDeployments.ready runs on the store's queue before any eviction)
writeManifest("C", ["islands/a.js": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js", "styles.json": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.json"])
try! Data("d".utf8).write(to: dir.appendingPathComponent("b/dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.js"))
_ = store.queue.sync { store.update { $0.pending = "C" } }
_ = store.queue.sync { store.evict() }
check(store.runs("C") && store.runs("B"), "eviction keeps the pending deployment's files")
// the initial shell is one of the deployment's files: missing, the deployment is incomplete (prepared again, or a launch
// falls back); empty, Next has none for the route (its page loads)
let shellC = dir.appendingPathComponent("d/C.initial.rsc")
try! FileManager.default.removeItem(at: shellC)
check(!store.runs("C") && store.initialPayload("C") == nil, "C without its initial shell does not run")
try! Data().write(to: shellC)
check(store.runs("C") && store.initialPayload("C") == nil, "an empty shell file: the route has none, C runs")
check(store.initialPayload("B") == Data("0:{}\n".utf8), "B's stored shell")
// a deployment's built-in pages (`prerenders`): it runs without them, the missing ones are fetched, eviction keeps them
func writePages(_ key: String, _ pages: [String: String]) {
    var json = try! JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("d/\(key).json"))) as! [String: Any]
    json["deployment"] = "P"; json["prerenders"] = pages; json["initialRoute"] = "/?tab=1"
    try! JSONSerialization.data(withJSONObject: json).write(to: dir.appendingPathComponent("d/P.json"))
    try! Data("0:{}\n".utf8).write(to: dir.appendingPathComponent("d/P.initial.rsc"))
}
let pageA = "1111111111111111111111111111111111111111111111111111111111111111.txt", pageB = "2222222222222222222222222222222222222222222222222222222222222222.txt", pageHome = "3333333333333333333333333333333333333333333333333333333333333333.txt"
writePages("B", ["/": pageHome, "/a": pageA, "/b": pageB, "/b2": pageB])
try! Data("a".utf8).write(to: dir.appendingPathComponent("b/\(pageA)"))
check(store.runs("P") && store.missingPages("P") == [pageB], "a deployment runs without its pages; missing: those the device lacks, not the initial route's: \(store.missingPages("P"))")
check(store.missingPages("B").isEmpty, "a deployment that published no pages")
store.update { $0.pending = "P" }
_ = store.queue.sync { store.evict() }
check(store.blob(pageA) != nil, "eviction keeps a kept deployment's pages")
let unreachable = try? store.preparePages("P", origin: URL(string: "http://127.0.0.1:9")!, pinnable: false, session: .shared)
check(unreachable?.asked == [pageB] && unreachable?.stored == 0 && unreachable?.failure != nil, "a page that cannot be fetched: asked, not stored, its failure")
check(store.runs("P"), "and the deployment still runs")
// a blob lost for good (404) does not hold back the others: one launch's fetch run (NNDeployments.fetchPages) gets every
// page that is there, past the lost ones, in batches of 8; the next launch asks the lost ones again
final class PagesStub: URLProtocol {
    nonisolated(unsafe) static var gone: Set<String> = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let name = request.url!.lastPathComponent, lost = Self.gone.contains(name)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: lost ? 404 : 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: lost ? Data() : Data((PagesStub.bodies[name] ?? "").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
    nonisolated(unsafe) static var bodies: [String: String] = [:]
}
let stubConfig = URLSessionConfiguration.ephemeral
stubConfig.protocolClasses = [PagesStub.self]
let stubSession = URLSession(configuration: stubConfig)
// Reuse a bundled page only if the resulting bytes match the new deployment. A changed page with the same
// stylesheet still needs its download, and two routes with the same hash need one copy.
do {
    func page(_ sheet: String, _ query: String, _ id: String, _ text: String) -> String {
        ":HL[\"/_next/static/chunks/\(sheet).css\(query)\",\"style\"]\n0:{\"b\":\"\(id)\",\"text\":\"\(text)\"}\n"
    }
    let old = page("old", "?dpl=A", "A", "café"), target = page("new", "", "", "café")
    let changed = page("new", "", "", "changed"), plain = "0:{\"b\":\"\"}\n"
    let hash = { (s: String) in NNOTAStore.hashName(Data(s.utf8)) + ".txt" }
    let paths = ["/": pageHome, "/one": hash(target), "/alias": hash(target), "/two": hash(changed), "/plain": hash(plain)]
    var json = try! JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("d/B.json"))) as! [String: Any]
    json["deployment"] = "Reuse"; json["prerenders"] = paths; json["initialRoute"] = "/?tab=1"
    try! JSONSerialization.data(withJSONObject: json).write(to: dir.appendingPathComponent("d/Reuse.json"))
    try! Data(page("new", "?dpl=Reuse", "", "home").utf8).write(to: dir.appendingPathComponent("d/Reuse.initial.rsc"))
    try! Data(old.utf8).write(to: app.appendingPathComponent("old.rsc"))
    try! Data("0:{\"b\":\"A\"}\n".utf8).write(to: app.appendingPathComponent("plain.rsc"))
    let reuse = NNOTAStore(dir: dir, embeddedRoot: app, embeddedKey: "A", embeddedFiles: [:], trust: .init(keys: [], unsigned: true),
                           embeddedRoutes: ["/one": "old.rsc", "/two": "old.rsc", "/plain": "plain.rsc"])
    PagesStub.bodies = [hash(changed): changed]
    let batch = try! reuse.preparePages("Reuse", origin: URL(string: "http://h")!, pinnable: true, session: stubSession)
    check(batch.stored == 3 && batch.failure == nil && batch.bytes == changed.utf8.count, "only the changed page downloads")
    for value in [target, plain, changed] {
        check(reuse.data(hash(value)) == Data(value.utf8), "stored the exact published bytes of \(value)")
    }
    check(try! Data(contentsOf: app.appendingPathComponent("old.rsc")) == Data(old.utf8), "reusing a page leaves the original intact")
    check(reuse.missingPages("Reuse").isEmpty && reuse.blob(pageHome) == nil, "aliases share a blob, the initial page uses its own shell")
}
let many = Dictionary(uniqueKeysWithValues: (0..<18).map { i in ("/m\(i)", NNOTAStore.hashName(Data("m\(i)".utf8)) + ".txt") })
PagesStub.bodies = Dictionary(uniqueKeysWithValues: many.map { ($0.value, String($0.key.dropFirst())) })
func oneLaunch(_ key: String) {
    // as NNDeployments.fetchPages loops: the next batch past the names asked
    var asked = Set<String>()
    while let r = try? store.preparePages(key, origin: URL(string: "http://h")!, pinnable: false, session: stubSession, skip: asked), !r.asked.isEmpty { asked.formUnion(r.asked) }
}
for lost in [1, 8] {
    var json = try! JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("d/B.json"))) as! [String: Any]
    json["deployment"] = "Q"; json["prerenders"] = many; json["initialRoute"] = "/"
    try! JSONSerialization.data(withJSONObject: json).write(to: dir.appendingPathComponent("d/Q.json"))
    try! Data("0:{}\n".utf8).write(to: dir.appendingPathComponent("d/Q.initial.rsc"))
    for name in many.values { try? FileManager.default.removeItem(at: dir.appendingPathComponent("b/\(name)")) }
    let gone = Set(many.values.sorted().prefix(lost)) // the first names asked
    PagesStub.gone = gone
    oneLaunch("Q")
    check(Set(store.missingPages("Q")) == gone, "\(lost) of 18 pages lost for good: one launch gets the other \(18 - lost), \(store.missingPages("Q").count) missing")
    PagesStub.gone = []
    oneLaunch("Q")
    check(store.missingPages("Q").isEmpty, "the next launch asks the lost ones again: \(store.missingPages("Q").count) missing")
}
for bad in ["../x.txt", "1111.txt"] {
    let m: [String: Any] = ["v": 2, "mode": "release", "deployment": "K", "initialRoute": "/", "routes": [:], "files": ["styles.json": pageA],
                            "styles": "styles.json", "moduleMap": "styles.json", "prerenders": ["/a": bad]]
    check(NNOTAStore.manifest(try! JSONSerialization.data(withJSONObject: m), key: "K") == nil, "a page blob named \(bad): no manifest")
}
let binary = try! JSONDecoder().decode(NNManifest.self, from: Data("""
{"v": 2, "mode": "release", "initialRoute": "/", "styles": "s", "moduleMap": "m", "files": {"s": "x"},
 "routes": {"/a": "routes/a.rsc", "/big": "routes/big.rscz"}, "prerenders": {"/a": "\(pageA)", "/big": "\(pageB)", "/gone": "\(pageHome)"}}
""".utf8))
check(binary.embeddedFiles == ["s": "x", "routes/a.rsc": pageA], "the app bundle's blobs: its files and the pages stored as published: \(binary.embeddedFiles)")
try? FileManager.default.removeItem(at: tmp)

// MARK: - Initial shell (SPEC §15.3): stored only whole; a damaged one is deleted when read

// a static shell's shape: module rows, a text row, hints, row 0 after them, a hole (row 9 never sent), stream closes
let shellText = "1:\"$Sreact.fragment\"\n2:I[39756,[\"/_next/static/chunks/a.js\"],\"default\"]\n:HL[\"/a.css\",\"style\"]\n"
    + "3:T6,héllo4:{\"x\":\"$L9\"}\n0:{\"P\":null,\"b\":\"dpl_b\",\"c\":[\"\",\"\"],\"q\":\"\",\"i\":false,\"f\":[[[\"\",{\"children\":[\"__PAGE__\",{}]},\"$undefined\",\"$undefined\",true],"
    + "[\"$\",\"$1\",\"c\",{\"children\":[\"$\",\"main\",null,{\"children\":\"$4\"}]}],null,false]],\"S\":true}\n5:C\n6:false\n"
let shell = Data(shellText.utf8)
check(NNOTAStore.isShell(shell, deep: true) && NNOTAStore.isShell(shell, deep: false), "a whole static shell")
check((try? Flight.parse(shell, moduleMap: nil)) != nil, "the test shell is a route payload")
var cutsCaught = 0, boundaries = 0
for n in 1..<shell.count {
    let cut = shell.prefix(n)
    let boundary = cut.last == 0x0A || shellText.utf8.prefix(n).count == shellText.utf8.count // a row boundary (this shell's T row is not last)
    if boundary { boundaries += 1; continue }
    if !NNOTAStore.isShell(cut, deep: true) && !NNOTAStore.isShell(cut, deep: false) { cutsCaught += 1 }
}
check(cutsCaught == shell.count - 1 - boundaries, "every cut inside a row is caught: \(cutsCaught) of \(shell.count - 1 - boundaries)")
check(!NNOTAStore.isShell(Data(shellText.replacingOccurrences(of: "4:{\"x\"", with: "4:{\"x\"}{").utf8), deep: true), "a malformed JSON row")
check(!NNOTAStore.isShell(Data(shellText.replacingOccurrences(of: "2:I[39756,", with: "2:I[39756").utf8), deep: true), "a malformed I row")
check(!NNOTAStore.isShell(Data("1:\"x\"\n".utf8), deep: true) && !NNOTAStore.isShell(Data("1:\"x\"\n".utf8), deep: false), "no row 0")
check(!NNOTAStore.isShell(Data("0:[1]\n".utf8), deep: true), "row 0 not an object")
check(!NNOTAStore.isShell(Data("<html>captive portal</html>".utf8), deep: false), "not Flight")
check(!NNOTAStore.isShell(Data(), deep: false), "empty")
check(NNOTAStore.isShell(Data(("~" + shellText).utf8), deep: true), "a shell with a 16.4 marker byte")

// what the shell request's answer means (prepare): proven from the deployment, else the prepare fails
func answer(_ status: Int, _ data: Data, _ headers: [String: String]) -> String {
    do { return (try NNOTAStore.initialShell("dpl_b", data: data, status: status) { headers[$0] }).isEmpty ? "none" : "shell" } catch { return "fail" }
}
let rsc = "text/x-component"
check(answer(200, shell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b", "x-nextjs-postponed": "2"]) == "shell", "a static shell from the deployment")
check(answer(200, shell, ["Content-Type": rsc, "x-nextjs-postponed": "2"]) == "shell", "a build-id host: the payload's build id proves it")
check(answer(200, shell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_c", "x-nextjs-postponed": "2"]) == "fail", "another deployment answered")
check(answer(200, shell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b"]) == "none", "a whole dynamic render: the route has no static shell")
check(answer(200, shell.prefix(300), ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b", "x-nextjs-postponed": "2"]) == "fail", "a shell cut short (ended cleanly)")
check(answer(200, shell.prefix(300), ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b"]) == "fail", "a dynamic render cut short: not recorded as none")
check(answer(307, Data(), ["x-nextjs-deployment-id": "dpl_b", "Location": "/search"]) == "none", "the deployment redirects its initial route")
check(answer(404, Data(), ["x-nextjs-deployment-id": "dpl_b"]) == "none", "the deployment has no such page")
for status in [301, 302, 307, 401, 403, 404, 410] {
    check(answer(status, Data("blocked".utf8), ["Content-Type": "text/html"]) == "fail", "\(status) from a CDN, WAF or captive portal (no deployment id): fails, asked again")
}
check(answer(403, shell, ["Content-Type": rsc]) == "none", "a 4xx RSC payload whose build id is the key (a build-id host)")
// Next 16.5 without Cache Components (no `/_full` segment): the initial route's whole payload (`RSC: 1`), a shell when
// Next served it from the prerender (`x-nextjs-prerender`, captures/next-16.5 start/h_about.txt), none when it rendered it
func pageAnswer(_ status: Int, _ data: Data, _ headers: [String: String]) -> String {
    do { return (try NNOTAStore.initialShell("dpl_b", data: data, status: status, page: true) { headers[$0] }).isEmpty ? "none" : "shell" } catch { return "fail" }
}
check(pageAnswer(200, shell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b", "x-nextjs-prerender": "1, 1", "x-nextjs-cache": "HIT"]) == "shell", "16.5 page shell: the prerendered payload")
check(pageAnswer(200, shell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b"]) == "none", "16.5 page shell: a dynamic render is none")
check(answer(200, shell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b", "x-nextjs-prerender": "1"]) == "none", "a `/_full` answer needs the postponed mark")
check(pageAnswer(200, shell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_c", "x-nextjs-prerender": "1"]) == "fail", "16.5 page shell: another deployment")
// NEXT-16.4-ONLY: the rows without `next` and with 16.4.6
for (fields, page, what) in [([:], false, "no `next` (an older compiler: Next 16.4)"), (["next": "16.4.6"], false, "Next 16.4.6"), (["next": "16.5.0"], true, "Next 16.5 without Cache Components"),
                             (["next": "16.5.0", "cacheComponents": true], false, "Next 16.5 with Cache Components (`/_full` written)"), (["next": "17.0.0"], true, "Next 17")] as [([String: Any], Bool, String)] {
    check(manifest(fields).map(NNOTAStore.pageShell) == page, "the initial shell request of \(what): \(page ? "the page" : "`/_full`")")
}
check(NNOTAStore.pageShellQuery("dpl_b") == "?_rsc&dpl=dpl_b", "the page shell request's query (Next's bare `_rsc` for RSC: 1 alone)")
for status in [408, 429, 500, 502, 503] {
    check(answer(status, Data(), ["x-nextjs-deployment-id": "dpl_b"]) == "fail", "\(status) fails the prepare")
}
check(answer(200, Data("<html>".utf8), ["Content-Type": "text/html", "x-nextjs-deployment-id": "dpl_b"]) == "fail", "HTML instead of RSC")
// client-only-apps: a static export's host serves the initial route's `.txt` page as text/plain, the whole (static) page
func exportAnswer(_ status: Int, _ data: Data, _ headers: [String: String]) -> String {
    do { return (try NNOTAStore.initialShell("dpl_b", data: data, status: status, export: true) { headers[$0] }).isEmpty ? "none" : "shell" } catch { return "fail" }
}
check(exportAnswer(200, shell, ["Content-Type": "text/plain; charset=utf-8"]) == "shell", "an export's .txt page from the deployment (its build id): the shell")
check(answer(200, shell, ["Content-Type": "text/plain; charset=utf-8"]) == "fail", "text/plain from a server that is not an export's: not a payload")
check(exportAnswer(200, Data("<!DOCTYPE html><html>".utf8), ["Content-Type": "text/html"]) == "fail", "an export host's HTML (a SPA fallback): fails, asked again")
check(exportAnswer(200, shell.prefix(300), ["Content-Type": "text/plain"]) == "fail", "an export's page cut short")
check(exportAnswer(200, shell, ["Content-Type": "text/plain", "x-nextjs-deployment-id": "dpl_c"]) == "fail", "an export host naming another deployment")
// client-only-apps fix (skeptic): an export built with a deploymentId (NEXT_DEPLOYMENT_ID, next.config deploymentId,
// Vercel's skew protection): Next 16.4 writes no "b" in row 0 and a static host sends no x-nextjs-deployment-id, so MAIN
// saw no key (never updated) and refused the shell. The id is on the page's asset URLs (`?dpl=`). Real `out/index.txt`
// pages of examples/client-only (Next 16.4.6), one built with NEXT_DEPLOYMENT_ID=dplskeptic1: key != build id.
let otaFixtures = URL(fileURLWithPath: CommandLine.arguments[1]).deletingLastPathComponent()
let dplPage = try! Data(contentsOf: otaFixtures.appendingPathComponent("export-dpl-index.txt"))
let buildPage = try! Data(contentsOf: otaFixtures.appendingPathComponent("export-build-index.txt"))
let plainText = ["Content-Type": "text/plain; charset=utf-8"]
check(latest(200, dplPage, plainText) == "dplskeptic1 true false", "an export with a deploymentId: the check names it (?dpl=): \(latest(200, dplPage, plainText))")
check(latest(200, buildPage, plainText) == "tHqkk4wiauo_LsZv false false", "an export without one: its build id: \(latest(200, buildPage, plainText))")
func exportShell(_ key: String, _ data: Data, _ headers: [String: String]) -> String {
    do { return (try NNOTAStore.initialShell(key, data: data, status: 200, export: true) { headers[$0] }).isEmpty ? "none" : "shell" } catch { return "fail" }
}
check(exportShell("dplskeptic1", dplPage, plainText) == "shell", "an export with a deploymentId: its page is the shell of that deployment")
check(exportShell("dpl_other", dplPage, plainText) == "fail" && exportShell("tHqkk4wiauo_LsZv", dplPage, plainText) == "fail", "another deployment's key: refused")
check(exportShell("tHqkk4wiauo_LsZv", buildPage, plainText) == "shell" && exportShell("dplskeptic1", buildPage, plainText) == "fail", "an export on build ids: as before")
// a navigation's payload names its deployment the same way (NNRouteFetch.other): on MAIN every payload such a host served
// named none, so none was rendered
let dplPayload = try! Flight.parse(dplPage, moduleMap: nil), buildPayload = try! Flight.parse(buildPage, moduleMap: nil)
check(dplPayload.buildId == nil && dplPayload.deploymentId == "dplskeptic1", "the payload's deployment id: \(dplPayload.deploymentId ?? "nil")")
check(buildPayload.buildId == "tHqkk4wiauo_LsZv" && buildPayload.deploymentId == nil, "a payload without one: its build id only")
check(NNDeploymentPolicy.payloadDeployment(header: nil, buildId: dplPayload.buildId, deploymentId: dplPayload.deploymentId, pinnable: true) == "dplskeptic1",
      "a payload of an export with a deploymentId names it")
// only Next's asset URLs count, and only row 0's "b" (a later row's is the page's own data)
func rowsDeployment(_ rows: String) -> String? { Flight.assetDeployment(Data((rows + "\n").utf8)) }
check(rowsDeployment(#"1:I[1,["/api/feed?dpl=nope"],"default"]"#) == nil && rowsDeployment(#"2:"https://cdn.example/_next/static/chunks/a.js?v=1&dpl=dpl_9"\#n1:I[1,["$2"],"default"]"#) == "dpl_9"
      && rowsDeployment(#"1:I[1,["/docs/_next/static/chunks/a.js?dpl="],"default"]"#) == nil, "asset URLs only (an assetPrefix's too), an id only")
check(latest(200, Data("1:I[1,[\"/_next/static/chunks/a.js?dpl=no/key\"],\"default\"]\n0:{\"P\":null}\n".utf8), plainText) == "- false false", "an id that is no key: none")
// limits-known-bugs: only where Next's own client meets the id: the chunk URLs of I rows and a same-origin :HL hint. MAIN
// took the first /_next/static/…?dpl= of any short row, the page's data too (another site's image), and refused the page
let otherSiteImage = #"a0:["$","img",null,{"src":"https://other.example/_next/static/x.js?dpl=dpl_x"}]"# + "\n"
check(rowsDeployment(otherSiteImage) == nil && rowsDeployment(#"a0:["$","a",null,{"href":"/_next/static/y.js?dpl=dpl_y"}]"#) == nil
      && rowsDeployment(#"a0:"https://other.example/_next/static/x.js?dpl=dpl_x""#) == nil, "the page's data names no deployment")
check(rowsDeployment(#":HL["https://other.example/_next/static/x.css?dpl=dpl_x","style"]"#) == nil && rowsDeployment(#":HL["//other.example/_next/static/x.css?dpl=dpl_x","style"]"#) == nil
      && rowsDeployment(#":HL["/_next/static/chunks/a.css?dpl=dpl_h","style"]"#) == "dpl_h", "a preload hint: same origin only")
let buildWithImage = try! Flight.parse(buildPage + Data(otherSiteImage.utf8), moduleMap: nil)
check(buildWithImage.deploymentId == nil && NNDeploymentPolicy.payloadDeployment(header: nil, buildId: buildWithImage.buildId, deploymentId: buildWithImage.deploymentId, pinnable: false) == "tHqkk4wiauo_LsZv",
      "a host without deployment ids, another site's ?dpl= in the data: the page's build id names it: \(buildWithImage.deploymentId ?? "nil")")
let imageFirst = Data(otherSiteImage.utf8) + dplPage
check((try! Flight.parse(imageFirst, moduleMap: nil)).deploymentId == "dplskeptic1" && latest(200, imageFirst, plainText) == "dplskeptic1 true false",
      "another site's ?dpl= before the chunk rows: the chunks' id: \(latest(200, imageFirst, plainText))")
check(NNOTAStore.buildId(Data("0:{\"P\":null,\"c\":[\"\",\"\"]}\n1:{\"b\":\"page_data\"}\n".utf8)) == nil, "a later row's b is no build id")
// a webpack export (`next build --webpack`, deploymentId dplw1, assetPrefix https://cdn.example, a CSS file, one client
// component; Next 16.5): its I rows' chunk paths are relative to the asset prefix (`static/chunks/…?dpl=`, no `/_next/`)
// and its :HL CSS hint is on the CDN, so the first pass named nothing and refused the shell. The I rows name it; without
// the :HL row (a CSS-less export) too
let webpackPage = try! Data(contentsOf: otaFixtures.appendingPathComponent("export-dpl-webpack-index.txt"))
let webpackNoCSS = Data(String(decoding: webpackPage, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).filter { !$0.hasPrefix(":HL[") }.joined(separator: "\n").utf8)
check((try! Flight.parse(webpackPage, moduleMap: nil)).deploymentId == "dplw1" && latest(200, webpackPage, plainText) == "dplw1 true false"
      && exportShell("dplw1", webpackPage, plainText) == "shell" && exportShell("dpl_other", webpackPage, plainText) == "fail",
      "a webpack export with an assetPrefix: its I rows name it: \(latest(200, webpackPage, plainText))")
check(webpackNoCSS.count < webpackPage.count && latest(200, webpackNoCSS, plainText) == "dplw1 true false", "a CSS-less webpack export: \(latest(200, webpackNoCSS, plainText))")
check(rowsDeployment(#"1:I[1,["974","static/chunks/a.js?dpl=dpl_w"],"default"]"#) == "dpl_w" && rowsDeployment(#"1:I[1,["chunks/a.js?dpl=dpl_w"],"default"]"#) == nil
      && rowsDeployment(#"a0:["$","img",null,{"src":"static/chunks/a.js?dpl=dpl_w"}]"#) == nil && rowsDeployment(#":HL["static/x.css?dpl=dpl_w","style"]"#) == nil,
      "a relative chunk path: in an I row only")
// a deep page's shell checked on a 512 KB thread (the store's queue): no stack overflow (Flight's 16 MB stack)
let deepShell = Data(("1:" + String(repeating: "[", count: 5000) + String(repeating: "]", count: 5000) + "\n0:{\"P\":null,\"b\":\"dpl_b\",\"x\":\"$1\"}\n").utf8)
var deepAnswer = ""
let deepDone = DispatchSemaphore(value: 0)
let deepThread = Thread { deepAnswer = answer(200, deepShell, ["Content-Type": rsc, "x-nextjs-deployment-id": "dpl_b", "x-nextjs-postponed": "2"]); deepDone.signal() }
deepThread.stackSize = 512 << 10
deepThread.start()
deepDone.wait()
check(deepAnswer == "shell" || deepAnswer == "fail", "a 5,000-level shell checked from a 512 KB thread: \(deepAnswer)")

// the store: a damaged stored shell makes the deployment incomplete and is deleted; an empty one is "none"
let tmp2 = FileManager.default.temporaryDirectory.appendingPathComponent("nn-ota-\(UUID().uuidString)")
let dir2 = tmp2.appendingPathComponent("ota")
try! FileManager.default.createDirectory(at: dir2.appendingPathComponent("d"), withIntermediateDirectories: true)
let store2 = NNOTAStore(dir: dir2, embeddedRoot: app, embeddedKey: "A", embeddedFiles: ["islands/a.js": embeddedBlob], trust: .init(keys: [], unsigned: true))
let json2: [String: Any] = ["v": 2, "mode": "release", "deployment": "S", "pinnable": false, "platform": "ios", "initialRoute": "/", "routes": [:],
                            "files": ["islands/a.js": embeddedBlob], "styles": "islands/a.js", "actions": [:], "moduleMap": "islands/a.js"]
try! JSONSerialization.data(withJSONObject: json2).write(to: dir2.appendingPathComponent("d/S.json"))
let shellFile = dir2.appendingPathComponent("d/S.initial.rsc")
try! shell.write(to: shellFile)
check(store2.runs("S") && store2.initialPayload("S") == shell, "a whole stored shell: S runs")
try! shell.prefix(9174 % shell.count).write(to: shellFile)
check(!store2.runs("S") && !FileManager.default.fileExists(atPath: shellFile.path), "a stored shell cut short: S does not run, the shell is deleted (fetched again)")
try! Data().write(to: shellFile)
check(store2.runs("S"), "an empty shell: none, S runs")
try! shell.write(to: shellFile)
check(store2.discardShell("S") && !store2.runs("S") && !store2.discardShell("S"), "discarding a shell a launch could not parse")
// a blob damaged on disk (its bundle could not be built): deleted, fetched again by the next prepare
try! FileManager.default.createDirectory(at: dir2.appendingPathComponent("b"), withIntermediateDirectories: true)
let goodData = Data("console.log(1)".utf8), good = NNOTAStore.hashName(goodData) + ".js", bad = NNOTAStore.hashName(Data("x".utf8)) + ".js"
try! goodData.write(to: dir2.appendingPathComponent("b/" + good))
try! Data("damaged".utf8).write(to: dir2.appendingPathComponent("b/" + bad))
let damagedManifest = NNOTAStore.manifest(try! JSONSerialization.data(withJSONObject: json2.merging(["files": ["islands/a.js": embeddedBlob, "islands/g.js": good, "islands/h.js": bad]]) { $1 }), key: "S")!
check(store2.discardDamaged(damagedManifest) == 1 && store2.blob(good) != nil && store2.blob(bad) == nil && store2.blob(embeddedBlob) != nil,
      "discardDamaged deletes only the downloaded blob whose content does not match its name")
// a blob read for its content is checked against its name once per process; a damaged one is deleted (refetched)
check(store2.data(good) == goodData && store2.verifiedBlob(good) != nil, "a downloaded blob whose content matches its name")
try! Data("damaged".utf8).write(to: dir2.appendingPathComponent("b/" + bad))
check(store2.verifiedBlob(bad) == nil && store2.blob(bad) == nil, "a damaged blob read through its URL (a chunk, a font): nil, deleted")
try! Data("damaged".utf8).write(to: dir2.appendingPathComponent("b/" + bad))
check(store2.data(bad) == nil && store2.blob(bad) == nil, "a damaged blob read for its content (a module map): nil, deleted")
try! FileManager.default.createDirectory(at: app.appendingPathComponent("islands"), withIntermediateDirectories: true)
try! Data("embedded".utf8).write(to: app.appendingPathComponent("islands/a.js"))
check(store2.data(embeddedBlob) == Data("embedded".utf8), "the app bundle's copy as it is (signed with the app)")
check(store2.data(String(repeating: "e", count: 64) + ".js") == nil, "a missing blob")
// after a launch's first frame: every stored blob, also one no manifest names (a deployment the launch fell back from)
let orphan = NNOTAStore.hashName(Data("y".utf8)) + ".js"
try! Data("damaged".utf8).write(to: dir2.appendingPathComponent("b/" + bad))
try! Data("damaged too".utf8).write(to: dir2.appendingPathComponent("b/" + orphan))
check(store2.discardDamaged() == 2 && store2.blob(bad) == nil && store2.blob(orphan) == nil && store2.blob(good) != nil,
      "discardDamaged() checks every stored blob")
try? FileManager.default.removeItem(at: tmp2)
try? FileManager.default.removeItem(at: tmp)

// MARK: - Q20: embedded prerenders an adopted deployment renders as built (compiler/ota.ts clientHashes)

func clientManifest(_ client: [String: String]?, pages: [String] = ["/", "/product/[id]", "/search"]) -> NNManifest {
    var json: [String: Any] = ["v": 2, "mode": "release", "deployment": "x", "initialRoute": "/", "routes": [:], "styles": "s", "moduleMap": "m",
                               "routing": ["pages": pages.map { ["page": $0, "segments": []] }]]
    if let client { json["client"] = client }
    return try! JSONDecoder().decode(NNManifest.self, from: JSONSerialization.data(withJSONObject: json))
}
let hashesA = ["*": "all-a", "/": "home-1", "/product/[id]": "product-1", "/search": "search-1", "/old": "old-1"]
let eA = clientManifest(hashesA, pages: ["/", "/product/[id]", "/search", "/old"])
let pSame = NNDeploymentPolicy.prerenders(embedded: eA, deployment: clientManifest(hashesA.filter { $0.key != "/old" }.merging(["*": "all-a"]) { $1 }))
check(pSame.all && pSame.pages == ["/", "/product/[id]", "/search"], "a server-only change: every prerender renders as built, a removed page not (\(pSame))")
let pG = NNDeploymentPolicy.prerenders(embedded: eA, deployment: clientManifest(["*": "all-g", "/": "home-1", "/product/[id]": "product-g", "/search": "search-1"]))
check(!pG.all && pG.pages == ["/", "/search"], "a client component of one page (G): only that page is not shown (\(pG))")
let pK = NNDeploymentPolicy.prerenders(embedded: eA, deployment: clientManifest(["*": "all-k", "/": "home-k", "/product/[id]": "product-k", "/search": "search-k"]))
check(!pK.all && pK.pages.isEmpty, "a shared chunk of the root layout's client component, or the style table (K, T): no prerender (\(pK))")
check(NNDeploymentPolicy.prerenders(embedded: eA, deployment: clientManifest(nil)).pages.isEmpty
      && NNDeploymentPolicy.prerenders(embedded: clientManifest(nil), deployment: clientManifest(nil)).pages.isEmpty,
      "manifests without client hashes (another compiler): no prerender")
check(NNDeploymentPolicy.sameClient("/search", eA, clientManifest(["/search": "search-1"])) && !NNDeploymentPolicy.sameClient("/product/[id]", eA, clientManifest(["/product/[id]": "product-g"]))
      && NNDeploymentPolicy.sameClient(nil, eA, clientManifest(["*": "all-a"])) && !NNDeploymentPolicy.sameClient("/nope", eA, eA),
      "a screen shown during a switch in place: kept only when its page's client files are the same")

// modal routes: a modal's screen is the page under it and the intercepting route over it, each with its own hash (the
// post-merge review's m4: OverlayModal got a prop only intercepting routes use, every route table page kept its hash)
let gallery = ["/gallery", "/gallery/photos/[id]"]
let m1 = clientManifest(["*": "all-1", "/gallery": "g-1", "/gallery/photos/[id]": "p-1", "/gallery/(.)photos/[id]": "modal-1"], pages: gallery)
let m4 = clientManifest(["*": "all-4", "/gallery": "g-1", "/gallery/photos/[id]": "p-1", "/gallery/(.)photos/[id]": "modal-4"], pages: gallery)
let m2 = clientManifest(["*": "all-1", "/gallery": "g-1", "/gallery/photos/[id]": "p-1", "/gallery/(.)photos/[id]": "modal-1"], pages: gallery)
let galleryTable = NNRouteTable(m1.routing!)
check(!NNDeploymentPolicy.sameScreen(path: "/gallery", modals: ["/gallery/(.)photos/[id]"], m1, m4, table: galleryTable)
      && NNDeploymentPolicy.sameScreen(path: "/gallery", modals: [], m1, m4, table: galleryTable)
      && NNDeploymentPolicy.sameScreen(path: "/gallery/photos/6", modals: [], m1, m4, table: galleryTable),
      "m4: the photo modal over the gallery changed, the gallery and the full photo page did not")
check(NNDeploymentPolicy.sameScreen(path: "/gallery", modals: ["/gallery/(.)photos/[id]"], m1, m2, table: galleryTable),
      "a server-only redeploy: the modal's screen stays")
check(!NNDeploymentPolicy.sameScreen(path: "/gallery", modals: ["/gallery/(.)photos/[id]"], m1,
                                     clientManifest(["*": "all-1", "/gallery": "g-1"], pages: gallery), table: galleryTable),
      "a manifest without the modal's hash (an older compiler): changed")
check(!NNDeploymentPolicy.sameScreen(path: "/gallery", modals: ["/gallery/(.)photos/[id]"], m1,
                                     clientManifest(["*": "all-5", "/gallery": "g-5", "/gallery/(.)photos/[id]": "modal-1"], pages: gallery), table: galleryTable),
      "the page under the modal changed (its style table, a layout): changed")

// a parked modal route's entry after a switch: still intercepted by the same route into the same slot, else shown again
// as its URL's full page (the ota-modal skeptic's SK10a/b: m7 removed both of the gallery's intercepting routes)
func interceptsTable(_ rules: [[String: Any]]) -> NNRouteTable {
    NNRouteTable(try! JSONDecoder().decode(NNRouting.self, from: JSONSerialization.data(withJSONObject: ["pages": [] as [Any], "intercepts": rules])))
}
let photoRule: [String: Any] = ["regex": "^/gallery/photos/(?<nxtPid>[^/]+?)(?:/)?$", "nextUrl": "/gallery(?:/.*)?", "destination": "/gallery/(.)photos/:nxtPid",
                                "page": "/gallery/(.)photos/[id]", "slot": "modal", "depth": 2, "host": "/gallery"]
let artistRule: [String: Any] = ["regex": "^/gallery/artists/(?<nxtPname>[^/]+?)(?:/)?$", "nextUrl": "/gallery/people(?:/.*)?",
                                 "destination": "/gallery/people/(..)artists/:nxtPname", "page": "/gallery/people/(..)artists/[name]", "slot": "modal",
                                 "depth": 3, "host": "/gallery/people"]
let rulesM1 = interceptsTable([photoRule, artistRule])
let ada = rulesM1.intercept("/gallery/artists/ada", nextUrl: "/gallery/people")!, photo1 = rulesM1.intercept("/gallery/photos/1", nextUrl: "/gallery")!
check(NNDeploymentPolicy.keepsInterception(ada, route: "/gallery/artists/ada", nextUrl: "/gallery/people", table: rulesM1)
      && NNDeploymentPolicy.keepsInterception(photo1, route: "/gallery/photos/1", nextUrl: "/gallery", table: interceptsTable([artistRule, photoRule])),
      "a deployment with the same intercepting routes keeps a parked modal entry")
check(!NNDeploymentPolicy.keepsInterception(ada, route: "/gallery/artists/ada", nextUrl: "/gallery/people", table: interceptsTable([photoRule]))
      && !NNDeploymentPolicy.keepsInterception(photo1, route: "/gallery/photos/1", nextUrl: "/gallery", table: interceptsTable([]))
      && !NNDeploymentPolicy.keepsInterception(photo1, route: "/gallery/photos/1", nextUrl: "/gallery", table: nil),
      "its intercepting route removed (m7): its URL's full page")
var sheetRule = photoRule; sheetRule["slot"] = "sheet"
var hostRule = photoRule; hostRule["depth"] = 3; hostRule["nextUrl"] = "/gallery/people(?:/.*)?"
var pageRule = photoRule; pageRule["page"] = "/gallery/(.)pictures/[id]"; pageRule["destination"] = "/gallery/(.)pictures/:nxtPid"
check(!NNDeploymentPolicy.keepsInterception(photo1, route: "/gallery/photos/1", nextUrl: "/gallery", table: interceptsTable([sheetRule]))
      && !NNDeploymentPolicy.keepsInterception(photo1, route: "/gallery/photos/1", nextUrl: "/gallery", table: interceptsTable([hostRule]))
      && !NNDeploymentPolicy.keepsInterception(photo1, route: "/gallery/photos/1", nextUrl: "/gallery", table: interceptsTable([pageRule])),
      "moved to another slot, another host (no longer from this page) or another intercepting route: its URL's full page")

// the latest check (NNDeployment.askLatest): the app's cookies but not the pin; a redirect for this user is reported
func cookie(_ name: String, _ value: String) -> HTTPCookie {
    HTTPCookie(properties: [.name: name, .value: value, .domain: "app.example", .path: "/"])!
}
check(NNOTAStore.latestCookieHeader([cookie("session", "s1"), cookie("__vdpl", "dpl_a"), cookie("theme", "dark")]) == "session=s1; theme=dark",
      "the latest check sends the app's cookies, not the deployment pin")
check(NNOTAStore.latestCookieHeader([cookie("__vdpl", "dpl_a")]) == nil && NNOTAStore.latestCookieHeader([]) == nil, "no Cookie header when only the pin is left")
func latest(_ status: Int, _ body: Data?, _ headers: [String: String]) -> String {
    let a = NNOTAStore.latestAnswer(status: status, body: body) { headers[$0] }
    return "\(a.key ?? "-") \(a.pinnable) \(a.redirected)"
}
check(latest(307, Data(), ["Location": "/home"]) == "- false true", "a signed-in user's redirect (proxy.ts, next-learn NL-20): no key, redirected")
check(latest(307, Data(), ["Location": "/home", "x-nextjs-deployment-id": "dpl_b"]) == "dpl_b true true", "a redirect that names the deployment: its key for OTA, still redirected")
check(latest(200, shell, ["x-nextjs-deployment-id": "dpl_b"]) == "dpl_b true false", "the route's page from the deployment")
check(latest(200, shell, [:]).hasSuffix(" false false") && !latest(200, shell, [:]).hasPrefix("-"), "a build-id host: the payload's build id")
check(latest(404, Data(), [:]) == "- false false" && latest(302, Data(), [:]) == "- false false", "no key; a 3xx without Location is no redirect")

// the latest check asks the route below next.config basePath (next-conformance-11: app-basepath's launches asked
// `/client?_rsc=…` outside `/base`, a 404)
check(NNOTAStore.latestCheckPath("/client?x=1#h") == "/client" && NNOTAStore.latestCheckPath("/") == "/", "no basePath: the route's path")
NNBasePath.app = ("/base", false)
check(NNOTAStore.latestCheckPath("/client?x=1") == "/base/client" && NNOTAStore.latestCheckPath("/") == "/base", "below basePath: \(NNOTAStore.latestCheckPath("/client"))")
// hosting-matrix: a deployment's manifest and blobs are asked below basePath, where Next serves /_next/static (asked at
// the root: a 404 for every manifest, no deployment ever adopted)
check(NNOTAStore.assetPath("/_next/static/nn/k/ios.json") == "/base/_next/static/nn/k/ios.json", "OTA files below basePath: \(NNOTAStore.assetPath("/_next/static/nn/k/ios.json"))")
NNBasePath.app = ("", false)
// hosting-matrix: a cache keyed by URL (a CDN keeping Next's `s-maxage` tree for a year) answered the latest check with
// an older deployment's tree after a deploy, switching the app back at every launch: each check's URL is new, and the
// initial shell's names its deployment
let checkA = NNOTAStore.latestCheckURLPath("/client?x=1", rsc: "_i_aeImnuN6u1u1r", now: 1_795_000_000.123)
let checkB = NNOTAStore.latestCheckURLPath("/client", rsc: "_i_aeImnuN6u1u1r", now: 1_795_000_001.5)
check(checkA == "/client?_rsc=_i_aeImnuN6u1u1r&_nnc=1795000000123" && checkB != checkA, "the latest check's URL is new each time: \(checkA)")
check(NNOTAStore.assetPath("/_next/static/nn/b/x.js") == "/_next/static/nn/b/x.js", "OTA files without basePath: at the root")
check(NNOTAStore.shellQuery("dpl_b") == "?_rsc=\(NNOTAStore.fullSegmentRSC)&dpl=dpl_b", "the shell request names its deployment: \(NNOTAStore.shellQuery("dpl_b"))")
// client-only-apps: on a static export's host the latest check and the initial shell ask the route's `.txt` file (asked
// `?_rsc`, the host answered the HTML: no new export was ever adopted)
let flat = NNManifest.StaticExport(trailingSlash: false), slash = NNManifest.StaticExport(trailingSlash: true)
check(NNOTAStore.latestExportCheckURLPath("/", export: flat, now: 1_795_000_000.123) == "/index.txt?_nnc=1795000000123", "an export's latest check: \(NNOTAStore.latestExportCheckURLPath("/", export: flat))")
check(NNOTAStore.latestExportCheckURLPath("/about?x=1#h", export: flat, now: 1) == "/about.txt?_nnc=1000"
      && NNOTAStore.latestExportCheckURLPath("/about", export: slash, now: 1) == "/about/index.txt?_nnc=1000", "an export's latest check drops the query; trailingSlash")
check(NNOTAStore.exportShellPath("/", export: flat, key: "k") == "/index.txt?dpl=k" && NNOTAStore.exportShellPath("/recipes/1", export: slash, key: "k") == "/recipes/1/index.txt?dpl=k", "an export's shell request")
NNBasePath.app = ("/base", false)
check(NNOTAStore.latestExportCheckURLPath("/", export: flat, now: 1) == "/base/index.txt?_nnc=1000", "an export below basePath")
NNBasePath.app = ("", false)
// hosting-matrix-skeptic §1: a CDN not purged after a deploy answered the launch route's refresh (an app without Cache
// Components: a static route's payload is s-maxage a year) with the old deployment's payload, which switched the app
// back at every launch: an answer from another deployment that a shared cache may have kept is asked once more past it
let staleURL = "https://plain.localtest.me:5710/about?_rsc"
let past = NNOTAStore.staleCopyRetry(staleURL, cacheControl: "s-maxage=31536000, stale-while-revalidate=31535999", now: 1_795_000_002.25)
check(past == "https://plain.localtest.me:5710/about?_rsc&_nnc=1795000002250", "a static route's payload from another deployment is asked past the cache: \(past ?? "nil")")
check(NNOTAStore.staleCopyRetry("/a.txt#h", cacheControl: nil, now: 1) == "/a.txt?_nnc=1000#h", "no Cache-Control (a static host's file): asked past the cache")
check(NNOTAStore.staleCopyRetry(staleURL, cacheControl: "private, no-cache, no-store, max-age=0, must-revalidate") == nil,
      "a dynamic route's answer (no shared cache keeps it) is the answer: not asked again")
check(NNOTAStore.staleCopyRetry(past ?? "", cacheControl: "s-maxage=31536000") == nil, "asked past the cache once only")

// MARK: - The error page's server hints (Model/NNServerHints.swift; Kotlin twin tests/kotlin/ServerHintsTests.kt, the same texts)

// device-run-friction: a phone app from a newer build met a `next start` still serving the previous build; MAIN named
// only "published without withNextNative, or for another native runtime"
let skew = NNServerHints.unadoptable("JRIyxx", origin: "http://192.168.1.20:6308", app: "Q7bnew")
check(skew == "The server at http://192.168.1.20:6308 runs deployment JRIyxx and this app Q7bnew: it could not adopt the server's. Most often the server runs an older or newer build of this app (next start keeps serving the build it started with): restart next start after next build, or rebuild the app against the server's build. Else JRIyxx was published without withNextNative, or for another native runtime.", "skew first, both ids: \(skew)")
check(NNServerHints.unadoptable("development", origin: "http://h:1", app: "a").contains("runs next dev"), "next dev")
check(NNServerHints.unadoptable(nil, origin: "http://h:1", app: "a") == "The server at http://h:1 names no deployment (built without withNextNative?).", "no deployment named")
check(NNServerHints.unadoptable("k", origin: "http://h:1", app: "a", refused: "k is older than the deployment this app runs") == "The server at http://h:1 runs deployment k, which this app refused: k is older than the deployment this app runs.", "an integrity refusal names why")
check(NNServerHints.unadoptable("k", origin: "http://h:1", app: nil) == "The server at http://h:1 runs deployment k, which this app could not adopt (published without withNextNative, or for another native runtime).", "app key unknown")
// the user's phone: Local Network denied answers "The Internet connection appears to be offline." with Wi-Fi on
let lan = URL(string: "http://192.168.1.20:6308")!
func urlError(_ code: Int) -> NSError { NSError(domain: NSURLErrorDomain, code: code, userInfo: [NSLocalizedDescriptionKey: "The Internet connection appears to be offline."]) }
let offline = NNServerHints.network(urlError(NSURLErrorNotConnectedToInternet), server: lan) ?? ""
check(offline.hasPrefix("This app may not use the local network, so it cannot reach http://192.168.1.20:6308 (iOS reports that as \"The Internet connection appears to be offline.\")")
      && offline.contains("Settings › Privacy & Security › Local Network, then reopen the app"), "offline on a LAN host names Local Network: \(offline)")
check(NNServerHints.network(urlError(NSURLErrorNotConnectedToInternet), server: URL(string: "https://app.example.com")!) == nil, "a public host: iOS's own text")
check(NNServerHints.network(urlError(NSURLErrorNotConnectedToInternet), server: URL(string: "http://mac-mini.local:3000")!)?.contains("Local Network") == true, ".local")
check(NNServerHints.network(urlError(NSURLErrorCannotConnectToHost), server: lan) == "Nothing answers at http://192.168.1.20:6308: is the server running there (next start -H 0.0.0.0 -p 6308 after next build)? Then try again.", "refused")
// any other connection failure: one sentence on both twins (Android NNServerHints.connectivity, ServerHintsTests.kt)
check([NSURLErrorNotConnectedToInternet, NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost, NSURLErrorTimedOut, NSURLErrorNetworkConnectionLost]
        .allSatisfy { NNServerHints.connectivity(urlError($0)) == NNServerHints.offline }, "connectivity: connection failures")
check(NNServerHints.connectivity(urlError(NSURLErrorBadServerResponse)) == nil && NNServerHints.connectivity(NSError(domain: "x", code: 1)) == nil, "connectivity: other errors")
check(NNServerHints.offline == "Could not connect to the server. The page loads again once the device is back online.", "offline: the Android text")
check(NNServerHints.network(urlError(NSURLErrorCannotConnectToHost), server: URL(string: "http://127.0.0.1:5760")!)?.hasPrefix("Nothing answers at http://127.0.0.1:5760") == true, "refused on loopback (the simulator)")
check(NNServerHints.network(urlError(NSURLErrorTimedOut), server: URL(string: "http://10.0.0.7:3000/x")!)?.hasPrefix("This device cannot reach http://10.0.0.7:3000: is it on the same Wi-Fi") == true, "timed out on a LAN host")
check(NNServerHints.network(urlError(NSURLErrorTimedOut), server: URL(string: "http://127.0.0.1:3000")!) == nil, "loopback timeout: iOS's text")
check(NNServerHints.network(NSError(domain: NSCocoaErrorDomain, code: 1), server: lan) == nil, "not a URL error")
for (h, local) in [("10.1.2.3", true), ("172.16.0.1", true), ("172.32.0.1", false), ("192.168.0.9", true), ("169.254.1.1", true), ("100.64.0.1", true),
                   ("8.8.8.8", false), ("127.0.0.1", false), ("localhost", false), ("mac", true), ("app.example.com", false), ("fd12::1", true), ("::1", false), ("2001:db8::1", false)] {
    check(NNServerHints.isLocalNetwork(h) == local, "isLocalNetwork(\(h)) == \(local)")
}

// MARK: - Integrity (NNOTASigning, compiler/ota-signing.ts): signing.json, which the Kotlin twin runs too

let signingVectors = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])
    .deletingLastPathComponent().appendingPathComponent("signing.json"))) as! [String: Any]
let testKeys = signingVectors["keys"] as! [String: String]
func trust(_ names: [String], unsigned: Bool = false) -> NNOTASigning.Trust { .init(keys: names.map { testKeys[$0]! }, unsigned: unsigned) }
for c in signingVectors["manifests"] as! [[String: Any]] {
    let key = c["key"] as! String
    let (m, outcome) = NNOTASigning.check(Data((c["file"] as! String).utf8), key: key, platform: c["platform"] as! String,
                                          trust: trust(c["trust"] as! [String], unsigned: c["unsigned"] as! Bool), floor: double(c["floor"]))
    check(outcome == c["outcome"] as! String, "signing \(c["name"]!): \(outcome)")
    check((m != nil) == (outcome == "ok") && (m == nil || m?.deployment == key), "signing \(c["name"]!): the manifest only when ok")
}
for c in signingVectors["blobs"] as! [[String: Any]] {
    check(NNOTAStore.matches(c["name"] as! String, Data((c["data"] as! String).utf8)) == c["matches"] as! Bool, "blob \(c["name"]!) matches: \(c["matches"]!)")
}
func hex(_ s: String) -> Data { Data(stride(from: 0, to: s.count, by: 2).map { UInt8(s.dropFirst($0).prefix(2), radix: 16)! }) }
for (i, c) in (signingVectors["ed25519"] as! [[String: Any]]).enumerated() {
    let ok = (try? Curve25519.Signing.PublicKey(rawRepresentation: hex(c["pub"] as! String)))?.isValidSignature(hex(c["sig"] as! String), for: hex(c["msg"] as! String)) ?? false
    check(ok == c["valid"] as! Bool, "ed25519 \(i): \(ok)")
}

// the store's prepare against a host: it adopts only what the binary's key signed, never older than what it took (unless
// signed again for a rollback), and every blob's whole sha256
let host = signingVectors["prepare"] as! [String: Any]
final class SignedHost: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) static var identities: [String] = []
    nonisolated(unsafe) static var manifests: [String: String] = [:], blobs: [String: String] = [:], key = "", asked: [String] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!, path = url.path
        Self.lock.withLock {
            Self.asked.append(url.absoluteString)
            Self.identities.append(request.value(forHTTPHeaderField: "X-Next-Native") ?? "missing")
        }
        var status = 404, body = Data()
        if path.hasPrefix("/_next/static/nn/b/"), let b = SignedHost.blobs[url.lastPathComponent] { status = 200; body = Data(b.utf8) }
        else if path.hasSuffix("/ios.json"), let m = SignedHost.manifests[SignedHost.key] { status = 200; body = Data(m.utf8) }
        // the initial route: a 404 from the deployment (no static shell)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["x-nextjs-deployment-id": SignedHost.key])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
NNRuntime.device = ["kind": "foldable", "model": "iphone-duo", "posture": "closed"]
let signedConfig = NNOTAStore.sessionConfiguration(userAgent: "test-agent")
signedConfig.protocolClasses = [SignedHost.self]
let signedSession = URLSession(configuration: signedConfig)
let signedRoot = FileManager.default.temporaryDirectory.appendingPathComponent("nn-ota-signed-\(UUID().uuidString)")
func signedStore(unsigned: Bool = false, next: [String]? = nil) -> NNOTAStore {
    let s = NNOTAStore(dir: signedRoot.appendingPathComponent(UUID().uuidString), embeddedRoot: app, embeddedKey: "A0", embeddedFiles: [:],
                       trust: trust(host["trust"] as! [String], unsigned: unsigned), nextSupported: next)
    s.state = NNDeploymentState(current: "A0", binary: "1")
    return s
}
/// Serves manifest `name` as deployment `key`, prepares it: "prepared" or the refusal ("refused: …") / failure.
func prepareSigned(_ s: NNOTAStore, _ key: String, serving name: String? = nil) -> String {
    SignedHost.key = key
    SignedHost.manifests = [key: (host["manifests"] as! [String: String])[name ?? key]!]
    SignedHost.blobs = host["blobs"] as! [String: String]
    do {
        _ = try s.prepare(key, origin: URL(string: "https://app.example")!, pinnable: false, session: signedSession)
        let seq = s.manifest(key)?.seq ?? 0
        s.update { $0.pending = key; if seq > $0.seq ?? 0 { $0.seq = seq } } // (NNDeployments.ready)
        return "prepared"
    } catch let f as NNOTAStore.Failure { return (f.refused ? "refused: " : "failed: ") + f.message } catch { return "failed: \(error)" }
}
var device = signedStore()
let evil = prepareSigned(device, "EVIL")
check(evil.hasPrefix("refused: EVIL is not signed with a key this app trusts") && !device.runs("EVIL"), "a deployment signed with another key: \(evil)")
check(SignedHost.identities == [NNRuntime.appHeader], "closed Duo on first manifest: \(SignedHost.identities)")
SignedHost.identities = []
NNRuntime.device["posture"] = "open"
check(prepareSigned(device, "NEW") == "prepared" && device.runs("NEW") && device.state.seq == 2000, "a signed deployment: prepared, the floor at its seq")
check(SignedHost.identities.count > 1 && SignedHost.identities.allSatisfy { $0 == NNRuntime.appHeader },
      "same OTA session after unfolding, manifest through shell: \(SignedHost.identities)")
let replay = prepareSigned(device, "OLD")
check(replay.hasPrefix("refused: OLD is older than the deployment this app runs") && !device.runs("OLD"), "a replayed older deployment: \(replay)")
// a blob changed on the way
device = signedStore()
SignedHost.blobs = host["blobs"] as! [String: String]
let newIslands = NNOTAStore.hashName(Data("/* NEW */".utf8)) + ".js"
SignedHost.key = "NEW"; SignedHost.manifests = ["NEW": (host["manifests"] as! [String: String])["NEW"]!]
SignedHost.blobs[newIslands] = "/* NEW, changed on the way */"
let changed = (try? device.prepare("NEW", origin: URL(string: "https://app.example")!, pinnable: false, session: signedSession)) == nil
check(changed && !device.runs("NEW") && device.blob(newIslands) == nil, "a blob whose content is not its sha256: not stored, not adopted")
// a deployment the device prepared earlier (OLD), then NEW: OLD is no longer admitted; the host's rollback of OLD (signed
// again, later) is fetched again past caches and adopted
device = signedStore()
check(prepareSigned(device, "OLD") == "prepared" && prepareSigned(device, "NEW") == "prepared", "OLD, then NEW")
check(device.runs("OLD") && !device.admits("OLD") && device.admits("NEW"), "OLD's files are here, but it is older than the floor")
check(prepareSigned(device, "OLD").hasPrefix("refused: OLD is older"), "the host rolled back without signing again: refused")
SignedHost.asked = []
let rolledBack = prepareSigned(device, "OLD", serving: "OLD-rollback")
check(rolledBack == "prepared" && device.manifest("OLD")?.rollback == true && device.state.seq == 3000, "a signed rollback: adopted (\(rolledBack))")
check(SignedHost.asked.first.map { $0.contains("/OLD/ios.json?_nns=") } == true, "a stored manifest fetched again past caches: \(SignedHost.asked)")
check(prepareSigned(device, "NEW").hasPrefix("refused: NEW is older"), "after the rollback, NEW (signed before it) needs signing again too")
// the embedded deployment as the server's answer (a check answered with A0, NNDeployments.ready: prepared unless it runs
// and is admitted): a rollback like any other once the device took a newer one. Its manifest is asked of the host (past
// caches), refused when signed before NEW, adopted when signed again; its files are the app's own (nothing else fetched)
device = signedStore()
check(device.runs("A0") && device.admits("A0"), "the embedded deployment, nothing newer taken: admitted, no prepare")
check(prepareSigned(device, "NEW") == "prepared" && device.state.seq == 2000, "then NEW")
check(!device.admits("A0"), "after NEW: the embedded deployment (no seq: a build of local code) is not admitted")
let backToEmbedded = prepareSigned(device, "A0")
check(backToEmbedded.hasPrefix("refused: A0 is older than the deployment this app runs"), "production back on the embedded deployment: refused (\(backToEmbedded))")
SignedHost.asked = []
let embeddedRolledBack = prepareSigned(device, "A0", serving: "A0-rollback")
check(embeddedRolledBack == "prepared" && device.state.seq == 4000 && device.admits("A0") && !device.admits("NEW"),
      "the embedded deployment signed again for a rollback: adopted, the floor at its seq (\(embeddedRolledBack))")
check(SignedHost.asked.count == 1 && SignedHost.asked[0].contains("/A0/ios.json?_nns="), "only its manifest, past caches: \(SignedHost.asked)")
check(device.manifest("A0")?.prerenders?.isEmpty == false && device.missingPages("A0").isEmpty, "its pages are the app bundle's: none to fetch")
// a deployment built with a Next minor this binary does not read: refused as one for another runtime (the update gate
// decides, NNDeployments.adopt), never pending; a patch of a minor it reads is adopted; a binary before the check adopts it
device = signedStore(next: ["16.4", "16.5"])
let next66 = prepareSigned(device, "N66")
check(next66 == "failed: N66 is built with Next 16.6.0, which needs another native runtime" && !device.runs("N66") && device.state.pending == nil
      && device.state.current == "A0", "Next 16.6 on a binary that reads 16.4 and 16.5: not adopted, the app stays on A0 (\(next66))")
check(device.manifest("N66") != nil && !device.runs("N66"), "its manifest is kept (no download at every launch), it never runs")
check(prepareSigned(device, "N659") == "prepared" && device.runs("N659"), "Next 16.5.9, a patch of 16.5: adopted")
check(prepareSigned(signedStore(), "N66") == "prepared", "a binary before the check (no nextSupported) adopts the 16.6 deployment")
// a preview build: unsigned deployments, any age
device = signedStore(unsigned: true)
check(prepareSigned(device, "EVIL") == "prepared", "a debug or preview build adopts what its server publishes")
check(device.admits("A0"), "a debug or preview build: the embedded deployment at any age")
// the floor outlives a new binary (vectors.json launch) and the store's state.json
check(NNOTAStore(dir: device.dir, embeddedRoot: app, embeddedKey: "A0", embeddedFiles: [:], trust: trust(["A"])).state.seq == 9000, "state.json keeps seq")
try? FileManager.default.removeItem(at: signedRoot)

// tab-prepare-switch: next-native.config.json `prefetch` (NNRouter.prefetchesLinks, prepareTab); NNBundle keeps the binary's
func prefetchManifest(_ prefetch: String) -> NNManifest {
    try! JSONDecoder().decode(NNManifest.self, from: Data(#"{"v": 2, "mode": "release", "initialRoute": "/", "styles": "s", "moduleMap": "m", "routes": {}\#(prefetch)}"#.utf8))
}
for (json, links, tabs) in [("", true, false), (#", "prefetch": {"tabs": true}"#, true, true), (#", "prefetch": {"links": false}"#, false, false),
                            (#", "prefetch": {"links": false, "tabs": true}"#, false, true)] {
    let m = prefetchManifest(json)
    check(m.prefetchesLinks == links && m.preparesTabs == tabs, "prefetch \(json): links \(m.prefetchesLinks), tabs \(m.preparesTabs)")
}

// antigravity-security L9: an OTA path names a file of the origin's server, its port included
let otaOrigin = URL(string: "https://app.example")!
check((try? NNOTAStore.url(otaOrigin, "/_next/x.js"))?.absoluteString == "https://app.example/_next/x.js", "OTA url: same server")
check(["https://app.example:8443/x", "//evil.example/x", "http://app.example/x"].allSatisfy { (try? NNOTAStore.url(otaOrigin, $0)) == nil }, "OTA url: another port / host / scheme refused")

if failures.isEmpty {
    print("OTA: \(checks) checks passed")
} else {
    failures.forEach { print("FAIL \($0)") }
    print("OTA: \(failures.count) of \(checks) checks failed")
    exit(1)
}

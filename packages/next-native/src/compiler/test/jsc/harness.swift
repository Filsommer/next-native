// Runs an islands bundle in system JavaScriptCore (macOS: LLInt only, like a third-party iOS app) against a fake
// native host: a recorded view tree, real run-loop timers, fake native modules, form fields and a fake server. The test itself is a JS
// scenario (one or more files evaluated in order): `globalThis.__scenario = [{ name, run() {…}, repeat?, drain? }]`. Every step is a separate top-level call
// (so JSC drains microtasks after it), followed by a run-loop drain until no timer, module callback, request or frame is
// pending: the harness's own idle signal, not a time, so a starved host only makes it later (
// §3). Its hard cap is 120 s (NN_DRAIN_MS); a step that hits it prints "drain cap: <step>". A step that leaves work
// running on purpose (an interval or an animation loop the next step stops), or looks before a later timer fires
// (sonner's 4 s auto-dismiss), says what its drain waits for instead: `drain: function () { return <settled> }` (asked
// every 20 ms, same cap), or, only for a look before a later timer, a window `drain: <ms>` (ends early when idle).
// NN_DRAIN_LOG=<existing file>: one line per step (scenario files, step, ms, idle | window | cap): finds such steps.
// Adapted.
//
// Web APIs: the real natives (ios/Runtime/JS/Web/*.swift) over FakeWebPlatform (web-platform.swift); localStorage
// persists in $NN_WEB_STORAGE (default: a temp dir per run). Split release bundles load their chunks from the
// bundle's directory (`__nnHost.loadScript`, as NNJSEngine does); `__test.chunkLoads()` lists them in order.
//
// Build: swiftc -O main.swift (this file) web-platform.swift ../../../../ios/Runtime/JS/Web/*.swift -o harness (see jsc.ts)
// Run:   ./harness <islands.js> <scenario.js…> [--quiet]
// Prints PASS/FAIL lines, step timings and a final `RESULT {json}` line; exit 1 on any failure or JS exception.
import Foundation
import JavaScriptCore

@inline(__always) func nowNs() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }
@inline(__always) func ms(_ a: UInt64, _ b: UInt64) -> Double { Double(b &- a) / 1e6 }
/// 3 decimals, printed exactly by JSONSerialization
func rounded(_ x: Double) -> NSDecimalNumber { NSDecimalNumber(string: String(format: "%.3f", x)) }
func json(_ v: Any) -> String { String(data: try! JSONSerialization.data(withJSONObject: v, options: [.sortedKeys, .fragmentsAllowed]), encoding: .utf8)! }

/// The native view tree the op stream builds (js.md §5: ops 1–8).
final class FakeViews {
  final class Node {
    let tag: String; var props: [String: Any]; var text: String?; var children: [Int] = []; var parent: Int?; var hidden = false
    init(tag: String, props: [String: Any] = [:], text: String? = nil) { self.tag = tag; self.props = props; self.text = text }
  }
  var nodes: [Int: Node] = [:]
  var log: [String] = []
  var commits = 0

  private func ensure(_ id: Int) -> Node {
    if let n = nodes[id] { return n }
    let n = Node(tag: id < 0 ? "native-root" : "?"); nodes[id] = n; return n
  }
  private func detach(_ c: Int) {
    if let p = nodes[c]?.parent { nodes[p]?.children.removeAll { $0 == c } }
    nodes[c]?.parent = nil
  }
  private func free(_ id: Int) { // REMOVE frees the whole subtree's ids
    guard let n = nodes[id], id > 0 else { return }
    n.children.forEach(free); nodes[id] = nil
  }

  func apply(_ payload: String) {
    commits += 1
    let ops = try! JSONSerialization.jsonObject(with: Data(payload.utf8)) as! [Any]
    func int(_ i: Int) -> Int { (ops[i] as! NSNumber).intValue }
    var i = 0
    while i < ops.count {
      switch int(i) {
      case 1: nodes[int(i + 1)] = Node(tag: ops[i + 2] as! String, props: ops[i + 3] as? [String: Any] ?? [:]); log.append("create #\(int(i + 1)) <\(ops[i + 2])> \(json(ops[i + 3]))"); i += 4
      case 2: nodes[int(i + 1)] = Node(tag: "#text", text: ops[i + 2] as? String); log.append("text #\(int(i + 1)) \(json(ops[i + 2]))"); i += 3
      case 3:
        let (p, c) = (int(i + 1), int(i + 2)); detach(c); ensure(p).children.append(c); nodes[c]?.parent = p
        log.append("append #\(p) <- #\(c)"); i += 3
      case 4:
        let (p, c, b) = (int(i + 1), int(i + 2), int(i + 3)); detach(c); let pn = ensure(p)
        pn.children.insert(c, at: pn.children.firstIndex(of: b) ?? pn.children.count); nodes[c]?.parent = p
        log.append("insert #\(p) <- #\(c) before #\(b)"); i += 4
      case 5: let (p, c) = (int(i + 1), int(i + 2)); detach(c); free(c); log.append("remove #\(p) -x #\(c)"); i += 3
      case 6:
        let id = int(i + 1), changed = ops[i + 2] as? [String: Any] ?? [:]
        for (k, v) in changed { if v is NSNull { nodes[id]?.props[k] = nil } else { nodes[id]?.props[k] = v } }
        log.append("props #\(id) \(json(changed))"); i += 3
      case 7: nodes[int(i + 1)]?.text = ops[i + 2] as? String; log.append("updateText #\(int(i + 1)) \(json(ops[i + 2]))"); i += 3
      case 8: nodes[int(i + 1)]?.hidden = int(i + 2) == 1; log.append("hidden #\(int(i + 1)) \(int(i + 2))"); i += 3
      case 9: log.append("viewTransition \(int(i + 1)) \((ops[i + 2] as? [Any])?.count ?? 0)"); i += 3 // the native engine's business
      case 10: // a portal into a page element / a singleton's document root or body (host-config.js TARGET): a node of its own here
        let id = int(i + 1), name = ops[i + 2] as? String ?? ""
        if nodes[id] == nil { nodes[id] = Node(tag: "#" + name, props: [:]) }
        log.append("target #\(id) \(name)"); i += 3
      default: fatalError("unknown op \(ops[i])")
      }
    }
  }

  func tree(_ id: Int) -> [String: Any] {
    guard let n = nodes[id] else { return [:] }
    var d: [String: Any] = ["id": id, "tag": n.tag, "props": n.props, "hidden": n.hidden, "children": n.children.map { tree($0) }]
    if let t = n.text { d["text"] = t }
    return d
  }
}

/// JavaScriptCore's debugging SPI (JSBasePrivate.h; exported, not in the SDK's headers), looked up at run time: a full
/// synchronous collection and the heap's statistics (`__test.gc()` / `__test.heap()`). Absent: JSGarbageCollect, "{}".
enum JSCDebug {
  typealias Collect = @convention(c) (JSContextRef?) -> Void
  typealias Stats = @convention(c) (JSContextRef?) -> JSObjectRef?
  static let lib = dlopen("/System/Library/Frameworks/JavaScriptCore.framework/JavaScriptCore", RTLD_NOW)
  static let collect = dlsym(lib, "JSSynchronousGarbageCollectForDebugging").map { unsafeBitCast($0, to: Collect.self) }
  static let stats = dlsym(lib, "JSGetMemoryUsageStatistics").map { unsafeBitCast($0, to: Stats.self) }
}

final class Host {
  let ctx = JSContext()!
  let views = FakeViews()
  var timers: [Int: DispatchWorkItem] = [:]
  var pendingModuleCalls = 0
  var exceptions: [String] = []
  var checks: (pass: Int, fail: [String]) = (0, [])
  var navigations: [String] = []
  var moduleCalls: [String] = []
  /// Chunks loaded through `__nnHost.loadScript`, in order.
  var chunkLoads: [String] = []
  let webPlatform = FakeWebPlatform()
  var web: NNWebHost!
  let gate = NNJSModalGate()
  /// Form fields (forms.js `__nn.formOp`): values set by native typing, else the value/defaultValue props.
  var fieldValues: [Int: String] = [:]
  var formOps: [String] = []
  /// formOp "validationMessage" answers by element id (`__test.setValidation(id, json)`): native's constraint check
  var validation: [Int: String] = [:]
  /// A select's picked option indices (forms.js `selected`), as NNSelectControl keeps them.
  var selectedOptions: [Int: [Int]] = [:]
  /// Element geometry (forms.js "rect", web/observers.js): what `__test.setRect(id, json)` set (id 0: every other)
  var rects: [Int: String] = [:]
  /// "rects" batches answered (`__test.rectsCalls()`)
  var rectsCalls = 0
  /// how many ids the last "rects" batch asked for (`__test.rectsLast()`)
  var rectsLast = 0
  /// "sizes" batches (ResizeObserver's, web/observers.js) answered and the ids of the last (`__test.sizesCalls()`: "calls:ids")
  var sizesCalls = 0, sizesLast = 0, rectCalls = 0 // (and single "rect" reads: `__test.sizesCalls()` "calls:ids:rects")
  /// The shown page's scroll position (web/window.js "page"; `__test.setPage(json)` sets fields): a 3000 px page in the
  /// 778 px viewport. "pageScrollTo" is recorded with its argument (formOps) and does not move it.
  var page: [String: Any] = ["x": 0, "y": 0, "maxX": 0, "maxY": 2222]
  /// A video's text tracks (formOp "media": "tracks", "cues", "trackMode"; `__test.setTracks(tracksJSON, cuesJSON)`), as
  /// DOM/NNCaptions answers them (html-elements-4).
  var mediaTracks: [[String: Any]] = []
  var mediaCues: [[[String: Any]]] = []
  /// The video native shows in fullscreen (formOp "media" answers `fullscreen` for it; `__test.setFullscreen(id)`, 0: none)
  var mediaFullscreen = 0
  /// The shown page's head (formOp "head": `{"head": [{tag, attrs, text}], "body": […]}`, NNHeadItem.json; `__test.setHead`);
  /// "setTitle" sets its first <title>'s text (head, then body) or adds one to the head, as NNHeadItem.settingTitle.
  var head: [String: [[String: Any]]] = ["head": [], "body": []]
  /// "page" reads since the last `__test.pageReads()` (what a scroll report costs JS: window-scroll.js).
  var pageReads = 0
  init(quiet: Bool, scripts: URL) {
    ctx.name = "next-native islands (harness)"
    let uncaught = NNUncaught()
    ctx.exceptionHandler = { [unowned self] context, ex in
      if let context, let ex, uncaught.error(ex, in: context) { return } // a window listener canceled it (web/window.js)
      let msg = "\(ex?.toString() ?? "?")\n\(ex?.objectForKeyedSubscript("stack")?.toString() ?? "")"
      exceptions.append(msg); print("JS EXCEPTION:", msg)
    }
    let setTimer: @convention(block) (Int, Double) -> Void = { [unowned self] id, delay in
      timers[id]?.cancel()
      let item = DispatchWorkItem { [unowned self] in timers[id] = nil; call("__nnFireTimer", [id]) }
      timers[id] = item
      DispatchQueue.main.asyncAfter(deadline: .now() + max(delay, 0) / 1000, execute: item)
    }
    let clearTimer: @convention(block) (Int) -> Void = { [unowned self] id in timers.removeValue(forKey: id)?.cancel() }
    let now: @convention(block) () -> Double = { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6 }
    let log: @convention(block) (Int, String) -> Void = { level, msg in
      if !quiet || level >= 2 { print(["[js]", "[js info]", "[js WARN]", "[js ERROR]", "[js debug]"][min(level, 4)], msg) }
    }
    let callModule: @convention(block) (String, String, String, Int) -> Void = { [unowned self] module, method, args, cb in
      moduleCalls.append("\(module).\(method)(\(args))"); pendingModuleCalls += 1
      let (ok, result) = fakeModule(module, method, args)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.005) { [unowned self] in pendingModuleCalls -= 1; call("__nnResolve", [cb, ok, result]) }
    }
    let callModuleSync: @convention(block) (String, String, String) -> String = { [unowned self] module, method, args in
      moduleCalls.append("sync \(module).\(method)(\(args))")
      return fakeModule(module, method, args).1
    }
    // split bundles: like NNJSEngine.loadScript (the chunk's value; read and evaluation errors throw in JS)
    let loadScript: @convention(block) (String) -> JSValue? = { [unowned self] path in
      chunkLoads.append(path)
      guard let source = try? String(contentsOf: scripts.appendingPathComponent(path), encoding: .utf8) else {
        ctx.exception = JSValue(newErrorFromMessage: "cannot read the islands chunk \(path)", in: ctx); return nil
      }
      let script = JSStringCreateWithCFString(source as CFString), name = JSStringCreateWithCFString(path as CFString)
      defer { JSStringRelease(script); JSStringRelease(name) }
      var exception: JSValueRef?
      let value = JSEvaluateScript(ctx.jsGlobalContextRef, script, nil, name, 1, &exception)
      if let exception { ctx.exception = JSValue(jsValueRef: exception, in: ctx); return nil }
      return JSValue(jsValueRef: value, in: ctx)
    }
    install("__nnHost", ["setTimer": setTimer, "clearTimer": clearTimer, "now": now, "log": log, "callModule": callModule,
                         "callModuleSync": callModuleSync, "loadScript": loadScript])
    // NN_TEST_NATIVE: `__nnHost.native` (JSON), as NNDeployment.install gives it before islands.js evaluates
    if let json = ProcessInfo.processInfo.environment["NN_TEST_NATIVE"], let data = json.data(using: .utf8),
       let native = try? JSONSerialization.jsonObject(with: data) { install("__nnHost", ["native": native]) }
    if ProcessInfo.processInfo.environment["NN_NO_REJECTION_TRACKING"] == nil { uncaught.trackRejections(ctx) { text in print("[js ERROR] [unhandled rejection]", text) } }
    // a deployment build (compiler/ota.ts): the registry, Server Action ids and Flight id map are data from the
    // manifest beside the bundle, as NNBundle hands them to NNJSEngine (`__nnHost.deployment()`)
    if let data = try? Data(contentsOf: scripts.appendingPathComponent("manifest.json")),
       let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
       let registry = manifest["registry"] as? [String: String] {
      let map = (try? Data(contentsOf: scripts.appendingPathComponent("module-map.json")))
        .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: [String: Any]] } ?? [:]
      let idMap = map.compactMapValues { $0["path"] as? String }.filter { registry[$0.value] != nil }
      let deployment = JSValue(object: ["registry": registry, "actions": manifest["actions"] ?? [:], "idMap": idMap], in: ctx)!
      let get: @convention(block) () -> JSValue = { deployment }
      install("__nnHost", ["deployment": get])
    }

    let commit: @convention(block) (String) -> Void = { [unowned self] ops in views.apply(ops) }
    let navigate: @convention(block) (String, String) -> Void = { [unowned self] url, options in
      navigations.append(options.contains("\"replace\":true") ? "replace " + url : url)
    }
    let openURL: @convention(block) (String) -> Void = { [unowned self] url in navigations.append("open " + url) }
    let refresh: @convention(block) () -> Void = { [unowned self] in navigations.append("refresh") }
    // forms.js / actions.js natives; the server is the scenario's `__fakeServer(requestJSON) -> {ok, result}`
    let fieldOp: @convention(block) (String, Int, String) -> String = { [unowned self] op, id, arg in formOp(op, id, arg) }
    let callServer: @convention(block) (Int, String) -> Void = { [unowned self] callId, request in
      pendingModuleCalls += 1
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.005) { [unowned self] in
        pendingModuleCalls -= 1
        let r = ctx.objectForKeyedSubscript("__fakeServer").call(withArguments: [request])
        call("__nnServerDone", [callId, r?.objectForKeyedSubscript("ok").toBool() ?? false, r?.objectForKeyedSubscript("result").toString() ?? "{}"])
      }
    }
    install("__nn", ["commit": commit, "navigate": navigate, "openURL": openURL, "refresh": refresh, "formOp": fieldOp, "callServer": callServer])

    // test API for scenarios
    let tree: @convention(block) (Int) -> String = { [unowned self] id in json(views.tree(id)) }
    let mutations: @convention(block) () -> [String] = { [unowned self] in defer { views.log = [] }; return views.log }
    let navs: @convention(block) () -> [String] = { [unowned self] in navigations }
    let chunks: @convention(block) () -> [String] = { [unowned self] in chunkLoads }
    let calls: @convention(block) () -> [String] = { [unowned self] in moduleCalls }
    let check: @convention(block) (Bool, String) -> Void = { [unowned self] ok, what in
      print(ok ? "  PASS" : "  FAIL", what); if ok { checks.pass += 1 } else { checks.fail.append(what) }
    }
    let setValue: @convention(block) (Int, String) -> Void = { [unowned self] id, value in fieldValues[id] = value }
    let ops: @convention(block) () -> [String] = { [unowned self] in defer { formOps = [] }; return formOps }
    let setRect: @convention(block) (Int, String) -> Void = { [unowned self] id, rect in rects[id] = rect }
    let rectsCallCount: @convention(block) () -> Int = { [unowned self] in rectsCalls }
    let sizesCallCount: @convention(block) () -> String = { [unowned self] in "\(sizesCalls):\(sizesLast):\(rectCalls)" }
    let rectsLastCount: @convention(block) () -> Int = { [unowned self] in rectsLast }
    let setPage: @convention(block) (String) -> Void = { [unowned self] s in
      ((try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any] ?? [:]).forEach { page[$0] = $1 }
    }
    let pageReadCount: @convention(block) () -> Int = { [unowned self] in defer { pageReads = 0 }; return pageReads }
    // the runtime's own request to the app's server (NNRouteStream, NNPrefetch, NNServerActions: edge-datadome-native-fetch),
    // through a page script's window.fetch as those send it (NNPageFetch); `__routeAnswered(status, body)` once answered
    let routeRequest: @convention(block) (String, String, String) -> Void = { [unowned self] url, method, headers in
      var request = URLRequest(url: URL(string: url)!)
      request.httpMethod = method
      for (k, v) in (try? JSONSerialization.jsonObject(with: Data(headers.utf8))) as? [String: String] ?? [:] { request.setValue(v, forHTTPHeaderField: k) }
      NNPageFetch.decorate(request) { [unowned self] request, page in
        URLSession.shared.dataTask(with: request) { [unowned self] data, response, _ in
          NNPageFetch.answered(page, response)
          DispatchQueue.main.async { [unowned self] in call("__routeAnswered", [(response as? HTTPURLResponse)?.statusCode ?? 0, String(decoding: data ?? Data(), as: UTF8.self)]) }
        }.resume()
      }
    }
    let setHead: @convention(block) (String) -> Void = { [unowned self] s in
      head = (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: [[String: Any]]] ?? ["head": [], "body": []]
    }
    let setTracks: @convention(block) (String, String) -> Void = { [unowned self] t, c in
      mediaTracks = (try? JSONSerialization.jsonObject(with: Data(t.utf8))) as? [[String: Any]] ?? []
      mediaCues = (try? JSONSerialization.jsonObject(with: Data(c.utf8))) as? [[[String: Any]]] ?? []
    }
    let setFullscreen: @convention(block) (Int) -> Void = { [unowned self] id in mediaFullscreen = id }
    let setValidation: @convention(block) (Int, String) -> Void = { [unowned self] id, answer in validation[id] = answer }
    let click: @convention(block) (Int) -> Void = { [unowned self] id in clickNative(id) }
    // leak checks (leaks.test.ts): a full synchronous collection, then the heap's size and live objects
    let gc: @convention(block) () -> Void = { [unowned self] in
      if let collect = JSCDebug.collect { collect(ctx.jsGlobalContextRef) } else { JSGarbageCollect(ctx.jsGlobalContextRef) }
    }
    let heap: @convention(block) () -> String = { [unowned self] in
      guard let stats = JSCDebug.stats, let o = JSValue(jsValueRef: stats(ctx.jsGlobalContextRef), in: ctx)?.toDictionary() else { return "{}" }
      return json(["heapSize": o["heapSize"] ?? 0, "objectCount": o["objectCount"] ?? 0, "extraMemorySize": o["extraMemorySize"] ?? 0,
                   "types": o["objectTypeCounts"] ?? [:]])
    }
    install("__test", ["tree": tree, "mutations": mutations, "navigations": navs, "moduleCalls": calls, "check": check,
                       "setValue": setValue, "formOps": ops, "chunkLoads": chunks, "setRect": setRect, "rectsCalls": rectsCallCount, "sizesCalls": sizesCallCount, "rectsLast": rectsLastCount, "setPage": setPage,
                       "pageReads": pageReadCount, "setHead": setHead, "routeRequest": routeRequest, "setTracks": setTracks, "setFullscreen": setFullscreen, "setValidation": setValidation, "click": click, "gc": gc, "heap": heap,
                       "pickedFile": { [unowned self] in json(pickedFile()) } as @convention(block) () -> String])

    let storage = ProcessInfo.processInfo.environment["NN_WEB_STORAGE"].map { URL(fileURLWithPath: $0) }
      ?? FileManager.default.temporaryDirectory.appendingPathComponent("nn-harness-\(getpid())")
    web = NNWebHost(context: ctx, platform: webPlatform, storageDirectory: storage, call: { [unowned self] name, args in call(name, args) },
                    runModal: { [unowned self] body in gate.runModal(body) })
    webPlatform.installTestAPI(ctx)
    // navigator.contacts' native (NNContactPicker on the devices): a scenario's `__fakeContacts(properties, multiple, id)`
    ctx.evaluateScript("__nnWeb.contacts = function (p, m, id) { return globalThis.__fakeContacts(p, m, id); };")
    // BarcodeDetector's native (NNBarcodeDetector / NNBarcode on the devices): a scenario's `__fakeBarcode(op, json, bytes, id)`
    ctx.evaluateScript("__nnWeb.barcode = function (o, j, b, id) { return globalThis.__fakeBarcode ? globalThis.__fakeBarcode(o, j, b, id) : ''; };")
    // navigator.credentials' native (NNWebAuthn on the devices): a scenario's `__fakeWebauthn(kind, json, id)`
    ctx.evaluateScript("__nnWeb.webauthn = function (k, j, id) { return globalThis.__fakeWebauthn ? globalThis.__fakeWebauthn(k, j, id) : k === 'supported'; };")
    // navigator.wakeLock's native (NNWakeLock on the devices): a scenario's `__fakeWakeLock(on)`
    ctx.evaluateScript("__nnWeb.wakeLock = function (on) { if (globalThis.__fakeWakeLock) globalThis.__fakeWakeLock(on); };")
    // the recorder's native (NNRecorder on the devices): a scenario's `__fakeMic(op, arg, id)`; "denied" without one
    ctx.evaluateScript("__nnWeb.mic = function (o, a, id) { return globalThis.__fakeMic ? globalThis.__fakeMic(o, a, id) : 'denied'; };")
    // the microphone capture's native (NNAudioCapture on the devices): a scenario's `__fakeAudio(op, n)`
    ctx.evaluateScript("__nnWeb.audio = function (o, n) { return globalThis.__fakeAudio ? globalThis.__fakeAudio(o, n) : (o === 'read' ? new Uint8Array(8 + 4 * n) : 48000); };")
  }

  private func install(_ name: String, _ functions: [String: Any]) {
    let existing = ctx.objectForKeyedSubscript(name)
    let obj = existing.flatMap { $0.isObject ? $0 : nil } ?? JSValue(newObjectIn: ctx)!
    for (k, f) in functions { obj.setObject(f, forKeyedSubscript: k as NSString) }
    ctx.setObject(obj, forKeyedSubscript: name as NSString)
  }

  /// Camera: takePhoto resolves a fixed library photo, isAvailable false (simulator-like). Echo returns its args.
  func fakeModule(_ module: String, _ method: String, _ args: String) -> (Bool, String) {
    switch (module, method) {
    case ("Camera", "takePhoto"): return (true, json(["uri": "file:///tmp/nn-harness-photo.jpg", "width": 1024, "height": 768, "source": "library"]))
    case ("Camera", "isAvailable"): return (true, "false")
    case ("Echo", _): return (true, args)
    default: return (false, json(["code": "E_NO_MODULE", "message": "no native module \(module).\(method)"]))
    }
  }

  /// Native → JS, through the same modal gate as NNJSEngine (held while a dialog is open).
  @discardableResult func call(_ fn: String, _ args: [Any]) -> JSValue? { call(fn, .values(args)) }
  @discardableResult func call(_ fn: String, _ args: NNJSArguments) -> JSValue? {
    gate.call { [unowned self] in ctx.objectForKeyedSubscript(fn).call(withArguments: args.resolve(in: ctx)) }
  }

  /// A native click on `id` (a tap, `__test.click(id)`, or el.click(): formOp "click"), as NNDocument.click runs it: one
  /// event (a serial) offered up the element path through `__nnDispatch`; "activate #id" / "prevented #id" in formOps.
  var clickSerial = 900_000
  func clickNative(_ id: Int) {
    var p: Int? = id
    while let cur = p, let n = views.nodes[cur] {
      if ["button", "fieldset", "input"].contains(n.tag), n.props["disabled"] as? Bool == true { formOps.append("disabled #\(id)"); return }
      p = n.parent
    }
    clickSerial += 1
    var payload: [String: Any] = ["$nnTarget": id, "$nnEvent": clickSerial], prevented = false
    p = id
    while let cur = p, cur > 0 {
      let r = ctx.objectForKeyedSubscript("__nnDispatch").call(withArguments: [cur, "onClick", json(payload)])?.toInt32() ?? 0
      if r & 2 != 0 { break }
      if r & 4 != 0 { prevented = true; payload["$nnPrevented"] = true }
      p = views.nodes[cur]?.parent
    }
    formOps.append((prevented ? "prevented #" : "activate #") + String(id))
  }

  /// A fake of NNFormsBridge.formOp over the recorded view tree.
  func formOp(_ op: String, _ id: Int, _ arg: String) -> String {
    if op == "page" { pageReads += 1; return json(page) }
    if op == "motionDraws" { return ProcessInfo.processInfo.environment["NN_MOTION_DRAWS"] ?? "rotate units" } // NNFormsBridge's
    if op == "head" { return json(head) }
    if op == "setTitle" {
      formOps.append("setTitle \(arg)")
      let text = (try? JSONSerialization.jsonObject(with: Data(arg.utf8), options: .fragmentsAllowed)) as? String ?? ""
      if let part = ["head", "body"].first(where: { head[$0]!.contains { $0["tag"] as? String == "title" } }),
         let i = head[part]!.firstIndex(where: { $0["tag"] as? String == "title" }) {
        head[part]![i]["text"] = text
      } else {
        head["head"]!.append(["tag": "title", "attrs": [String: String](), "text": text])
      }
      return json(head)
    }
    formOps.append(op == "pageScrollTo" ? "\(op) \(arg)" : "\(op) #\(id)")
    let value = { (id: Int) in self.fieldValues[id] ?? self.views.nodes[id].flatMap { ($0.props["value"] ?? $0.props["defaultValue"]).map { "\($0)" } } ?? "" }
    func fields(_ id: Int) -> [Int] {
      guard let n = views.nodes[id] else { return [] }
      return (["input", "textarea", "select"].contains(n.tag) ? [id] : []) + n.children.flatMap(fields)
    }
    switch op {
    case "validationMessage": return validation[id] ?? ""
    case "click": // NNDocument.click(scripted:): a disabled control ignores it; the click bubbles; activation unless prevented
      clickNative(id)
      return "true"
    case "requestSubmit": // NNForms.submit: the submit event, within the call, bubbling from the form (no validation here)
      let a = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any]
      clickSerial += 1
      let payload: [String: Any] = ["$nnTarget": id, "$nnEvent": clickSerial, "submitter": a?["submitter"] ?? 0]
      var p: Int? = id
      while let cur = p, cur > 0 {
        if (ctx.objectForKeyedSubscript("__nnDispatch").call(withArguments: [cur, "onSubmit", json(payload)])?.toInt32() ?? 0) & 2 != 0 { break }
        p = views.nodes[cur]?.parent
      }
    case "media":
      let a = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
      let i = a["track"] as? Int ?? -1
      switch a["do"] as? String {
      case "tracks": return json(["tracks": mediaTracks])
      case "cues": return json(["cues": mediaCues.indices.contains(i) ? mediaCues[i] : []])
      case "trackMode":
        if mediaTracks.indices.contains(i) { mediaTracks[i]["mode"] = a["mode"] }
        return json(["tracks": mediaTracks])
      case "exitFullscreen": formOps.append("exitFullscreen #\(id)"); return ""
      default: return json(["paused": true, "readyState": 4, "fullscreen": id == mediaFullscreen])
      }
    case "state": return json(["value": value(id), "selected": selectedOptions[id] ?? []])
    case "set":
      let a = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any]
      if let picked = a?["selected"] as? [Int] { selectedOptions[id] = picked } else { fieldValues[id] = a?["value"] as? String }
    case "form":
      var p = views.nodes[id]?.parent
      while let cur = p, views.nodes[cur]?.tag != "form" { p = views.nodes[cur]?.parent }
      return String(p ?? 0)
    case "entries": return json(fields(id).compactMap { f in (views.nodes[f]?.props["name"] as? String).map {
      views.nodes[f]?.props["type"] as? String == "file" ? [$0, ["$file": pickedFile()]] : [$0, value(f)] } })
    case "files": return views.nodes[id]?.props["type"] as? String == "file" ? json([pickedFile()]) : "[]"
    case "reset": fields(id).forEach { fieldValues[$0] = nil }
    case "rect": rectCalls += 1; return rects[id] ?? rects[0] ?? "" // id 0: any other element
    case "rects": // IntersectionObserver's batch (web/observers.js): per id [x, y, w, h] + `visible` when the rect has one
      rectsCalls += 1
      let ids = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [Int] ?? []
      rectsLast = ids.count
      return json(ids.map { i -> Any in
        guard let text = rects[i] ?? rects[0], let r = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              r["connected"] as? Bool == true else { return NSNull() }
        let frame: [Any] = ["x", "y", "width", "height"].map { r[$0] ?? 0 }
        return r.keys.contains("visible") ? frame + [r["visible"] ?? NSNull()] : frame
      })
    case "sizes": // ResizeObserver's batch (web/observers.js): per id "rect"'s [contentWidth, contentHeight, offsetWidth, offsetHeight]
      sizesCalls += 1
      let ids = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [Int] ?? []
      sizesLast = ids.count
      return json(ids.map { i -> Any in
        guard let text = rects[i] ?? rects[0], let r = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return NSNull() }
        guard r["connected"] as? Bool == true else { return false }
        return [r["contentWidth"] ?? 0, r["contentHeight"] ?? 0, r["offsetWidth"] ?? r["width"] ?? 0, r["offsetHeight"] ?? r["height"] ?? 0]
      })
    case "currentSrc": return json(["url": views.nodes[id]?.props["src"] as? String ?? ""]) // NNDocument.imageURL's pick
    case "style": // web/computed-style.js; position / display from the inline style (forms.js offsetParent)
      guard let n = views.nodes[id] else { return "" }
      let style = n.props["style"] as? [String: Any] ?? [:]
      // (box sides and box-sizing from the inline style: react-textarea-autosize's shim)
      let side = { (k: String, css: String) in (css, style[k] as? String ?? "0px") }
      return json(Dictionary(uniqueKeysWithValues: [("display", style["display"] as? String ?? "block"), ("position", style["position"] as? String ?? "static"),
        ("line-height", "20px"), ("font-size", "14px"), ("box-sizing", style["boxSizing"] as? String ?? "content-box"),
        side("paddingTop", "padding-top"), side("paddingBottom", "padding-bottom"), side("borderTopWidth", "border-top-width"), side("borderBottomWidth", "border-bottom-width")]))
    case "slotSegments": // NNScreenController.slotSegments of screen `id`, by slot: a modal route's, a default, none
      let slot = ((try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any])?["slot"] as? String
      return json(slot == "modal" ? ["(__SLOT__)", "(.)photos", "3"] : slot == "auth" ? ["__DEFAULT__"] : [String]())
    default: break
    }
    return ""
  }

  /// A file input's pick (forms.js `files`): a copy in Caches/nn-files, where __nnWeb.readFile reads.
  func pickedFile() -> [String: Any] {
    let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("nn-files/jsc-\(getpid())")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let url = dir.appendingPathComponent("a.txt")
    try? Data("abc".utf8).write(to: url)
    return ["path": url.path, "name": "a.txt", "type": "text/plain", "size": 3, "lastModified": 5]
  }

  /// Spin the run loop until no timer, module callback, request or animation frame is pending, or (`until`: a step's
  /// settle predicate, asked every 20 ms) until it returns true; at most `timeoutMs`.
  @discardableResult func drain(timeoutMs: Double = 1000, until: JSValue? = nil) -> (ms: Double, idle: Bool) {
    let start = nowNs()
    var asked = start
    var settled = false
    var busy: Bool { !timers.isEmpty || pendingModuleCalls > 0 || web.isBusy || gate.isHeld }
    while (until == nil ? busy : !settled) && ms(start, nowNs()) < timeoutMs {
      RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.0005))
      if let until, ms(asked, nowNs()) >= 20 { asked = nowNs(); settled = until.call(withArguments: []).toBool() }
    }
    return (ms(start, nowNs()), until == nil ? !busy : settled)
  }
}

setvbuf(stdout, nil, _IOLBF, 0)
let args = CommandLine.arguments
let files = args.dropFirst().filter { !$0.hasPrefix("--") }
guard files.count >= 2 else { print("usage: harness <islands.js> <scenario.js…> [--quiet]"); exit(2) }
let bundle = try! String(contentsOfFile: files.first!, encoding: .utf8)

let t0 = nowNs()
let rt = Host(quiet: args.contains("--quiet"), scripts: URL(fileURLWithPath: files.first!).deletingLastPathComponent())
let t1 = nowNs()
rt.ctx.evaluateScript(bundle, withSourceURL: URL(string: "next-native://islands.js"))
let t2 = nowNs()
print(String(format: "bundle %d bytes | context %.2f ms | eval %.2f ms", bundle.utf8.count, ms(t0, t1), ms(t1, t2)))
for file in files.dropFirst() { rt.ctx.evaluateScript(try! String(contentsOfFile: file, encoding: .utf8), withSourceURL: URL(fileURLWithPath: file)) }

let drainCap = Double(ProcessInfo.processInfo.environment["NN_DRAIN_MS"] ?? "") ?? 120000
var stepTimings: [String: Any] = ["context": rounded(ms(t0, t1)), "eval": rounded(ms(t1, t2))]
let steps = rt.ctx.objectForKeyedSubscript("__scenario")!
for i in 0..<Int(steps.objectForKeyedSubscript("length").toInt32()) {
  let step = steps.atIndex(i)!
  let name = step.objectForKeyedSubscript("name").toString()!
  let repeats = step.objectForKeyedSubscript("repeat").isUndefined ? 1 : Int(step.objectForKeyedSubscript("repeat").toInt32())
  print("-- \(name)")
  var samples: [Double] = []
  for _ in 0..<repeats {
    let a = nowNs()
    step.invokeMethod("run", withArguments: [])
    samples.append(ms(a, nowNs()))
  }
  let window = step.objectForKeyedSubscript("drain")!
  let until = window.isObject && window.hasProperty("call") ? window : nil
  let d = rt.drain(timeoutMs: window.isNumber ? window.toDouble() : drainCap, until: until)
  if !d.idle && !window.isNumber { print("drain cap: \(name) still \(until == nil ? "busy" : "unsettled") after \(Int(d.ms)) ms") }
  if let log = ProcessInfo.processInfo.environment["NN_DRAIN_LOG"], let h = FileHandle(forWritingAtPath: log) {
    h.seekToEndOfFile(); h.write(Data("\(files.dropFirst().map { URL(fileURLWithPath: $0).lastPathComponent }.joined(separator: ","))\t\(name)\t\(Int(d.ms))\t\(d.idle ? "idle" : window.isNumber ? "window" : "cap")\n".utf8)); h.closeFile()
  }
  if !rt.exceptions.isEmpty { print("stopping: JS exception"); break }
  samples.sort()
  stepTimings[name] = repeats == 1 ? rounded(samples[0])
    : ["mean": rounded(samples.reduce(0, +) / Double(repeats)), "p50": rounded(samples[repeats / 2]), "p99": rounded(samples[repeats * 99 / 100]), "n": repeats]
}
NNWebStorage.flushAll()
let ok = rt.checks.fail.isEmpty && rt.exceptions.isEmpty
print("RESULT " + json(["ok": ok, "pass": rt.checks.pass, "fail": rt.checks.fail, "exceptions": rt.exceptions.count, "commits": rt.views.commits, "timings": stepTimings]))
exit(ok ? 0 : 1)

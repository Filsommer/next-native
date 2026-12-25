// The harness's NNWebPlatform (the app's is ios/Runtime/JS/Web/iOS): a fixed iPhone-like environment, recorded
// navigation/clipboard/share calls, and `__webTest` for scenarios to drive platform events.
//   __webTest.emit(kind, json)     what the iOS shell would report ("env", "network", "lifecycle", "route")
//   __webTest.setEnv(json)          replaces fields of the environment (emit "env" afterwards to notify)
//   __webTest.calls() -> [String]   observe/unobserve/navigate/back/reload/share/orientationLock calls so far
//   __webTest.setDepth(n)           native screens on the stack (history.length)
//   __webTest.answerDialogs(json, ms)  answers for the next alert/confirm/prompt (string = OK, null = Cancel), each
//                                   after spinning the run loop for ms;  __webTest.dialogs() → ["kind|message|default"]
//   __webTest.cacheFiles() -> [String] file URLs of a photo in Caches/nn-camera, of a symlink there to /etc/hosts and of a
//                                   file elsewhere in Caches (removed at exit)
//   __webTest.newDocument()         the Navigation API's page stack: [home, edit] with no listener and no activation
//                                   (pushPage() one more page on top)
//   __webTest.uiBack(swipe)         the system's back (swipe: the iOS back swipe, whose lift is no activation) through
//                                   the real NNNavigateGuard, as NNRouter's; __webTest.tap() a tap (lifted), lift() a
//                                   touch lifted; __webTest.depth() the pages left; __webTest.navigateLog() its calls
// NN_WEB_ORIGIN is the server origin (relative fetch URLs, location.origin).
import Foundation
import ImageIO
import JavaScriptCore

final class FakeWebPlatform: NNWebPlatform {
  var origin: URL? = ProcessInfo.processInfo.environment["NN_WEB_ORIGIN"].flatMap(URL.init(string:))
  private var env: [String: Any] = ["width": 402, "height": 778, "dark": false, "canHover": false, "reduceMotion": false,
                                     "contrastMore": false, "scale": 3, "screenWidth": 402, "screenHeight": 874, "gamut": "p3"]
  private var emitters: [String: (String, [String: Any]) -> Void] = [:]
  private var calls: [String] = []
  private var clipboard = ""
  var historyLength = 1

  func navigatorInfo() -> [String: Any] {
    ["userAgent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 NextNative",
     "platform": "iPhone", "languages": ["en-US", "pt-PT"], "hardwareConcurrency": 6]
  }
  func environment() -> [String: Any] { env }
  /// screen.orientation: recorded; "ignored" while the environment says `lockIgnored` (an iPad's).
  func orientationLock(_ type: String) -> (error: String?, value: String) {
    calls.append("orientationLock \(type)")
    return (nil, env["lockIgnored"] as? Bool == true ? "ignored" : "ok")
  }
  func observe(_ kind: String, emit: @escaping (String, [String: Any]) -> Void) { emitters[kind] = emit; calls.append("observe \(kind)") }
  /// Recorded; the emitter stays, so `__webTest.emit` plays a report that was already on its way (window-scroll.js).
  func unobserve(_ kind: String) { calls.append("unobserve \(kind)") }
  func navigate(_ path: String, replace: Bool) { calls.append("\(replace ? "replace" : "push") \(path)") }
  func back() {
    calls.append("back")
    if listenerPages.count > 1 { listenerPages.removeLast() }
  }

  /// The Navigation API (web.js "Navigation API"): the pages' navigate listeners and the real guard (NNRouter's rules).
  private var listenerPages: [Set<Int>] = [[]]
  private var navigateLog: [String] = []
  private(set) var navigateGuard = NNNavigateGuard()
  private weak var ctx: JSContext?
  private func newGuard() {
    navigateGuard = NNNavigateGuard()
    navigateGuard.send = { [weak self] args in
      self?.navigateLog.append("ask \(args.map { "\($0)" }.joined(separator: " "))")
      // a task, as NNEventLoop.afterEvent (a JS timer: the harness drains those between steps)
      _ = self?.ctx?.evaluateScript("(function (a) { setTimeout(function () { __nnNavigate.apply(null, a); }, 0); })")?.call(withArguments: [args])
    }
  }
  func navigateListen(_ token: Int, on: Bool) {
    navigateLog.append("listen \(token) \(on)")
    if on { listenerPages[listenerPages.count - 1].insert(token) } else { for i in listenerPages.indices { listenerPages[i].remove(token) } }
  }
  func navigateDone(_ go: Bool) { navigateLog.append("done \(go)"); navigateGuard.done(go) }
  /// The navigator's same-document entries of the shown page (screen 7 in web.js): location.js's sameDocument calls add
  /// or replace them; traverse steps through them and reports the entry shown as native does, else goes back a page.
  private var documentURLs = [""], documentIndex = 0
  func sameDocument(_ url: String, kind: String, replace: Bool) {
    calls.append("same \(kind)\(replace ? " replace" : "") \(url)")
    if replace { documentURLs[documentIndex] = url } else { documentURLs = Array(documentURLs[...documentIndex]) + [url]; documentIndex += 1 }
  }
  func traverse(_ delta: Int) {
    if navigateGuard.traversal(listeners: listenerPages.last!, delta: delta, user: false, url: delta == -1 ? "/" : "", go: { [weak self] in self?.step(delta) }) { return }
    step(delta)
  }
  private func step(_ delta: Int) {
    guard documentURLs.indices.contains(documentIndex + delta) else { return delta < 0 ? back() : calls.append("forward") }
    documentIndex += delta
    var e: [String: Any] = ["screen": 7, "op": "traverse", "index": documentIndex, "events": true]
    if !documentURLs[documentIndex].isEmpty { e["url"] = documentURLs[documentIndex] }
    emitters["route"]?("route", e)
  }
  func reload() { calls.append("reload") }
  func haptic(_ kind: String) { calls.append("haptic \(kind)") }
  /// body-markup ops as JS sent them (`__test.bodyOps()`), and the host to answer with a frame's message
  var bodyOps: [String] = []
  weak var bodyHost: NNWebHost?
  func bodyMarkup(_ json: String, host: NNWebHost) { bodyOps.append(json); bodyHost = host }
  func writeClipboard(_ text: String) { clipboard = text }
  func readClipboard(_ done: @escaping (String?) -> Void) { done(clipboard) }
  func share(_ items: [String: String], files: [URL], _ done: @escaping (String?) -> Void) {
    // a file: "<its place below Caches/nn-share>:<its bytes>" (web/share.js' files, NNShareFiles)
    let shared = files.map { f in "file=\(f.deletingLastPathComponent().lastPathComponent)/\(f.lastPathComponent):\(String(decoding: (try? Data(contentsOf: f)) ?? Data(), as: UTF8.self))" }
    calls.append((["share"] + items.keys.sorted().map { "\($0)=\(items[$0]!)" } + shared).joined(separator: " "))
    done(items["text"] == "cancel" ? "AbortError" : nil)
  }

  /// alert/confirm/prompt: recorded; "answered" after `dialogMs` of spinning the run loop (the user reading it, while
  /// timers and requests come due) with the next queued answer (a string = OK with that text, null = Cancel; "" when
  /// none is queued).
  private var dialogAnswers: [String?] = []
  private var dialogLog: [String] = []
  private var dialogMs = 0.0
  func dialog(_ kind: String, message: String, defaultValue: String) -> String? {
    dialogLog.append("\(kind)|\(message)|\(defaultValue)")
    let end = Date(timeIntervalSinceNow: dialogMs / 1000)
    while Date() < end { RunLoop.main.run(mode: .default, before: min(end, Date(timeIntervalSinceNow: 0.002))) }
    return dialogAnswers.isEmpty ? "" : dialogAnswers.removeFirst()
  }

  /// window.Image: the picture's pixel size from the test server's file (ImageIO), as the app's image loader answers.
  func imageSize(_ src: String, _ done: @escaping (CGSize?) -> Void) {
    guard let url = URL(string: src, relativeTo: origin)?.absoluteURL else { return done(nil) }
    URLSession.shared.dataTask(with: url) { data, _, _ in
      let p = data.flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }.flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? [CFString: Any] }
      let size = (p?[kCGImagePropertyPixelWidth] as? CGFloat).flatMap { w in (p?[kCGImagePropertyPixelHeight] as? CGFloat).map { CGSize(width: w, height: $0) } }
      DispatchQueue.main.async { done(size) }
    }.resume()
  }

  func installTestAPI(_ ctx: JSContext) {
    self.ctx = ctx
    newGuard()
    let object = JSValue(newObjectIn: ctx)!
    let parse = { (json: String) in (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:] }
    let emit: @convention(block) (String, String) -> Void = { [unowned self] kind, json in emitters[kind]?(kind, parse(json)) }
    let setEnv: @convention(block) (String) -> Void = { [unowned self] json in env.merge(parse(json)) { $1 } }
    let getCalls: @convention(block) () -> [String] = { [unowned self] in calls }
    let setDepth: @convention(block) (Int) -> Void = { [unowned self] n in historyLength = n }
    let answerDialogs: @convention(block) (String, Double) -> Void = { [unowned self] json, ms in
      dialogAnswers = ((try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [Any] ?? []).map { $0 as? String }
      dialogMs = ms
    }
    let dialogs: @convention(block) () -> [String] = { [unowned self] in defer { dialogLog = [] }; return dialogLog }
    // a file in Caches (what the camera module hands out) and a symlink there to /etc/hosts: [file URL, link URL]
    let cacheFiles: @convention(block) () -> [String] = {
      let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      let dir = caches.appendingPathComponent("nn-camera/nn-web-test-\(getpid())"), other = caches.appendingPathComponent("nn-web-test-\(getpid())")
      for d in [dir, other] { try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
      let file = dir.appendingPathComponent("photo.jpg"), link = dir.appendingPathComponent("hosts.txt"), cached = other.appendingPathComponent("Cache.db")
      try? Data("cached photo".utf8).write(to: file)
      try? Data("cached responses".utf8).write(to: cached)
      try? FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: "/etc/hosts")
      atexit {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        for d in ["nn-camera/nn-web-test-\(getpid())", "nn-web-test-\(getpid())"] { try? FileManager.default.removeItem(at: caches.appendingPathComponent(d)) }
      }
      return [file.absoluteString, link.absoluteString, cached.absoluteString]
    }
    let newDocument: @convention(block) () -> Void = { [unowned self] in
      listenerPages = [[], []]; navigateLog = []; documentURLs = [""]; documentIndex = 0; newGuard()
    }
    let pushPage: @convention(block) () -> Void = { [unowned self] in listenerPages.append([]) }
    let uiBack: @convention(block) (Bool) -> Void = { [unowned self] swipe in
      if swipe, navigateGuard.swipeBegins(), !listenerPages.last!.isEmpty { return }
      if !navigateGuard.traversal(listeners: listenerPages.last!, delta: -1, user: true, url: "/", go: { [weak self] in self?.back() }) { back() }
    }
    let tap: @convention(block) () -> Void = { [unowned self] in navigateGuard.userActivated(lift: true) }
    let drag: @convention(block) () -> Void = { [unowned self] in navigateGuard.userActivated(lift: true, drag: true) }
    let depth: @convention(block) () -> Int = { [unowned self] in listenerPages.count }
    let log: @convention(block) () -> [String] = { [unowned self] in navigateLog }
    // body-markup.js: the ops sent so far (taken), and a message a frame of native's page posts (`__nnBodyMessage`)
    let bodyOpsTaken: @convention(block) () -> [String] = { [unowned self] in defer { bodyOps = [] }; return bodyOps }
    let bodyMessage: @convention(block) (String, String) -> Void = { [unowned self] json, origin in bodyHost?.call("__nnBodyMessage", [json, origin]) }
    for (k, f) in ["emit": emit, "setEnv": setEnv, "calls": getCalls, "setDepth": setDepth, "answerDialogs": answerDialogs,
                   "dialogs": dialogs, "cacheFiles": cacheFiles, "newDocument": newDocument, "uiBack": uiBack, "tap": tap,
                   "lift": tap, "drag": drag, "depth": depth, "navigateLog": log, "pushPage": pushPage, "bodyOps": bodyOpsTaken, "bodyMessage": bodyMessage] as [String: Any] {
      object.setObject(f, forKeyedSubscript: k as NSString)
    }
    ctx.setObject(object, forKeyedSubscript: "__webTest" as NSString)
  }
}

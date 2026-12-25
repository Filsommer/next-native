// Natives behind the islands' web APIs (src/runtime/web): the `__nnWeb` object of one JSContext. Foundation and
// JavaScriptCore only (the files in this directory also build into the macOS JSC test harness); UIKit lives behind
// NNWebPlatform (iOS/NNWebPlatformIOS.swift).
//
// Threads: JS runs on the main thread, except that at launch the bundle evaluates on a background thread while holding
// the context's lock. Natives called then never wait for main (main may be waiting for that lock): side effects hop to
// main asynchronously, and calls from native into JS queue until JS reports `ready()` from its first timer, which the
// engine only fires on main once evaluation is over.

import CommonCrypto
import Foundation
import JavaScriptCore
import Security

/// What the web APIs need from the app around them: the iOS shell, or a test harness.
protocol NNWebPlatform: AnyObject {
    /// The app's server ("http://localhost:3000"): `location.origin`, the base of relative fetch URLs. Any thread.
    var origin: URL? { get }
    /// `navigator`: userAgent, platform, languages, hardwareConcurrency. Any thread.
    func navigatorInfo() -> [String: Any]
    /// matchMedia / innerWidth: width, height (viewport, CSS px), dark, canHover, reduceMotion, contrastMore, reduceTransparency, scale,
    /// screenWidth, screenHeight. Any thread (off main: what the platform last read on main; may be empty). The rest of
    /// the protocol is main thread only.
    func environment() -> [String: Any]
    /// Starts reporting "env" | "network" | "lifecycle" | "route" | "scroll" changes through `emit`; "env" reports the
    /// current environment right away.
    func observe(_ kind: String, emit: @escaping (String, [String: Any]) -> Void)
    /// Stops reporting "scroll" (web/window.js: its last scroll/scrollend listener went).
    func unobserve(_ kind: String)
    /// In-app navigation to a path (`/x?y#z`): push, or replace the current screen.
    func navigate(_ path: String, replace: Bool)
    func back()
    /// A same-document navigation location.js made (`kind` "link": location.hash; "state": pushState/replaceState): the
    /// top page's history entry, the fragment's scroll and `:target` (NNRouter.sameDocument); JS changed its own history.
    func sameDocument(_ url: String, kind: String, replace: Bool)
    /// history.go(delta): `delta` entries through the pages' same-document entries (NNRouter.traverse).
    func traverse(_ delta: Int)
    /// web/navigation.js: a `navigate` listener added (to the entry on top) or removed; the listeners' answer to the
    /// traversal native held for them (NNRouter.guardTraversal).
    func navigateListen(_ token: Int, on: Bool)
    func navigateDone(_ go: Bool)
    /// Reloads the current screen's server payload.
    func reload()
    /// The history's entries but the top page's same-document ones (location.js counts those).
    var historyLength: Int { get }
    /// navigator.vibrate's impacts, next-native/haptics: a `--native-haptic` kind (light, success…; DOM/NNHaptics).
    func haptic(_ kind: String)
    /// Elements a script built into <body> (src/runtime/web/body-markup.js: DataDome's challenge box): `json` {ops,
    /// shown} for the page that shows them over the screen (iOS/NNBodyMarkup); a message its frames post goes back as
    /// `host.call("__nnBodyMessage", [json, origin])`.
    func bodyMarkup(_ json: String, host: NNWebHost)
    func writeClipboard(_ text: String)
    func readClipboard(_ done: @escaping (String?) -> Void)
    /// The share sheet with title / text / url and `files` (NNShareFiles' staged copies, named by File.name; a download
    /// link's `file` item instead: document-lite's <a download>). `done(nil)` when shared, else a DOMException name
    /// ("AbortError").
    func share(_ items: [String: String], files: [URL], _ done: @escaping (String?) -> Void)
    /// `alert` | `confirm` | `prompt` | `buttons` (next-native/alert: the pressed button's index): shows the native dialog and returns once it was answered, as browsers block
    /// the page's JS: "" for alert's button and confirm's OK, the text for prompt's OK, nil for Cancel. Called inside
    /// the engine's modal state (every other call into JS waits until it returns).
    func dialog(_ kind: String, message: String, defaultValue: String) -> String?
    /// next-themes' theme on <html> (the shim): the theme's class (`attribute` "class") or attribute value.
    func setRootTheme(attribute: String, value: String)
    /// screen.orientation.lock(type) / unlock() (""): the DOMException name or nil, and the answer (web/window.js).
    func orientationLock(_ type: String) -> (error: String?, value: String)
    /// window.Image (web/image.js): the natural size in image pixels of the picture at `src` (root-relative: the app's,
    /// as an <img> resolves it), nil when it is no picture or cannot be read. `done` on main.
    func imageSize(_ src: String, _ done: @escaping (CGSize?) -> Void)
    /// The app's headers (X-Next-Native, x-nn-runtime) on a fetch() / WebSocket request to its server (iOS:
    /// NNDeployments.identify; docs/guides/web-and-app.md). Any thread.
    func identify(_ request: inout URLRequest)
    /// Reads a bundled `public/<path>` file when the app has no `serverUrl` (offline `fetch("/docs/agents.md")`).
    func publicDocument(_ path: String) -> (data: Data, contentType: String)?
}

extension NNWebPlatform {
    func setRootTheme(attribute: String, value: String) {}
    func orientationLock(_ type: String) -> (error: String?, value: String) { ("NotSupportedError", "screen.orientation.lock() is not available on this device.") }
    func navigateListen(_ token: Int, on: Bool) {}
    func navigateDone(_ go: Bool) {}
    func imageSize(_ src: String, _ done: @escaping (CGSize?) -> Void) { done(nil) }
    func identify(_ request: inout URLRequest) {}
    func publicDocument(_ path: String) -> (data: Data, contentType: String)? { nil }
}

final class NNWebHost {
    /// The islands engine's host (the latest one installed): where modules' events go (NNModuleEvents).
    static weak var current: NNWebHost?
    /// The web island pages' side (NNWebIslands sets them): native JS's window events (src/runtime/window-events.js) and
    /// localStorage writes, as JSON ({key, value}, key null: clear()).
    static var windowEvent: ((String) -> Void)?
    static var localStorageWritten: ((_ key: String?, _ json: String) -> Void)?
    /// sessionStorage writes (key nil: clear()): the pages get the change (NNWebIslands.sendSession; edge-logged-in).
    static var sessionStorageWritten: ((_ key: String?) -> Void)?
    let platform: NNWebPlatform
    private let callJS: (String, NNJSArguments) -> Void
    private let localStorage: NNWebStorage
    /// IndexedDB's SQLite file (NNWebIndexedDB), opened on the first request.
    private let indexedDBFile: URL
    private lazy var fetcher = NNWebFetch(host: self)
    private var sockets: NNWebSockets? // WebSocket (NNWebSockets), made by the first one
    private lazy var zlib = NNWebZlib() // Compression / DecompressionStream (NNWebZlib), made by the first one
    private lazy var frames = NNWebFrames { [weak self] timestamp in self?.call("__nnWebFrame", [timestamp]) }
    #if NN_EXPERIMENTAL_JS_WORKER
    var frameClock: NNWebFrames { frames }
    #endif
    private var observing: Set<String> = []
    /// JS can be called from main: the context was created there, or JS said `ready()`.
    private var ready = Thread.isMainThread
    private var queued: [() -> Void] = []

    /// Runs a modal dialog with every other call into JS held until it returns (the engine's `runModal`).
    private let runModal: (() -> String?) -> String?

    /// `call(name, args)` calls a global JS function on the main thread (a no-op once the engine is gone);
    /// `runModal(body)` runs `body` (a dialog waiting for its answer) while the engine holds every other call into JS.
    init(context: JSContext, platform: NNWebPlatform, storageDirectory: URL, call: @escaping (String, NNJSArguments) -> Void,
         runModal: @escaping (() -> String?) -> String? = { $0() }) {
        self.platform = platform
        self.callJS = call
        self.runModal = runModal
        localStorage = NNWebStorage.shared(at: storageDirectory.appendingPathComponent("local-storage.json"))
        indexedDBFile = storageDirectory.appendingPathComponent("indexeddb.sqlite")
        install(into: context)
    }

    deinit {
        fetcher.invalidate()
        sockets?.invalidate()
        frames.invalidate()
    }

    /// A request, an animation frame or a call into JS is outstanding (test harnesses drain until idle).
    var isBusy: Bool { fetcher.isBusy || sockets?.isBusy == true || frames.isRequested || pendingCalls > 0 || pendingImages > 0 }
    private var pendingCalls = 0
    private var pendingImages = 0

    /// `navigator.userAgent`, also sent by fetch.
    private(set) lazy var userAgent = platform.navigatorInfo()["userAgent"] as? String

    /// Main thread. Evaluate native arguments when delivering the call. Leave typed arrays to the VM.
    func call(_ name: String, _ args: @autoclosure @escaping () -> [Any]) {
        enqueue(name) { .values(args()) }
    }

    #if NN_EXPERIMENTAL_JS_WORKER
    func deliverRead(_ id: Int, _ pending: NNReadChunk) {
        enqueue("__nnWebFetchData") { .pendingRead(id, pending) }
    }
    #endif

    func call(_ name: String, bytes: Data, arguments: @escaping (JSValue) -> [Any]) {
        enqueue(name) { .bytes(bytes, arguments) }
    }

    /// From native code the call runs from a run-loop block, in order: these notifications (responses, events, settled
    /// promises) often come from blocks on the main dispatch queue, and JS must not run inside a drain of it, where a
    /// dialog (alert()) could not close (UIKit's alert needs the main queue; libdispatch does not drain it
    /// re-entrantly). Made from inside JS (a native that JS called reports back), it stays synchronous.
    private func enqueue(_ name: String, _ args: @escaping () -> NNJSArguments) {
        guard ready else { return queued.append { [weak self] in self?.callJS(name, args()) } }
        if JSContext.current() != nil { return callJS(name, args()) }
        pendingCalls += 1
        let main = CFRunLoopGetMain()
        CFRunLoopPerformBlock(main, CFRunLoopMode.commonModes.rawValue) { [weak self] in
            guard let self else { return }
            pendingCalls -= 1
            callJS(name, args())
        }
        CFRunLoopWakeUp(main)
    }

    /// A web island page's localStorage write (src/runtime/webview/window-events.js {key, oldValue, newValue}, key null:
    /// clear()): native's store takes it, and native JS gets its `storage` event.
    func pageWroteStorage(_ body: [String: Any]) {
        let key = body["key"] as? String, value = body["newValue"] as? String
        if let key { localStorage.set(key, value) } else { localStorage.clear() }
        call("__nnWebEvent", ["storage", Self.json(["key": key ?? NSNull(), "oldValue": body["oldValue"] ?? NSNull(), "newValue": value ?? NSNull()])])
    }

    private static func json(_ object: [String: Any]) -> String {
        (try? JSONSerialization.data(withJSONObject: object)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    private func webSockets() -> NNWebSockets {
        if let sockets { return sockets }
        let made = NNWebSockets(host: self)
        sockets = made
        return made
    }

    private func storage(_ name: String) -> NNWebStorage { name == "session" ? NNWebStorage.session : localStorage }

    private func install(into context: JSContext) {
        let web = JSValue(newObjectIn: context)!
        func add(_ name: String, _ block: Any) { web.setObject(block, forKeyedSubscript: name as NSString) }

        // encoding, crypto
        add("utf8Encode", { (string: String) -> JSValue in
            var string = string
            return string.withUTF8 { NNJSBytes.uint8Array(UnsafeRawBufferPointer($0), in: JSContext.current()) }
        } as @convention(block) (String) -> JSValue)
        add("utf8Decode", { (value: JSValue, fatal: Bool, ignoreBOM: Bool) -> JSValue in
            let context = JSContext.current()!
            let text: String? = NNJSBytes.withBytes(value) { raw -> String? in
                var bytes = UnsafeBufferPointer(start: raw.baseAddress?.assumingMemoryBound(to: UInt8.self), count: raw.count)
                if !ignoreBOM, bytes.starts(with: [0xEF, 0xBB, 0xBF]) { bytes = UnsafeBufferPointer(rebasing: bytes.dropFirst(3)) }
                // invalid sequences become U+FFFD per maximal subpart, as the Encoding Standard asks; fatal: nil
                if fatal, transcode(bytes.makeIterator(), from: UTF8.self, to: UTF16.self, stoppingOnError: true, into: { _ in }) { return nil }
                return String(decoding: bytes, as: UTF8.self)
            } ?? ""
            return text.map { JSValue(object: $0, in: context) } ?? JSValue(nullIn: context)
        } as @convention(block) (JSValue, Bool, Bool) -> JSValue)
        add("randomBytes", { (value: JSValue) in
            NNJSBytes.withMutableBytes(value) { bytes in
                guard let base = bytes.baseAddress, !bytes.isEmpty else { return }
                arc4random_buf(base, bytes.count) // (the system's CSPRNG; cannot fail, where SecRandomCopyBytes' failure left zeros)
            }
        } as @convention(block) (JSValue) -> Void)
        add("randomUUID", { UUID().uuidString.lowercased() } as @convention(block) () -> String)
        add("digest", { (algorithm: String, value: JSValue) -> JSValue in
            let digest = NNJSBytes.withBytes(value) { Self.digest(algorithm, $0) } ?? []
            return digest.withUnsafeBytes { NNJSBytes.uint8Array($0, in: JSContext.current()) }
        } as @convention(block) (String, JSValue) -> JSValue)
        // CompressionStream / DecompressionStream (web/compression.js): zlib streams by id (NNWebZlib)
        add("zlib", { [weak self] (id: Int, kind: String, bytes: JSValue, end: Bool) -> JSValue in
            self?.zlib.call(id, kind, bytes, end) ?? JSValue(undefinedIn: JSContext.current())
        } as @convention(block) (Int, String, JSValue, Bool) -> JSValue)
        // a picked file's / recorded clip's bytes (form-data.js nativeFile, media-recorder.js): only copies in
        // Caches/nn-files (Forms/NNFileControl) and clips in Caches/nn-rec (NNRecorder)
        add("readFile", { (path: String) -> JSValue in
            let data = NNBlobURLs.readable(path).flatMap { try? Data(contentsOf: $0) }
            return NNJSBytes.uint8Array(data ?? Data(), in: JSContext.current())
        } as @convention(block) (String) -> JSValue)

        // object URLs (web/file-reader.js): a picked file's / clip's path, or a Blob's bytes and type
        add("blobURL", { (url: String, path: String, bytes: JSValue, type: JSValue) in
            NNBlobURLs.register(url, path: path, bytes: path.isEmpty ? NNJSBytes.withBytes(bytes) { Data($0) } ?? Data() : Data(),
                                type: type.isString ? type.toString() : "")
        } as @convention(block) (String, String, JSValue, JSValue) -> Void)
        add("revokeBlobURL", { (url: String) in NNBlobURLs.revoke(url) } as @convention(block) (String) -> Void)

        // storage: localStorage persists per app; sessionStorage lives as long as the app process (NNWebStorage.session)
        // storageLoad: an object (runtime JS from before storageEntries, adopted over the air, reads it); storageEntries:
        // [[key, value], …] in order (storage.js prefers it)
        add("storageLoad", { [weak self] (name: String) -> String in self?.storage(name).load(pairs: false) ?? "" } as @convention(block) (String) -> String)
        add("storageEntries", { [weak self] (name: String) -> String in self?.storage(name).load(pairs: true) ?? "" } as @convention(block) (String) -> String)
        add("storageSet", { [weak self] (name: String, key: String, value: JSValue) in
            let value = value.isNull ? nil : value.toString()
            self?.storage(name).set(key, value)
            if name != "session" { Self.localStorageWritten?(key, Self.json(["key": key, "value": value ?? NSNull()])) } else { Self.sessionStorageWritten?(key) }
        } as @convention(block) (String, String, JSValue) -> Void)
        add("storageClear", { [weak self] (name: String) in
            self?.storage(name).clear()
            if name != "session" { Self.localStorageWritten?(nil, #"{"key":null,"value":null}"#) } else { Self.sessionStorageWritten?(nil) }
        } as @convention(block) (String) -> Void)
        add("windowEvent", { (json: String) in Self.windowEvent?(json) } as @convention(block) (String) -> Void)
        // IndexedDB (web/indexeddb.js): SQL batches against the app's one SQLite file
        add("idbExec", { [weak self] (batch: String) -> String in
            guard let self else { return "{\"error\":\"closed\"}" }
            return NNWebIndexedDB.shared(at: indexedDBFile).exec(batch)
        } as @convention(block) (String) -> String)
        // the Origin Private File System (web/opfs.js): file operations under <storage>/opfs (NNWebFileSystem)
        add("opfs", { [storage = indexedDBFile.deletingLastPathComponent()] (op: String, path: String, path2: String, number: Double, bytes: JSValue) -> JSValue in
            NNWebFileSystem.call(storage, op, path, path2, number, bytes)
        } as @convention(block) (String, String, String, Double, JSValue) -> JSValue)

        // fetch
        add("fetch", { [weak self] (id: Int, method: String, url: String, headers: JSValue, body: JSValue, options: String) in
            let pairs = headers.toArray() as? [String] ?? []
            let data = body.isNull || body.isUndefined ? nil : NNJSBytes.withBytes(body) { Data($0) }
            let opts = (try? JSONSerialization.jsonObject(with: Data(options.utf8))) as? [String: Any] ?? [:]
            Self.onMain { self?.fetcher.start(id: id, method: method, url: url, headers: pairs, body: data, options: opts) }
        } as @convention(block) (Int, String, String, JSValue, JSValue, String) -> Void)
        add("fetchRead", { [weak self] (id: Int, all: Bool) in Self.onMain { self?.fetcher.read(id: id, all: all) } } as @convention(block) (Int, Bool) -> Void)
        add("fetchAbort", { [weak self] (id: Int) in Self.onMain { self?.fetcher.abort(id: id) } } as @convention(block) (Int) -> Void)
        // the runtime's own requests through a page script's window.fetch (NNPageFetch)
        add("pageFetch", { [weak self] (wrapped: Bool) in Self.onMain { NNPageFetch.host = wrapped ? self : nil } } as @convention(block) (Bool) -> Void)
        add("pageRequest", { (id: Int, headers: JSValue) in
            let pairs = headers.isNull || headers.isUndefined ? nil : headers.toArray() as? [String]
            Self.onMain { NNPageFetch.captured(id, pairs) }
        } as @convention(block) (Int, JSValue) -> Void)
        // WebSocket (web/websocket.js)
        add("wsOpen", { [weak self] (id: Int, url: String, protocols: String, origin: String) in
            Self.onMain { self?.webSockets().open(id: id, url: url, protocols: protocols, origin: origin) }
        } as @convention(block) (Int, String, String, String) -> Void)
        add("wsSend", { [weak self] (id: Int, data: JSValue) in
            let text = data.isString ? data.toString() : nil
            let bytes = text == nil ? NNJSBytes.withBytes(data) { Data($0) } : nil
            Self.onMain { self?.webSockets().send(id: id, text: text, bytes: bytes) }
        } as @convention(block) (Int, JSValue) -> Void)
        add("wsClose", { [weak self] (id: Int, code: Int, reason: String) in
            Self.onMain { self?.webSockets().close(id: id, code: code, reason: reason) }
        } as @convention(block) (Int, Int, String) -> Void)

        // platform; values read while the bundle evaluates off main are provisional (JS refreshes them when ready)
        add("ready", { [weak self] in Self.onMain { self?.becomeReady() } } as @convention(block) () -> Void)
        add("origin", { [weak self] () -> String in self?.origin.map(Self.serializeOrigin) ?? "" } as @convention(block) () -> String)
        add("navigatorInfo", { [weak self] () -> String in Self.json(self?.platform.navigatorInfo() ?? [:]) } as @convention(block) () -> String)
        add("env", { [weak self] () -> String in self?.environmentJSON() ?? "{}" } as @convention(block) () -> String) // off main: the platform's snapshot
        add("historyLength", { [weak self] () -> Int in NNBridgeThread.read { self?.platform.historyLength ?? 1 } ?? 1 } as @convention(block) () -> Int)
        add("observe", { [weak self] (kind: String) in Self.onMain { self?.observe(kind) } } as @convention(block) (String) -> Void)
        add("unobserve", { [weak self] (kind: String) in Self.onMain { self?.unobserve(kind) } } as @convention(block) (String) -> Void)
        add("requestFrame", { [weak self] in Self.onMain { self?.frames.request() } } as @convention(block) () -> Void)
        add("navigate", { [weak self] (path: String, replace: Bool) in Self.onMain { self?.platform.navigate(path, replace: replace) } } as @convention(block) (String, Bool) -> Void)
        add("back", { [weak self] in Self.onMain { self?.platform.back() } } as @convention(block) () -> Void)
        add("sameDocument", { [weak self] (url: String, kind: String, replace: Bool) in Self.onMain { self?.platform.sameDocument(url, kind: kind, replace: replace) } } as @convention(block) (String, String, Bool) -> Void)
        add("traverse", { [weak self] (delta: Int) in Self.onMain { self?.platform.traverse(delta) } } as @convention(block) (Int) -> Void)
        add("navigateListen", { [weak self] (token: Int, on: Bool) in Self.onMain { self?.platform.navigateListen(token, on: on) } } as @convention(block) (Int, Bool) -> Void)
        add("navigateDone", { [weak self] (go: Bool) in Self.onMain { self?.platform.navigateDone(go) } } as @convention(block) (Bool) -> Void)
        add("reload", { [weak self] in Self.onMain { self?.platform.reload() } } as @convention(block) () -> Void)
        // document.cookie (document.js): the app server's cookies in the shared store the RSC requests and fetch() use;
        // HttpOnly ones stay hidden, as in a browser
        add("cookies", { [weak self] () -> String in
            guard let origin = self?.origin else { return "" }
            return NNScriptCookies.visible(origin: origin)
        } as @convention(block) () -> String)
        add("setCookie", { [weak self] (cookie: String) in
            guard let origin = self?.origin else { return }
            NNScriptCookies.set(cookie, origin: origin) // RFC 6265's checks for a script's cookie (domain, Secure, prefixes)
        } as @convention(block) (String) -> Void)
        // next-themes (shims/next-themes.js) and `document.documentElement` (web/document.js): the theme class or attribute
        // on <html>, for every screen's styles
        add("setRootTheme", { [weak self] (attribute: String, value: String) in
            Self.onMain { self?.platform.setRootTheme(attribute: attribute, value: value) }
        } as @convention(block) (String, String) -> Void)
        add("orientationLock", { [weak self] (type: String, callback: Int) in
            Self.onMain {
                guard let self else { return }
                let (error, value) = self.platform.orientationLock(type)
                if callback > 0 { self.resolve(callback, error: error, value) }
            }
        } as @convention(block) (String, Int) -> Void)
        add("imageSize", { [weak self] (src: String, callback: Int) in
            Self.onMain {
                guard let self else { return }
                self.pendingImages += 1
                self.platform.imageSize(src) { [weak self] size in
                    guard let self else { return }
                    self.pendingImages -= 1
                    if let size, size.width > 0, size.height > 0 {
                        self.resolve(callback, error: nil, "\(Int(size.width)) \(Int(size.height))")
                    } else {
                        self.resolve(callback, error: "EncodingError", "The source image cannot be decoded.")
                    }
                }
            }
        } as @convention(block) (String, Int) -> Void)
        add("haptic", { [weak self] (kind: String) in Self.onMain { self?.platform.haptic(kind) } } as @convention(block) (String) -> Void)
        add("bodyMarkup", { [weak self] (json: String) in Self.onMain { if let self { self.platform.bodyMarkup(json, host: self) } } } as @convention(block) (String) -> Void)
        add("clipboardWrite", { [weak self] (text: String) in Self.onMain { self?.platform.writeClipboard(text) } } as @convention(block) (String) -> Void)
        add("clipboardRead", { [weak self] (callback: Int) in
            Self.onMain { self?.platform.readClipboard { text in self?.resolve(callback, error: text == nil ? "NotAllowedError" : nil, text ?? "Read permission denied.") } }
        } as @convention(block) (Int) -> Void)
        add("share", { [weak self] (json: String, callback: Int) in
            let object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
            let items = object.compactMapValues { $0 as? String }
            // navigator.share's files (web/share.js): each object URL's file, staged under its File.name (here: off main)
            let sources = (object["files"] as? [[String: Any]] ?? []).map { f in (NNBlobURLs.file(f["url"] as? String ?? ""), f["name"] as? String ?? "") }
            let files = sources.contains { $0.0 == nil } ? nil : NNShareFiles.stage(sources.map { ($0.0!, $0.1) })
            guard let files else { return Self.onMain { self?.resolve(callback, error: "AbortError", "Share failed.") } }
            Self.onMain { self?.platform.share(items, files: files) { error in self?.resolve(callback, error: error, error.map { "Share \($0 == "AbortError" ? "canceled" : "failed")." }) } }
        } as @convention(block) (String, Int) -> Void)

        // alert/confirm/prompt (window.js): block until answered, like the browser's dialogs. While the bundle evaluates
        // on the launch thread nothing may wait for main: the dialog then shows without blocking (confirm: false,
        // prompt: null).
        add("dialog", { [weak self] (kind: String, message: String, value: String) -> JSValue in
            let context = JSContext.current()!
            guard let self else { return JSValue(undefinedIn: context) }
            let answer: String?
            let show = { self.runModal { self.platform.dialog(kind, message: message, defaultValue: value) } }
            if let result = NNBridgeThread.read(show) {
                answer = result
            } else {
                let platform = platform
                NNBridgeThread.onMain { _ = platform.dialog(kind, message: message, defaultValue: value) }
                answer = nil
            }
            switch kind {
            case "confirm": return JSValue(bool: answer != nil, in: context)
            case "prompt", "buttons": return answer.map { JSValue(object: $0, in: context) } ?? JSValue(nullIn: context)
            default: return JSValue(undefinedIn: context)
            }
        } as @convention(block) (String, String, String) -> JSValue)

        context.setObject(web, forKeyedSubscript: "__nnWeb" as NSString)
    }

    private func observe(_ kind: String) {
        guard observing.insert(kind).inserted else { return }
        platform.observe(kind) { [weak self] kind, value in
            #if NN_EXPERIMENTAL_JS_WORKER
            // Only the scroll hint has no geometry or other event data.
            if kind == "layout", value.count == 1, value["scroll"] as? Bool == true {
                self?.enqueue("__nnWebEvent") { .scrollLayout(Self.json(value)) }
                return
            }
            #endif
            self?.call("__nnWebEvent", [kind, Self.json(value)])
        }
    }

    private func unobserve(_ kind: String) {
        guard observing.remove(kind) != nil else { return }
        platform.unobserve(kind)
    }

    private func resolve(_ callback: Int, error: String?, _ value: Any?) {
        call("__nnWebResolve", [callback, error ?? NSNull(), value ?? NSNull()])
    }

    // The launch thread reads the platform snapshot. A running worker
    // must read the live origin and viewport after preceding UI changes.
    private var origin: URL? {
        #if NN_EXPERIMENTAL_JS_WORKER
        if let worker = NNJSChannel.current { return worker.read { self.platform.origin } ?? nil }
        #endif
        return platform.origin
    }

    private func environmentJSON() -> String {
        #if NN_EXPERIMENTAL_JS_WORKER
        if let worker = NNJSChannel.current { return worker.read { Self.json(self.platform.environment()) } ?? "{}" }
        #endif
        return Self.json(platform.environment())
    }

    private func becomeReady() {
        guard !ready else { return }
        ready = true
        let calls = queued
        queued = []
        calls.forEach { $0() }
    }

    /// Runs `body` on the main thread: now, or later when called from the launch thread (never waiting for main).
    private static func onMain(_ body: @escaping () -> Void) { NNBridgeThread.onMain(body) }

    static func json(_ value: Any) -> String {
        (try? JSONSerialization.data(withJSONObject: value)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }

    static func serializeOrigin(_ url: URL) -> String {
        guard let scheme = url.scheme, let host = url.host else { return "" }
        return "\(scheme)://\(host)" + (url.port.map { ":\($0)" } ?? "")
    }

    private static func digest(_ algorithm: String, _ bytes: UnsafeRawBufferPointer) -> [UInt8] {
        let n = CC_LONG(bytes.count)
        switch algorithm {
        case "SHA-1": var out = [UInt8](repeating: 0, count: Int(CC_SHA1_DIGEST_LENGTH)); CC_SHA1(bytes.baseAddress, n, &out); return out
        case "SHA-384": var out = [UInt8](repeating: 0, count: Int(CC_SHA384_DIGEST_LENGTH)); CC_SHA384(bytes.baseAddress, n, &out); return out
        case "SHA-512": var out = [UInt8](repeating: 0, count: Int(CC_SHA512_DIGEST_LENGTH)); CC_SHA512(bytes.baseAddress, n, &out); return out
        default: var out = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH)); CC_SHA256(bytes.baseAddress, n, &out); return out
        }
    }
}

/// Native call arguments. Only a binary payload needs the destination context.
enum NNJSArguments {
    case values([Any])
    case bytes(Data, (JSValue) -> [Any])
    #if NN_EXPERIMENTAL_JS_WORKER
    case event([Any], post: Bool, NNJSChannel.MainScope)
    case scrollLayout(String)
    case pendingRead(Int, NNReadChunk)
    #endif

    /// Resolve inside the modal gate on the thread that owns the VM. Creating a typed array
    /// on a network callback can otherwise take the VM lock while JS waits for a UI read.
    func resolve(in context: JSContext) -> [Any] {
        switch self {
        case .values(let values): return values
        #if NN_EXPERIMENTAL_JS_WORKER
        case .event(let values, _, _): return values
        case .scrollLayout(let json): return ["layout", json]
        case .pendingRead(let id, let pending):
            return [id, NNJSBytes.uint8Array(pending.take(), in: context), false, NSNull()]
        #endif
        case .bytes(let data, let arguments): return arguments(NNJSBytes.uint8Array(data, in: context))
        }
    }
}

/// Typed-array bytes across the bridge through JavaScriptCore's C API (the Objective-C API has no ArrayBuffer support).
enum NNJSBytes {
    /// The bytes of a typed array (JS passes Uint8Array views), valid only inside `body`; nil for anything else.
    static func withBytes<T>(_ value: JSValue, _ body: (UnsafeRawBufferPointer) -> T) -> T? {
        withMutableBytes(value) { body(UnsafeRawBufferPointer($0)) }
    }

    static func withMutableBytes<T>(_ value: JSValue, _ body: (UnsafeMutableRawBufferPointer) -> T) -> T? {
        let ctx = value.context.jsGlobalContextRef
        guard JSValueGetTypedArrayType(ctx, value.jsValueRef, nil) != kJSTypedArrayTypeNone,
              let object = JSValueToObject(ctx, value.jsValueRef, nil) else { return nil }
        // the pointer is the start of the view's ArrayBuffer
        let start = JSObjectGetTypedArrayBytesPtr(ctx, object, nil).map { $0 + JSObjectGetTypedArrayByteOffset(ctx, object, nil) }
        return body(UnsafeMutableRawBufferPointer(start: start, count: JSObjectGetTypedArrayByteLength(ctx, object, nil)))
    }

    /// A new Uint8Array holding a copy of `bytes`.
    static func uint8Array(_ bytes: UnsafeRawBufferPointer, in context: JSContext) -> JSValue {
        let ctx = context.jsGlobalContextRef
        let object = JSObjectMakeTypedArray(ctx, kJSTypedArrayTypeUint8Array, bytes.count, nil)!
        if let base = bytes.baseAddress, !bytes.isEmpty, let target = JSObjectGetTypedArrayBytesPtr(ctx, object, nil) {
            target.copyMemory(from: base, byteCount: bytes.count)
        }
        return JSValue(jsValueRef: object, in: context)
    }

    static func uint8Array(_ data: Data, in context: JSContext) -> JSValue {
        data.withUnsafeBytes { uint8Array($0, in: context) }
    }
}

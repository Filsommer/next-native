// The iOS side of the islands' web APIs: viewport and preferences for matchMedia (computed like
// NNScreenController's style environment), app lifecycle → focus/blur/visibilitychange/pagehide/pageshow,
// NWPathMonitor → online/offline, the navigation stack → location/history, UIPasteboard, UIActivityViewController.
// Observers start when JS first needs them (`observe`).

import Network
import ObjectiveC
import UIKit

extension NNWebHost {
    private static var key = 0
    /// Application Support/next-native (localStorage, IndexedDB, OPFS; OTA deployments) stays out of iCloud and computer
    /// backups, as Android's shell (android:allowBackup="false", dataExtractionRules excluding everything): a page's
    /// tokens are not copied off the device, a restored phone starts signed out as a new browser profile does
    /// (sec-runtime-native, review-2). Once per launch; the flag is on the folder, so files written later are covered.
    private static let excludeFromBackup: Void = {
        var dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("next-native")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
    }()
    private static let flushStorageOnBackground = NotificationCenter.default.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in NNWebStorage.flushAll() }

    /// Installs `__nnWeb` into a new islands engine, before its bundle evaluates (any thread). The host lives as long
    /// as the engine's context.
    static func install(on engine: NNJSEngine) {
        _ = flushStorageOnBackground
        var directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("next-native")
        _ = excludeFromBackup
        #if DEBUG
        directory = NNGo.storageDirectory(directory) // Next Native Go: the open project's own folder
        #endif
        let host = NNWebHost(context: engine.context, platform: NNWebPlatformIOS(), storageDirectory: directory, call: { [weak engine] name, args in
            // Commits in one delivery share a layout just like rAF callbacks. A synchronous
            // geometry read still flushes preceding commits (NNDocument.flushForRead).
            let layout: Bool
            if name == "__nnWebEvent", case .values(let values) = args {
                let kind = values.first as? String
                layout = kind == "layout" || kind == "scroll"
            } else { layout = false }
            if name == "__nnWebFrame" || name == "__nnWebFetchData" || layout {
                NNIslandsRuntime.shared.batched { _ = engine?.call(name, args) }
            } else { _ = engine?.call(name, args) }
        }, runModal: { [weak engine] body in engine.map { $0.runModal(body) } ?? body() })
        objc_setAssociatedObject(engine.context, &key, host, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        #if NN_EXPERIMENTAL_JS_WORKER
        if ProcessInfo.processInfo.arguments.contains("-NNLatestFrame") {
            engine.frameClock = host.frameClock
        }
        #endif
        NNBridgeThread.onMain { [weak host] in current = host } // NNModuleEvents.emit (Modules/NNAppHooks), main's (installed on the launch thread)
        NNGeolocation.install(host: host, context: engine.context) // navigator.geolocation (CoreLocation)
        NNMotion.install(host: host, context: engine.context) // devicemotion / deviceorientation (Core Motion)
        NNContactPicker.install(host: host, context: engine.context) // navigator.contacts (CNContactPickerViewController)
        NNWebAuthn.install(host: host, context: engine.context) // navigator.credentials: passkeys (ASAuthorization)
        NNRecorder.install(host: host, context: engine.context) // getUserMedia({audio}) + MediaRecorder (AVAudioRecorder)
        NNBarcodeDetector.install(host: host, context: engine.context) // BarcodeDetector (Vision, loaded on first use)
        NNWakeLock.install(context: engine.context) // navigator.wakeLock (the idle timer)
    }
}

extension NNRouter {
    /// Posted with the NNPage the navigation stack shows after a push or pop.
    static let didShowPage = Notification.Name("NNRouterDidShowPage")
}

/// Main thread, except `init`, `origin` and `navigatorInfo` (the engine and its bundle may start on the launch thread).
final class NNWebPlatformIOS: NNWebPlatform {
    private var observers: [NSObjectProtocol] = []
    private var probe: NNWebEnvironmentProbe?
    private var network: NWPathMonitor?
    private var lastEnvironment: NSDictionary?
    private var depth = 1

    private var hasBodyMarkup = false
    deinit {
        if hasBodyMarkup { DispatchQueue.main.async { NNBodyMarkup.shared.closeIfDetached() } }
        observers.forEach(NotificationCenter.default.removeObserver)
        network?.cancel()
        probe?.removeFromSuperview()
    }

    /// Off main (the launch thread) the origin main read when the engine started (`snapshotEnvironment`): in dev the
    /// dev server, not the bundle's serverUrl (MAIN: a module's document.cookie / relative fetch() at import used the
    /// latter: the cookie did not read back, the fetch failed; bridge-thread-audit); else the bundle's own serverUrl.
    var origin: URL? { Self.appOrigin }

    /// `origin`, from any thread (NNDeployments.identify).
    static var appOrigin: URL? {
        guard let bundle = NNIslandsRuntime.shared.bundle else { return nil }
        if Thread.isMainThread { return bundle.origin }
        Self.snapshotLock.lock(); defer { Self.snapshotLock.unlock() }
        return Self.snapshotOrigin ?? bundle.manifest.serverUrl.flatMap(URL.init(string:))
    }

    func setRootTheme(attribute: String, value: String) { NNDocument.setRootTheme(attribute: attribute, value: value) }
    func orientationLock(_ type: String) -> (error: String?, value: String) { MainActor.assumeIsolated { NNOrientation.lock(type) } }

    func identify(_ request: inout URLRequest) { NNDeployments.identify(&request) }

    func publicDocument(_ path: String) -> (data: Data, contentType: String)? {
        guard let doc = NNIslandsRuntime.shared.bundle?.publicDocument(path) else { return nil }
        return (doc.data, doc.contentType)
    }

    func imageSize(_ src: String, _ done: @escaping (CGSize?) -> Void) {
        guard let url = NNIslandsRuntime.shared.bundle?.resolveAsset(src) else { return done(nil) }
        NNImageView.naturalSize(of: url, done)
    }

    func navigatorInfo() -> [String: Any] {
        ["userAgent": Self.userAgent, "platform": Self.isPad ? "MacIntel" : "iPhone", "languages": Locale.preferredLanguages,
         "hardwareConcurrency": ProcessInfo.processInfo.activeProcessorCount]
    }

    /// Mobile Safari's user agent plus `NextNative <bundle id>/<version>` (the app, NNRuntime.userAgentToken), so `userAgent()` / UA parsers read Safari on an iPhone (without
    /// `Version/… Safari/`: "WebKit"); on an iPad Safari's desktop one, as iPadOS Safari and WKWebView send (a desktop
    /// Mac: servers answer their desktop pages, `navigator.platform` "MacIntel"). The OS version is the device's (Safari
    /// 26+ freezes it at 18_x). Sent by every request, web islands' too (NNWebKit). Any thread.
    static let userAgent: String = {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let os = "\(v.majorVersion)_\(v.minorVersion)" + (v.patchVersion > 0 ? "_\(v.patchVersion)" : "")
        let version = "Version/\(v.majorVersion).\(v.minorVersion)"
        if isPad { return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) \(version) Safari/605.1.15 NextNative \(NNRuntime.userAgentToken)" }
        return "Mozilla/5.0 (iPhone; CPU iPhone OS \(os) like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) \(version) Mobile/15E148 Safari/604.1 NextNative \(NNRuntime.userAgentToken)"
    }()

    private static let isPad: Bool = {
        if let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return model.hasPrefix("iPad") }
        var system = utsname() // "iPhone18,1", "iPad16,3"
        uname(&system)
        return withUnsafeBytes(of: system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }.hasPrefix("iPad")
    }()

    /// What `environment()` answers off main (the launch thread evaluating the bundle and preloading client modules):
    /// what main read when the engine started (`snapshotEnvironment`, NNIslandsRuntime.startEngine), so a module-level
    /// `const dpr = devicePixelRatio` or a matchMedia read gets the device's values, as on Android (twin-parity JS-16);
    /// before any snapshot, web/window.js's provisional values.
    private static let snapshotLock = NSLock()
    nonisolated(unsafe) private static var snapshot: [String: Any] = [:]
    nonisolated(unsafe) private static var snapshotOrigin: URL?

    /// Main thread.
    static func snapshotEnvironment() {
        let env = NNWebPlatformIOS().environment(), origin = NNIslandsRuntime.shared.bundle?.origin
        snapshotLock.lock(); snapshot = env; snapshotOrigin = origin; snapshotLock.unlock()
    }

    func environment() -> [String: Any] {
        guard Thread.isMainThread else {
            Self.snapshotLock.lock(); defer { Self.snapshotLock.unlock() }
            return Self.snapshot
        }
        let window = Self.window
        let bounds = window?.bounds ?? .zero
        let insets = window?.safeAreaInsets ?? .zero
        let traits = window?.traitCollection ?? UITraitCollection.current
        let screen = window?.windowScene?.screen.bounds.size ?? bounds.size
        var width = Double(bounds.width - insets.left - insets.right), height = Double(bounds.height - insets.top - insets.bottom)
        // the app screen's CSS viewport, as its media queries see it (viewportFit: 'cover': the whole screen; the system
        // tab bar's room on an iPad or the iPhone Duo), so innerWidth/matchMedia agree with the page's CSS
        var keyboard = 0.0
        if let css = MainActor.assumeIsolated({ NNAppShell.router?.screen?.document.env }), css.width > 0 { (width, height, keyboard) = (css.width, css.height, css.keyboard) }
        let pan = MainActor.assumeIsolated { Double(NNAppShell.router?.screen?.visualPan ?? 0) }
        return [
            "device": NNRuntime.device,
            "width": width, "height": height, "keyboard": keyboard, "pan": pan, // window.visualViewport (web/window.js)
            "dark": traits.userInterfaceStyle == .dark, "canHover": false, "gamut": "p3", // UIKit draws Display P3 (media.js color-gamut)
            "reduceMotion": UIAccessibility.isReduceMotionEnabled, "contrastMore": UIAccessibility.isDarkerSystemColorsEnabled,
            "reduceTransparency": UIAccessibility.isReduceTransparencyEnabled,
            "scale": Double(traits.displayScale), "screenWidth": Double(screen.width), "screenHeight": Double(screen.height),
            "angle": MainActor.assumeIsolated { NNOrientation.angle(window?.windowScene) }, // screen.orientation
        ]
    }

    func observe(_ kind: String, emit: @escaping (String, [String: Any]) -> Void) {
        switch kind {
        case "env": observeEnvironment { [weak self] in
            guard let self else { return }
            let env = environment()
            guard lastEnvironment != env as NSDictionary else { return }
            lastEnvironment = env as NSDictionary
            emit(kind, env)
        }
        case "network":
            let monitor = NWPathMonitor()
            monitor.pathUpdateHandler = { emit(kind, ["online": $0.status == .satisfied]) }
            monitor.start(queue: .main)
            network = monitor
        case "layout": // web/observers.js: once per run loop turn after layout passes and scrolls
            // A scroll reports at most 60 times a second, as Safari's rendering updates on a 120 Hz iPhone (its scrolling
            // is not JS's either): an observer's callback and the commit it makes run on this thread, between its frames.
            var pending: DispatchWorkItem?, scrolled = false, last = 0.0
            listen(NNDocument.didLayout) { note in
                // (not per frame of a keyboard drag: NNScreenController posts once when it ends)
                guard !MainActor.assumeIsolated({ NNScreenController.keyboardDragging }) else { return }
                let scroll = note.userInfo?["scroll"] != nil
                scrolled = scrolled || scroll
                if pending != nil, scroll { return }
                pending?.cancel() // (a layout pass: now, whatever waits)
                let item = DispatchWorkItem {
                    pending = nil
                    last = CACurrentMediaTime()
                    defer { scrolled = false }
                    emit(kind, scrolled ? ["scroll": true] : [:])
                }
                pending = item
                let wait = scroll ? last + 1.0 / 60 - CACurrentMediaTime() : 0
                if wait > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: item) } else { DispatchQueue.main.async(execute: item) }
            }
        case "scroll": // web/window.js: the shown page scrolled (at most 60 Hz on 120 Hz displays, as `layout` above) or came to rest ({end: true})
            var pending: DispatchWorkItem?, last = 0.0
            MainActor.assumeIsolated {
                NNScreenController.pageScrolled = { screen, end in
                    guard NNAppShell.router?.pages.last?.screen === screen else { return }
                    if end {
                        pending?.cancel()
                        pending = nil
                        emit(kind, ["end": true])
                        return
                    }
                    guard pending == nil else { return }
                    let item = DispatchWorkItem {
                        pending = nil
                        last = CACurrentMediaTime()
                        emit(kind, [:])
                    }
                    pending = item
                    let wait = last + 1.0 / 60 - CACurrentMediaTime()
                    if wait > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: item) } else { DispatchQueue.main.async(execute: item) }
                }
            }
        case "lifecycle":
            listen(UIApplication.didBecomeActiveNotification) { _ in emit(kind, ["event": "focus"]) }
            listen(UIApplication.willResignActiveNotification) { _ in emit(kind, ["event": "blur"]) }
            // The page is hidden while the app is in the background or the system sign-in's sheet is up (NNSystemSignIn:
            // the page is away as one left for the provider; Android's sign-in tab stops and starts the activity): hidden
            // + pagehide when the first reason starts, visible + pageshow when the last ends, so leaving the app while
            // the sheet is up and coming back says nothing until the sheet closes.
            var away = Set<String>()
            let hide = { (why: String) in
                if away.isEmpty { emit(kind, ["event": "visibilitychange", "state": "hidden"]); emit(kind, ["event": "pagehide", "persisted": true]) }
                away.insert(why)
            }
            let show = { (why: String) in
                away.remove(why)
                if away.isEmpty { emit(kind, ["event": "visibilitychange", "state": "visible"]); emit(kind, ["event": "pageshow", "persisted": true]) }
            }
            listen(UIApplication.didEnterBackgroundNotification) { _ in hide("app") }
            listen(UIApplication.willEnterForegroundNotification) { _ in show("app") }
            listen(NNSystemSignIn.didPresent) { _ in hide("sign-in") }
            listen(NNSystemSignIn.didReturn) { _ in show("sign-in") }
        case "route":
            depth = MainActor.assumeIsolated { NNAppShell.router?.pages.count ?? 1 }
            listen(NNRouter.didShowPage) { [weak self] note in
                guard let self, let (screen, route, depth, urls, index, key, keys) = MainActor.assumeIsolated({ () -> (NNScreenController, String, Int, [String], Int, String, [String])? in
                    guard let page = note.object as? NNPage, let screen = page.screen else { return nil }
                    return (screen, page.route, NNAppShell.router?.pages.count ?? 1, page.documentEntries.map(\.url), page.documentIndex, page.historyKey, page.router?.historyKeys ?? [page.historyKey])
                }), let id = NNIslandsRuntime.shared.session(for: screen)?.id else { return }
                // the page's same-document entries (NNRouter.sameDocument) and the one shown
                emit(kind, ["screen": id, "route": route, "depth": depth, "pop": depth < self.depth, "urls": urls, "index": index, "historyKey": key, "historyKeys": keys,
                            "events": note.userInfo?["events"] ?? true, "traverse": note.userInfo?["traverse"] ?? false])
                self.depth = depth
            }
            listen(NNRouter.didChangeDocument) { note in
                guard let (screen, url, index) = MainActor.assumeIsolated({ () -> (NNScreenController, String, Int)? in
                    guard let page = note.object as? NNPage, let screen = page.screen else { return nil }
                    return (screen, page.url, page.documentIndex)
                }), let id = NNIslandsRuntime.shared.session(for: screen)?.id else { return }
                emit(kind, ["screen": id, "op": note.userInfo?["op"] ?? "push", "url": url, "index": index, "events": note.userInfo?["events"] ?? false])
            }
        default:
            break
        }
    }

    /// No page scroll report, scrollend watch or JS call once nobody listens (NNScreenController.scrollViewDidScroll).
    func unobserve(_ kind: String) {
        if kind == "scroll" { MainActor.assumeIsolated { NNScreenController.pageScrolled = nil } }
    }

    func navigate(_ path: String, replace: Bool) {
        MainActor.assumeIsolated {
            guard let router = NNAppShell.router else { return }
            if replace, let screen = router.top?.screen { router.screen(screen, redirect: path, push: false) } else { router.navigate(path) }
        }
    }

    func back() { MainActor.assumeIsolated { NNAppShell.router?.back() } }

    func sameDocument(_ url: String, kind: String, replace: Bool) {
        MainActor.assumeIsolated {
            NNAppShell.router?.sameDocument(url, kind: kind == "state" ? .state : .link, replace: replace, notify: false)
        }
    }

    func traverse(_ delta: Int) {
        MainActor.assumeIsolated {
            guard let router = NNAppShell.router else { return }
            router.traverseGuarded(delta, user: false) { [weak router] in router?.traverse(delta) } // (navigate listeners first)
        }
    }

    func navigateListen(_ token: Int, on: Bool) { MainActor.assumeIsolated { NNAppShell.router?.navigateListen(token, on: on) } }

    func navigateDone(_ go: Bool) { MainActor.assumeIsolated { NNAppShell.router?.navigateGuard.done(go) } }

    func reload() {
        MainActor.assumeIsolated {
            if let router = NNAppShell.router, let top = router.top { router.reload(top) } // (a new document of the page)
        }
    }

    var historyLength: Int {
        MainActor.assumeIsolated {
            guard let pages = NNAppShell.router?.pages else { return 1 }
            // (router.replace()'s page that waits over the entry it takes the place of adds none)
            return pages.dropLast().reduce(pages.last?.replaces == nil ? pages.count : pages.count - 1) { $0 + $1.documentEntries.count - 1 }
        }
    }

    func haptic(_ kind: String) { NNHaptics.play(js: kind) }

    func bodyMarkup(_ json: String, host: NNWebHost) {
        hasBodyMarkup = true
        MainActor.assumeIsolated { NNBodyMarkup.shared.apply(json, host: host, origin: origin) }
    }

    func writeClipboard(_ text: String) { UIPasteboard.general.string = text }

    func readClipboard(_ done: @escaping (String?) -> Void) { done(UIPasteboard.general.string) }

    func share(_ items: [String: String], files: [URL], _ done: @escaping (String?) -> Void) {
        guard NNIslandsRuntime.shared.presentingViewController != nil else { return done("InvalidStateError") }
        var activityItems: [Any] = []
        // the title: the text when there is none, else its subject (Mail, Messages), as Android's EXTRA_SUBJECT (JS-17)
        if let text = items["text"] ?? items["title"] { activityItems.append(NNShareText(text: text, subject: items["title"] ?? "")) }
        // an http(s) URL only (Web Share: another scheme is a TypeError): a file: URL handed the sheet that file of the app's
        if let url = items["url"].flatMap(URL.init(string:)), Self.webScheme(url) { activityItems.append(url) }
        // navigator.share's files: file URLs named by File.name (Save Image for a picture, Save to Files, Mail's attachments)
        activityItems += files
        // a download link's file (document-lite's <a download>): saved or shared from the sheet, as Safari offers
        if let file = items["file"] { activityItems = Self.downloadFile(file, name: items["name"] ?? "").map { [$0] } ?? [] }
        if activityItems.isEmpty { return done("DataError") }
        Self.presentShare(activityItems, done)
    }

    private static weak var sharing: UIActivityViewController?
    /// The share sheet with `activityItems` (navigator.share, a download link: NNRouter); `done`: nil once shared, else
    /// the DOMException's name.
    static func presentShare(_ activityItems: [Any], _ done: @escaping (String?) -> Void) {
        guard let presenter = NNIslandsRuntime.shared.presentingViewController else { return done("InvalidStateError") }
        // one share at a time (Web Share: an earlier one in progress rejects with InvalidStateError): UIKit does not present
        // a second sheet over the first, and its promise never settled (bridge-thread-audit). (Weak: a sheet UIKit
        // refused or dismissed is gone.)
        guard sharing == nil else { return done("InvalidStateError") }
        let sheet = UIActivityViewController(activityItems: activityItems, applicationActivities: nil)
        sharing = sheet
        sheet.popoverPresentationController?.sourceView = presenter.view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
        sheet.completionWithItemsHandler = { _, completed, _, error in done(completed ? nil : error == nil ? "AbortError" : "DataError") }
        presenter.present(sheet, animated: true)
    }

    static func webScheme(_ url: URL) -> Bool { ["http", "https"].contains(url.scheme?.lowercased()) }

    /// A data: URL, or an object URL of this page (NNBlobURLs), written to a temporary file named `name` (else
    /// "download"); an http(s) URL as it is; nil for any other (a file: URL handed the share sheet any file of the app's:
    /// its cookies, its storage).
    static func downloadFile(_ href: String, name: String) -> URL? {
        let data: Data?
        if href.lowercased().hasPrefix("data:"), let comma = href.firstIndex(of: ",") {
            let header = href[href.index(href.startIndex, offsetBy: 5)..<comma]
            let payload = String(href[href.index(after: comma)...])
            data = header.hasSuffix(";base64")
                ? Data(base64Encoded: payload.removingPercentEncoding ?? payload, options: .ignoreUnknownCharacters)
                : (payload.removingPercentEncoding ?? payload).data(using: .utf8)
        } else if href.lowercased().hasPrefix("blob:") {
            data = NNBlobURLs.file(href).flatMap { try? Data(contentsOf: $0) }
        } else {
            return URL(string: href).flatMap { webScheme($0) ? $0 : nil }
        }
        guard let data else { return nil }
        return stageDownload(data, name: name)
    }

    static func stageDownload(_ data: Data, name: String) -> URL? {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("nn-downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent(fileName(name) ?? "download")
        return (try? data.write(to: file, options: .atomic)) != nil ? file : nil
    }

    /// A server's or page's file name as one name in a folder of ours: no separator, NUL or control character, no
    /// leading dot ("..", a hidden file); nil when nothing is left.
    static func fileName(_ name: String) -> String? { NNShareFiles.baseName(name) }

    // MARK: - Observing

    private func listen(_ name: Notification.Name, _ handler: @escaping (Notification) -> Void) {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main, using: handler))
    }

    /// A hidden view in the key window reports size, safe-area and trait changes; accessibility settings come as
    /// notifications. Reports the current environment first (JS may hold a provisional one).
    private func observeEnvironment(_ changed: @escaping () -> Void) {
        changed()
        let probe = NNWebEnvironmentProbe(changed)
        if let window = Self.window {
            probe.frame = window.bounds
            window.insertSubview(probe, at: 0)
        }
        self.probe = probe
        for name in [UIAccessibility.reduceMotionStatusDidChangeNotification, UIAccessibility.darkerSystemColorsStatusDidChangeNotification,
                     UIAccessibility.reduceTransparencyStatusDidChangeNotification,
                     NNScreenController.viewportDidChange, NNOrientation.didTurn, NNRuntime.deviceChanged] {
            listen(name) { _ in changed() }
        }
    }

    private static var window: UIWindow? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return windows.first(where: \.isKeyWindow) ?? windows.first
    }
}

private final class NNWebEnvironmentProbe: UIView {
    private let changed: () -> Void

    init(_ changed: @escaping () -> Void) {
        self.changed = changed
        super.init(frame: .zero)
        isHidden = true
        isUserInteractionEnabled = false
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitDisplayScale.self]) { (probe: NNWebEnvironmentProbe, _: UITraitCollection) in
            probe.changed()
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        changed()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        changed()
    }
}

/// A shared text with the share's title as its subject.
private final class NNShareText: NSObject, UIActivityItemSource {
    let text: String, subject: String
    init(text: String, subject: String) { self.text = text; self.subject = subject }
    func activityViewControllerPlaceholderItem(_ controller: UIActivityViewController) -> Any { text }
    func activityViewController(_ controller: UIActivityViewController, itemForActivityType type: UIActivity.ActivityType?) -> Any? { text }
    func activityViewController(_ controller: UIActivityViewController, subjectForActivityType type: UIActivity.ActivityType?) -> String { subject }
}

#if DEBUG
// Dev client (SPEC §4.5): downloads the dev bundle from the companion into the cache, renders routes live from
// `next dev`, follows Next's HMR socket (server component edits → refetch the current route) and the companion's
// socket (styles / islands / reload / navigate pushes, agent requests), and forwards logs.

import CryptoKit
import Network
import UIKit

@MainActor
final class NNDevClient: NNRouterDevHooks {
    private(set) static var shared: NNDevClient?

    let config: NNDevConfig
    private weak var router: NNRouter?
    private let hmr: NNSocket
    private let companion: NNSocket?
    private let overlay = NNDevOverlay()
    private let errorWeb = NNDevErrorWeb()
    /// The last `built` had errors (next dev sends a clean `built` after every request, too).
    private var buildFailed = false
    /// The build error last logged: next dev sends it again with every compile while it stays (logged once)
    private var loggedBuildError: String?
    private var queue: Task<Void, Never>?
    /// Bytes of the cached bundle files the router's bundle was built from (nil before the first download).
    private var manifestJSON: Data?
    private var styles: Data?
    private var islands: Data?
    private var moduleMap: Data?
    /// The stylesheets the payloads shown so far link; nil before the first one (the launch route's: the style table the
    /// launch downloaded has them). A first page without CSS must not hide the next page's sheets (npm-package-build-bugs).
    /// An href goes in once the sync that converts it has returned (`didLoad`), so a push held on it stays held until then.
    private var cssHrefs: Set<String>?
    /// The stylesheets `didLoad` asked the style table for whose sync has not returned yet (asked once).
    private var cssConverting: Set<String> = []
    /// Client modules the web islands page is being built again for (companion `web-pending`): a held push whose payload
    /// names one waits for the new page (isMissingPartsOf), rather than showing its web islands blank meanwhile.
    private var webPending: Set<String> = []
    private var sentLogs = 0
    /// A bundle download or route fetch failed (servers down, Local Network access not granted yet): the next socket
    /// that connects reloads.
    private var failed = false
    /// Why the dev bundle did not load (reload), nil once it did: agent calls answer this instead of acting on a screen
    /// that shows the error (juno-gap-tooling: `navigate` and `tap` answered ok there on a loaded Mac).
    private var bundleFailure: String?
    private var activation: NSObjectProtocol?
    /// The launch's milestones in ms since process start, until its route's content: one dev log line says where a
    /// dev launch's wait went (`client` started, `request` sent, `bundle` checked, first `rows`, `content`).
    private var launchMarks: [(String, Double)]? = []
    /// A launch on a bundle: the page whose early route request waits for the bundle check (reload), as the cached
    /// islands may be older than the companion's (a Fast Refresh patches only the running JS; an edit made while the
    /// app was closed): rendered with them, the page would show stale client components.
    private weak var heldPage: NNPage?
    /// The launch's cached bundle was built for another app directory (NN_DEV_APP: another copy of the app with this id,
    /// whose client modules differ): none of its files count as downloaded, and the held page waits for this session's
    /// bundle even when the first download fails (skill-eval-real-apps §4.2).
    private var foreignCache = false
    /// The companion serves another app directory (its 409: this shell reopened without the CLI's environment while
    /// another app's session runs on the ports it remembers): the page says so and nothing of that session renders
    /// (its routes, HMR), until this app's session answers (the companion socket connects: reload). Android: otherApp.
    private var otherApp = false
    /// Client modules a screen needs and the loaded islands lack (NNModuleHold); `holding`: companion answers awaited.
    private let hold = NNModuleHold()
    private var holding = 0
    /// next dev is compiling (its HMR `building` until `built`), and the routes the app waits on it for (oldest first).
    private var building = false
    /// next dev's last compiles (`building` → `built`, CACurrentMediaTime) and the one running: their time in a held
    /// tap's wait is not the app's (router(_:heldPage:since:)).
    private var compiles: [(CFTimeInterval, CFTimeInterval)] = []
    private var compileStart: CFTimeInterval = 0
    private var waits: [String] = []
    /// The pages (route patterns) next dev answered this session: a wait for another is its first, which compiles it.
    private var visited: Set<String> = []
    /// The route whose first answer's headers came and whose page shows nothing of it yet.
    private var unshown: String?
    private var devWait = NNDevWait()
    /// A repeat navigation, timed from the request through the first visible rows (headers can arrive much earlier).
    private var pending: (route: String, since: CFTimeInterval)?
    private var opening: DispatchWorkItem?
    private var recheck: DispatchWorkItem?
    /// The links the screens showed this session, told to the CLI once each (`linked`).
    private var links: Set<String> = []

    static func start(config: NNDevConfig, router: NNRouter) {
        shared?.stop()
        // exact-rules: a client module the module map lacks is recognised by its shape (FlightTreeBuilder): say so
        FlightTreeBuilder.recognisedByShape = { id, exportName in
            NSLog("next-native: client module %@ (export %@) is not in the module map: recognised by its props / export name, not Next's client reference manifest", id, exportName)
        }
        let client = NNDevClient(config: config, router: router)
        shared = client
        client.start()
    }

    private init(config: NNDevConfig, router: NNRouter) {
        self.config = config
        self.router = router
        hmr = NNSocket { [server = config.server] in
            // below next.config basePath (`/docs/_next/hmr`: NNBasePath, set when the bundle loads)
            var hmrURL = URLComponents(url: server.appendingPathComponent(String((NNBasePath.app.path + "/_next/hmr").dropFirst())), resolvingAgainstBaseURL: false)!
            hmrURL.scheme = hmrURL.scheme == "https" ? "wss" : "ws"
            // the inspector's debug rows: next dev sends those of requests naming this session to this socket (NNDebugChannel)
            hmrURL.queryItems = [URLQueryItem(name: "id", value: NNDebugChannel.shared.session)]
            return hmrURL.url!
        }
        companion = config.companion.flatMap { origin in
            var c = URLComponents(url: origin.appendingPathComponent("__nn/ws"), resolvingAgainstBaseURL: false)!
            c.scheme = c.scheme == "https" ? "wss" : "ws"
            // keeps NN_COMPANION's own query: `dev --device` passes the token the companion asks LAN sockets for
            // `app`: the app directory it was launched for (the companion refuses another one's shell: otherApp)
            c.queryItems = (c.queryItems ?? []) + [URLQueryItem(name: "role", value: "device"), URLQueryItem(name: "id", value: Self.deviceId)]
                + (config.app.map { [URLQueryItem(name: "app", value: $0)] } ?? [])
            return NNSocket(url: c.url!)
        }
    }

    private func start() {
        guard let router else { return }
        mark("client")
        router.dev = self
        router.bundle?.origin = config.server
        NNRouteStream.debugRequestIds = {
            MainActor.assumeIsolated { (NNDebugChannel.shared.session, NNDebugChannel.shared.nextRequestId()) }
        }
        NNPrefetcher.devLink = { [weak self] route in self?.linked(route) }
        // the dev button says next dev is compiling: no spinner in the page's middle meanwhile
        overlay.onCompiling = { [weak self] _ in self?.quietSpinner() }
        errorWeb.onShown = { [weak self] in self?.overlay.isCovered = $0 }
        NNRouteStream.devWait = { route, waiting in
            DispatchQueue.main.async { NNDevClient.shared?.wait(route, waiting) }
        }
        // a launch on a bundle (the dev cache's) asks next dev for its route first, as Chrome's reload requests the page:
        // the bundle is checked meanwhile (reload)
        let early = router.bundle != nil
        if early {
            if config.companion != nil { heldPage = router.top; router.top?.held = [] }
            load(router)
        }
        foreignCache = router.bundle?.root == NNDevCache.root && config.app != nil && NNDevCache.app != config.app
        if let bundle = router.bundle, bundle.root == NNDevCache.root, !foreignCache { // launched from the cache: compare with it
            manifestJSON = try? Data(contentsOf: NNDevCache.url("manifest.json"))
            styles = try? Data(contentsOf: NNDevCache.url(bundle.manifest.styles))
            moduleMap = try? Data(contentsOf: NNDevCache.url(bundle.manifest.moduleMap))
            islands = bundle.manifest.islands.flatMap { try? Data(contentsOf: NNDevCache.url($0)) }
        }
        overlay.install(over: router.view) { [weak router] in router?.bottomTabBar }
        if let route = router.top?.route { visited.insert(page(route)) } // (the CLI warmed the launch's)
        overlay.busy = router.top?.payload == nil // nothing on screen until next dev answers (routerDidRender)
        overlay.onTap = { [weak self] in
            guard let self, let router = self.router else { return }
            errorWeb.reopen(from: router)
        }
        overlay.onReload = { [weak self] in self?.serial { await self?.reload() } }
        overlay.fps.screen = { [weak router] in router?.screen }
        overlay.onInspect = { NNInspectorView.shared.toggle() }
        overlay.onHighlight = { NNHighlight.shared.toggle() }
        overlay.highlighted = { NNHighlight.shared.isOn }
        overlay.inspecting = { NNInspectorView.shared.picking }
        NNHighlight.shared.onChange = { [weak self] in self?.overlay.changed() }
        NNInspectorView.shared.onPicking = { [weak self] in self?.overlay.changed() }
        overlay.changed()
        let log = NNDevLog.shared
        log.captureStandardError()
        log.forward = { [weak self] _ in self?.flushLogs() }
        NNIslandsRuntime.shared.onLog = { [weak self] level, msg in
            NNDevLog.shared.addJS(level, msg)
            if msg.hasPrefix("[native compatibility] ") {
                self?.overlay.hint(msg, "Native compatibility", String(msg.dropFirst("[native compatibility] ".count)))
            }
            if msg.hasPrefix("next-native: client component "), msg.contains("needs a DOM") { self?.overlay.show(.islands, "Needs a DOM", msg) } // runtime/dom-errors.js
            if level == 3, let (error, caught) = Self.uncaught(msg) { self?.runtimeError(error, caught: caught) }
        }
        NNIslandsRuntime.shared.onMissingModule = { [hold] ref in
            hold.answer(ref) { generation in DispatchQueue.main.async { NNDevClient.shared?.ensure(ref, generation: generation) } }
        }
        NNWebIslands.shared.devOrigin = config.companion
        NNWebIslands.shared.devToken = config.companionToken
        NNWebIslands.shared.preloadIfIdle(dev: true) // a cached bundle with web islands: their page loads meanwhile
        // (NN_COMPANION's query kept: a phone's token; the overlay page fetches this URL itself)
        errorWeb.stackFrames = config.companion.flatMap { URL(string: "/__nn/stack-frames" + ($0.query.map { "?" + $0 } ?? ""), relativeTo: $0)?.absoluteURL }

        hmr.onMessage = { [weak self] in self?.hmrMessage($0) }
        hmr.onData = { NNDebugChannel.shared.receive($0) }
        installInspectorGesture(on: router.view)
        hmr.onOpen = { [weak self] reconnected in
            guard let self else { return }
            if failed {
                serial { await self.reload() }
            } else if reconnected, companion?.isOpen == false { // another session on these ports, maybe another app's
                serial { await self.reload() } // (its companion's 409 says so before its routes render: otherApp)
            } else if reconnected, !otherApp, let top = self.router?.top { // `next dev` restarted: the route may have changed
                self.router?.refresh(top)
            }
        }
        hmr.start()
        companion?.onOpen = { [weak self] reconnected in
            guard let self else { return }
            NNInspector.observing = false // DevTools sessions of an earlier companion are gone; new ones turn it on
            if !webPending.isEmpty { webPending = []; self.router?.retryHeld() } // (another companion: its own build, if any)
            hello()
            if reconnected || failed { serial { await self.reload() } }
        }
        companion?.onMessage = { [weak self] in self?.companionMessage($0) }
        companion?.start()
        // Answering iOS's Local Network prompt reactivates the app: connect now rather than after the backoff.
        activation = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil,
                                                            queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.hmr.retryNow()
                self?.companion?.retryNow()
            }
        }
        serial { await self.reload(early: early) }
    }

    /// Next Native Go's "Go home": the session ends (sockets, overlay, error sheet).
    static func stopShared() {
        shared?.stop()
        shared = nil
    }

    private func stop() {
        hmr.stop()
        companion?.stop()
        activation.map(NotificationCenter.default.removeObserver)
        opening?.cancel()
        recheck?.cancel()
        overlay.removeFromSuperview()
        NNHighlight.shared.set(false)
        errorWeb.hide()
    }

    // MARK: - Bundle and routes

    /// Re-downloads the bundle (when there is a companion) and refetches the current route. `early`: the launch asked
    /// for the route already (start), so it is asked again only if the bundle brought other Flight ids (module map,
    /// islands).
    func reload(early: Bool = false) async {
        guard let router else { return }
        failed = false
        if !early { overlay.clearHints() } // (a tap's wait is measured again)
        NNImageView.purgeCache() // files under public/ may have changed
        if let companion = config.companion {
            do {
                if try await syncBundle(route: router.top?.route ?? "/", full: true), early { load(router) }
                bundleFailure = nil
                if otherApp { // this app's session is back on those ports: what the other one's answered never shows
                    otherApp = false
                    heldPage?.held = nil
                    heldPage = nil
                }
            } catch let other as OtherApp {
                otherApp = true
                bundleFailure = other.message
                heldPage?.held = [] // (the launch's early request went to the other app's next dev: dropped, held on)
                report(.fetch, "Another app's dev session", other)
                if let top = router.top { router.showError(top, other.message, retry: false) }
                return
            } catch {
                bundleFailure = error.localizedDescription
                report(.fetch, "Could not load the dev bundle from \(companion.absoluteString)", error, server: companion)
            }
            if !foreignCache { // what the early request brought renders (dropped if the route was asked again: other islands)
                heldPage?.release()
                heldPage = nil
            }
        }
        if !early { load(router) }
    }

    private func load(_ router: NNRouter) {
        router.markStale(except: router.top) // every tab's entries
        mark("request")
        if let top = router.top { router.load(top) }
    }

    private func mark(_ name: String, _ note: String = "") {
        guard launchMarks?.contains(where: { $0.0.hasPrefix(name) }) == false else { return }
        launchMarks?.append((name + note, NNBenchMarker.msSinceProcessStart()))
        Self.goLaunchStep?(name)
    }

    /// Next Native Go's loading screen (NNGo.start, NNGoLoading): the launch's milestones as they come (`client`,
    /// `bundle`, `request`, `rows`, then `content` once the route shows, or `failed`); nil once it is down. Meanwhile the
    /// dev button shows no `Compiling` pill (the loading screen says what happens). Android: NNDevClient.onLaunchStep.
    static var goLaunchStep: ((String) -> Void)?
    private var goShown = false

    /// The loading screen comes down at the launch's first render of its own (the first streamed rows: a streaming page's
    /// shell and its Suspense / loading.tsx fallback show as they arrive; or the final payload), once that render's client
    /// components mounted (a page that is one client component is blank until then), the frame after. Once per client.
    private func goShows(_ router: NNRouter, at: String) {
        guard Self.goLaunchStep != nil, !goShown else { return }
        goShown = true
        let deadline = CACurrentMediaTime() + 15
        func check() {
            guard Self.shared === self else { return }
            if let screen = router.screen, NNIslandsRuntime.shared.mountsPending(screen), CACurrentMediaTime() < deadline {
                return DispatchQueue.main.asyncAfter(deadline: .now() + 0.016, execute: check)
            }
            NNDevLog.shared.add("info", String(format: "next-native: Go shows %@: islands mounted %.0f ms since process start (its %@)", router.top?.route ?? "", NNBenchMarker.msSinceProcessStart(), at))
            DispatchQueue.main.async { [weak self] in
                guard let self, Self.shared === self else { return }
                Self.goLaunchStep?("content")
                Self.goLaunchStep = nil
                self.showCompiling()
            }
        }
        check()
    }

    /// Downloads the companion's bundle files into the cache and swaps in a bundle built from them when they
    /// changed: a new style table restyles every screen in place, new islands (`full`) reload the JS runtime. Files
    /// the cache already has come back as 304 (their hash as ETag), not megabytes again. True when the module map or
    /// the islands changed (a payload parsed before has other Flight ids), or next.config basePath (another server path).
    @discardableResult
    private func syncBundle(route: String, full: Bool, push: Bool = false) async throws -> Bool {
        guard let router else { return false }
        defer { overlay.progress = nil } // (the companion's 202s: get)
        let manifestData = try await get("manifest.json") // also on a push: it carries the route table an edit may change
        let manifest = try JSONDecoder().decode(NNManifest.self, from: manifestData)
        let query = (route.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "%2F") + (push ? "&push=1" : "")
        async let stylesData = get(manifest.styles + "?route=" + query, cached: styles)
        async let mapData = getIfAny(full ? manifest.moduleMap : nil, cached: moduleMap)
        async let islandsData = getIfAny(full ? manifest.islands : nil, cached: islands)
        let (newStyles, newMap, newIslands) = try await (stylesData, mapData, islandsData)
        let stylesChanged = newStyles != styles
        let islandsChanged = full && (newMap != moduleMap || newIslands != islands)
        mark("bundle", stylesChanged || islandsChanged ? " (changed)" : " (unchanged)")
        guard stylesChanged || islandsChanged || manifestData != manifestJSON else { return false } // the manifest: route table
        var decoded: NNStyleTable? // (decoded once: for its fonts and the bundle)
        if stylesChanged {
            let table = try NNStyleTable(json: newStyles)
            decoded = table
            try await downloadFonts(table)
            try NNDevCache.write(newStyles, to: NNDevCache.url(manifest.styles))
        }
        if islandsChanged {
            if let newMap { try NNDevCache.write(newMap, to: NNDevCache.url(manifest.moduleMap)) }
            if let path = manifest.islands, let newIslands { try NNDevCache.write(newIslands, to: NNDevCache.url(path)) }
        }
        try NNDevCache.write(manifestData, to: NNDevCache.url("manifest.json"))
        if let app = config.app { try NNDevCache.write(Data(app.utf8), to: NNDevCache.url("app")) }
        foreignCache = false
        let base = NNBasePath.app
        let bundle = try NNBundle(root: NNDevCache.root, styles: decoded)
        // another next.config basePath (NNBundle set it): the route asked before is another server path, and the HMR
        // socket another URL (one opened before the bundle loaded waits on an upgrade next dev never answers)
        let baseChanged = NNBasePath.app != base
        if baseChanged { hmr.reconnect() }
        bundle.origin = config.server
        // the run-time stylesheets the islands inserted (NNStyleTable.setRuntimeSheets): the new table has them too, unless
        // the islands reload (they insert them again)
        if stylesChanged, !islandsChanged, let sheets = NNStyleTable.lastRuntimeSheets { bundle.styles.setRuntimeSheets(sheets) }
        if islandsChanged { NNStyleTable.lastRuntimeSheets = nil }
        manifestJSON = manifestData
        styles = newStyles
        if islandsChanged { (moduleMap, islands) = (newMap, newIslands) }

        // reloaded islands too: the documents take the new table, as the bridge's run-time sheets do (router.bundle's):
        // the previous JS context's sheets leave with the old one and the new context's apply (Android: NNDevClient.kt)
        if stylesChanged || islandsChanged { router.apply(bundle) } else { router.bundle = bundle }
        if islandsChanged { hold.reset() }
        if islandsChanged { NNIslandsRuntime.shared.reload(bundle: bundle, preserving: router.top?.screen); router.retryHeld() } else { NNWebIslands.shared.bundle = bundle } // web: reasons
        NNWebIslands.shared.preloadIfIdle(dev: true) // web islands: their page loads while the islands run (no-op once one did)
        // next-native.config.json `presentation` (Presentation/NNOverlays): the next flush decides with it
        NNOverlays.configured = bundle.manifest.presentation ?? [:]
        NNScreenMarks.configure(bundle)
        router.top?.screen?.document.setNeedsFlush()
        return islandsChanged || baseChanged
    }

    private func downloadFonts(_ table: NNStyleTable) async throws {
        let files = Set(table.fonts.values.flatMap { $0.flatMap(\.files) }.map { ($0 as NSString).lastPathComponent })
        try await withThrowingTaskGroup(of: Void.self) { group in
            for file in files where !FileManager.default.fileExists(atPath: NNDevCache.url("fonts/" + file).path) {
                group.addTask { @MainActor in try NNDevCache.write(try await self.get("fonts/" + file), to: NNDevCache.url("fonts/" + file)) }
            }
            try await group.waitForAll()
        }
    }

    private func getIfAny(_ path: String?, cached: Data? = nil) async throws -> Data? {
        guard let path else { return nil }
        return try await get(path, cached: cached)
    }

    /// A file the companion serves under `/__nn/` (the inspector's style side table).
    func companionData(_ path: String) async throws -> Data { try await get(path) }

    /// A message to the companion (inspector: `dom-changed`, `inspect-node`, `open-editor`).
    func sendToCompanion(_ message: [String: Any]) { companion?.send(message) }

    /// Inspect mode (NNInspectorView): a three-finger long-press; two fingers on the simulator, which cannot make three.
    private func installInspectorGesture(on view: UIView) {
        let press = UILongPressGestureRecognizer(target: NNInspectorGesture.shared, action: #selector(NNInspectorGesture.pressed(_:)))
        #if targetEnvironment(simulator)
        press.numberOfTouchesRequired = 2
        #else
        press.numberOfTouchesRequired = 3
        #endif
        press.minimumPressDuration = 0.6
        NNInspectorGesture.shared.recognizer.map { $0.view?.removeGestureRecognizer($0) } // a restarted client
        NNInspectorGesture.shared.recognizer = press
        view.addGestureRecognizer(press)
    }

    /// The companion's 409 (otherApp): why, and the command that starts this app's own session.
    private struct OtherApp: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// `cached`: the bytes the cache has, sent as `If-None-Match` (the companion's ETag: their SHA-256's first 16 bytes
    /// in hex); a 304 returns them. A big app's first build outlasts the timeout (a broker app Edge: 2,481 island modules, a
    /// route's first render minutes on a loaded Mac): asked with `X-NN-Wait: progress`, the companion answers within a
    /// second, a 202 saying what it builds while the work goes on (cli/dev/companion.ts `patient`); the dev button's pill
    /// shows it and the file is asked again. A request that times out is asked again too: the companion took the
    /// connection, its build holds its event loop (Edge's first build: stalls of 26 s on an idle Mac, past 60 s on a busy
    /// one). Only a companion that is gone (the connection refused) or answers an error is an error.
    private func get(_ path: String, cached: Data? = nil, timeout: TimeInterval = 60) async throws -> Data {
        guard let base = config.companion, let url = URL(string: "__nn/" + path, relativeTo: base) else {
            throw NNRouteFetch.Failure(message: "no companion")
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        if let token = config.companionToken { request.setValue(token, forHTTPHeaderField: "X-NN-Token") }
        if let app = config.app { request.setValue(app, forHTTPHeaderField: "X-NN-App") }
        if let cached {
            request.setValue("\"" + SHA256.hash(data: cached).prefix(16).map { String(format: "%02x", $0) }.joined() + "\"", forHTTPHeaderField: "If-None-Match")
        }
        request.setValue("progress", forHTTPHeaderField: "X-NN-Wait")
        let ask = { () async throws -> (Data, URLResponse) in
            while true {
                do { return try await URLSession.shared.data(for: request) }
                catch let e as URLError where e.code == .timedOut {
                    if await Self.accepts(url) { continue }
                    throw e
                }
            }
        }
        var (data, response) = try await ask()
        while (response as? HTTPURLResponse)?.statusCode == 202 {
            if let wait = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["wait"] as? String { overlay.progress = wait }
            (data, response) = try await ask()
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 304, let cached { return cached }
        if status == 409 {
            throw OtherApp(message: "\(String(decoding: data, as: UTF8.self)). Start this app's own session in its folder: npx next-native dev ios\(Self.phone ? " --device" : "").")
        }
        guard status == 200 else { throw NNRouteFetch.Failure(message: "GET \(url.absoluteString) → \(status)") }
        return data
    }

    /// Whether `url`'s host takes a TCP connection within 5 s: a companion whose event loop a build holds does (the
    /// kernel accepts), a Mac that is gone or off this network does not (refused, or no answer).
    private static func accepts(_ url: URL) async -> Bool {
        guard let host = url.host, let port = NWEndpoint.Port(rawValue: UInt16(url.port ?? 80)) else { return false }
        final class Once: @unchecked Sendable { var done = false } // (confined to `queue`)
        let connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
        let queue = DispatchQueue(label: "dev.nextnative.dev.accepts"), once = Once()
        return await withCheckedContinuation { (result: CheckedContinuation<Bool, Never>) in
            let finish = { (ok: Bool) in
                guard !once.done else { return }
                once.done = true
                connection.cancel()
                result.resume(returning: ok)
            }
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready: finish(true)
                case .failed, .waiting, .cancelled: finish(false)
                default: break
                }
            }
            connection.start(queue: queue)
            queue.asyncAfter(deadline: .now() + 5) { finish(false) }
        }
    }

    /// One bundle operation at a time, in arrival order.
    private func serial(_ work: @escaping @MainActor () async -> Void) {
        let previous = queue
        queue = Task { await previous?.value; await work() }
    }

    // MARK: - NNRouterDevHooks

    /// A held push waited `since` → now with nothing to show: over 300 ms, with next dev not compiling meanwhile, the
    /// companion decides whether the route lacks a loading.tsx (compiler/tap-waits.ts) and sends the dev button's hint.
    func router(_ router: NNRouter, heldPage page: NNPage, since: CFTimeInterval) {
        let now = CACurrentMediaTime()
        // next dev's compiles during the wait are not the app's (its HMR says `building` around every request, a compile
        // or not: only their time counts out)
        let compiling = (compiles + (building ? [(compileStart, now)] : [])).reduce(0) { $0 + max(0, min($1.1, now) - max($1.0, since)) }
        let ms = (now - since - compiling) * 1000
        guard ms > 300, let match = router.bundle?.routeTable?.match(page.route) else { return }
        companion?.send(["type": "tap-wait", "route": page.route, "page": match.page.page, "segments": match.page.segments,
                         "depth": page.depth, "ms": Int(ms)])
    }

    func router(_ router: NNRouter, isMissingPartsOf payload: NNRoutePayload) -> Bool {
        // (both asked: the stylesheets once `didLoad` sees them, the modules now; their waits overlap)
        let css = cssHrefs.map { !Set(payload.resources.css).isSubset(of: $0) } ?? false
        let web = !webPending.isEmpty && payload.clientModules.contains { webPending.contains($0.modulePath ?? $0.id) }
        return NNIslandsRuntime.shared.lacksModules(NNIslandsRuntime.clientModules(payload)) || css || web
    }

    func router(_ router: NNRouter, didLoad payload: NNRoutePayload, for route: String) {
        overlay.hide(.fetch)
        if route == router.top?.route, let marks = launchMarks {
            launchMarks = nil
            let all = marks + [("content", NNBenchMarker.msSinceProcessStart())]
            NNDevLog.shared.add("info", "next-native: dev launch \(route): " + all.map { String(format: "%@ %.0f", $0.0, $0.1) }.joined(separator: ", ") + " ms since process start")
            goShows(router, at: "content")
        }
        if route == router.top?.route { checkThrown(payload, route: route) }
        NNDevCache.store(assets: payload, from: config.server)
        // A route with stylesheets the style table has not seen yet: let the companion convert them.
        // They count as seen only once that sync returned: a held push retried before (the islands rebuilt, web-pending
        // cleared) stays held rather than going in with the old table (island-page-white-flash fix).
        let hrefs = Set(payload.resources.css)
        guard let seen = cssHrefs else { cssHrefs = hrefs; return }
        let fresh = hrefs.subtracting(seen).subtracting(cssConverting)
        guard !fresh.isEmpty else { return }
        cssConverting.formUnion(fresh)
        serial { [weak self] in
            _ = try? await self?.syncBundle(route: route, full: false)
            guard let self else { return }
            cssConverting.subtract(fresh)
            cssHrefs?.formUnion(fresh)
            self.router?.retryHeld() // (a push held on them: NNRouter.retryHeld)
        }
    }

    func routerDidRender(_ router: NNRouter) {
        if router.top?.source == .loading { mark("rows"); goShows(router, at: "rows") }
        if router.top?.payload != nil { overlay.busy = holding > 0 } // a held screen still waits (ensure)
        if unshown != nil || pending != nil { showCompiling() }
        overlay.raise()
    }

    func router(_ router: NNRouter, didShowPrefetched payload: NNRoutePayload, for route: String) {
        checkThrown(payload, route: route)
    }

    /// Next's overlay when the route's payload holds a server component's error; gone once it renders without one.
    private func checkThrown(_ payload: NNRoutePayload, route: String) {
        if let thrown = Self.thrown(payload.tree) {
            overlay.show(.fetch, "Server error", thrown) // a tap reopens the sheet once closed
            showWeb(.route, thrown, route: route)
        } else {
            errorWeb.hide(.route)
        }
    }

    /// A server component's thrown error in the payload (not Next's `notFound()`/`redirect()` signals and bailouts).
    private static func thrown(_ nodes: [NNNode]) -> String? {
        for node in nodes {
            switch node {
            case .error(_, let digest, let message):
                if let digest, ["NEXT_", "BAILOUT_", "DYNAMIC_SERVER_USAGE"].contains(where: digest.hasPrefix) { continue }
                return message ?? digest ?? "Error"
            case .element(_, _, _, let c), .client(_, _, _, let c): if let m = thrown(c) { return m }
            case .suspense(let fallback, let c): if let m = thrown(c) ?? thrown(fallback) { return m }
            default: break
            }
        }
        return nil
    }

    func router(_ router: NNRouter, didFail error: Error, for route: String) {
        overlay.busy = false // the page says it could not load
        unshown = nil
        pending = nil
        showCompiling()
        report(.fetch, "Could not refresh \(route)", error)
        // next dev answers a route it cannot compile or render with 500: its page shows why
        if error.localizedDescription.range(of: "→ 5\\d\\d", options: .regularExpression) != nil { showWeb(.route, error.localizedDescription) }
    }

    // MARK: - Next's error overlay (NNDevErrorWeb)

    /// Next's overlay for the current route in a sheet; the dev button's panel keeps the error behind it.
    private func showWeb(_ kind: NNDevErrorWeb.Kind, _ message: String, error: NNDevErrorWeb.JSError? = nil, route: String? = nil, popUp: Bool = true) {
        guard let router, let route = route ?? router.top?.route, let url = URL(string: NNBasePath.server(route), relativeTo: config.server)?.absoluteURL else { return }
        errorWeb.show(kind, url: url, error: error, signature: "\(kind):\(message)", from: router, popUp: popUp)
    }

    /// An error the islands runtime threw: React's uncaught render errors, event handlers, timers (runtime/islands.js,
    /// prelude.js log them as `[island uncaught] Name: message\nstack`, an island's own boundary as `[island <module>] …`).
    /// One the app's own error boundary caught (`[caught <Boundary>] …`) only turns the dev button red (its badge counts
    /// it), as Chrome shows the app's fallback and only the issues badge; a tap on it in the button's panel opens Next's
    /// overlay as a tap on the badge does.
    private func runtimeError(_ error: NNDevErrorWeb.JSError, caught: Bool) {
        overlay.show(.islands, caught ? "Caught error" : error.rejection ? "Unhandled rejection" : "Runtime error", "\(error.name): \(error.message)", open: !caught)
        showWeb(.runtime, error.message, error: error, popUp: !caught)
    }

    /// The error a console line reports and whether an error boundary of the app caught it; nil for other lines.
    static func uncaught(_ msg: String) -> (NNDevErrorWeb.JSError, caught: Bool)? {
        // `[island uncaught]`, `[uncaught]`, `[island <module>]` (the island's own boundary caught it), `[caught <Boundary>]`,
        // `[unhandled rejection]` (dev/rejections.js: Next gets the browser's `unhandledrejection` event)
        guard let prefix = msg.range(of: #"^\[(island .+?|uncaught|caught .+?|unhandled rejection)\] "#, options: .regularExpression) else { return nil }
        let caught = msg.hasPrefix("[caught ")
        let rejection = msg.hasPrefix("[unhandled rejection] ")
        let text = String(msg[prefix.upperBound...])
        let head = text.prefix { $0 != "\n" }
        guard let colon = head.range(of: ": ") else { return (NNDevErrorWeb.JSError(name: "Error", message: String(head), stack: nil, rejection: rejection), caught) }
        return (NNDevErrorWeb.JSError(name: String(head[..<colon.lowerBound]), message: String(head[colon.upperBound...]), stack: text, rejection: rejection), caught)
    }

    // MARK: - Sockets

    /// `next dev`'s HMR socket (devloop.md §3.3): no events arrive while the build has errors.
    private func hmrMessage(_ message: [String: Any]) {
        if otherApp { return }
        switch message["type"] as? String {
        case "isrManifest":
            if let data = message["data"] as? [String: Any] { devWait.observe(data, page: page) }
        case "serverComponentChanges":
            devWait = NNDevWait()
            guard let router else { return }
            router.markStale(except: router.top) // every tab's entries
            router.invalidatePrefetches() // the pages navigations loaded (Next's HMR refresh clears its cache)
            if let top = router.top { router.refresh(top) }
        case "building":
            if !building { compileStart = CACurrentMediaTime() }
            building = true
            showCompiling()
        case "built":
            if building { compiles = (compiles + [(compileStart, CACurrentMediaTime())]).suffix(16) }
            building = false
            showCompiling()
            let errors = (message["errors"] as? [[String: Any]] ?? []).compactMap { $0["message"] as? String }
            if let first = errors.first?.replacingOccurrences(of: "\u{1B}\\[[0-9;]*m", with: "", options: .regularExpression) {
                overlay.show(.build, "Build error", first)
                if first != loggedBuildError { NNDevLog.shared.add("error", first) }
                loggedBuildError = first
                buildFailed = true
                showWeb(.build, first)
            } else {
                defer { buildFailed = false; loggedBuildError = nil }
                overlay.hide(.build)
                // fixed: the sheet goes and the route renders again (a route error goes once it loads cleanly)
                if buildFailed, errorWeb.kind == .build || errorWeb.kind == .route, let router, let top = router.top {
                    errorWeb.hide(.build)
                    router.refresh(top)
                }
            }
        case "serverError":
            let json = (message["errorJSON"] as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
            let text = json?["message"] as? String ?? "see the terminal"
            overlay.show(.build, "Server error", text)
            showWeb(.build, text)
        case "reloadPage":
            serial { await self.reload() }
        default:
            break
        }
    }

    /// A route request waits on next dev (`waiting`) or got its answer: the CLI's prewarmer holds off meanwhile
    /// (dev/prewarm.ts), and the dev button says `Compiling <route>…` while next dev builds (its indicator's word).
    private func wait(_ route: String, _ waiting: Bool) {
        if waiting {
            waits.append(route)
            if visited.contains(page(route)), awaitsContent(route) { pending = (route, CACurrentMediaTime()) }
        } else if let at = waits.firstIndex(of: route) {
            waits.remove(at: at)
            if visited.insert(page(route)).inserted, awaitsContent(route) { unshown = route }
        }
        companion?.send(["type": "route-fetch", "route": route, "waiting": !waits.isEmpty]) // (`route`: the one that changed)
        showCompiling()
    }

    /// A link on the screen: the CLI's prewarmer compiles its page next (dev/prewarm.ts), as a release build prefetches it.
    private func linked(_ route: String) {
        guard links.insert(route).inserted else { return }
        companion?.send(["type": "link", "route": route])
    }

    private func page(_ route: String) -> String {
        router?.bundle?.routeTable?.match(route)?.page.page ?? String(route.prefix { $0 != "?" })
    }

    private func awaitsContent(_ route: String) -> Bool {
        guard let top = router?.top else { return false }
        return top.payload == nil && (top.requestPath ?? top.route) == route
    }

    /// The pill: while next dev builds, and on a page's first visit until its first rows show: next dev compiles a page on
    /// its first request, and with a warm `.next` it says so late or never (Turbopack's `building` comes ~130 ms into a
    /// compile; loading its modules and their first render are not part of it). 0.1 s in, so that a page the prewarmer
    /// compiled does not flash it.
    private func showCompiling() {
        if let unshown, !awaitsContent(unshown) { self.unshown = nil }
        if let pending, !awaitsContent(pending.route) { self.pending = nil }
        let manifest = router?.bundle?.manifest
        let indicator = devWait.indicator(button: Self.goLaunchStep == nil && overlay.buttonVisible,
            compiling: building ? waits.last : nil, first: waits.last { !visited.contains(page($0)) } ?? unshown,
            pending: pending?.route, page: pending.map { page($0.route) },
            staticShell: manifest?.cacheComponents == true || manifest?.staticExport != nil)
        if indicator == .spinner { pending = nil }
        let route: String?
        if case .pill(let path) = indicator { route = path } else { route = nil }
        let remaining = 0.15 - (CACurrentMediaTime() - (pending?.since ?? 0))
        overlay.loading = indicator == .ring && remaining <= 0 && !overlay.isPill
        opening?.cancel()
        opening = nil
        if let route, !building, overlay.compiling == nil {
            let work = DispatchWorkItem { [weak self] in self?.overlay.compiling = route }
            opening = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: work)
        } else {
            overlay.compiling = route
        }
        quietSpinner()
        recheck?.cancel()
        guard unshown != nil || pending != nil else { return }
        let work = DispatchWorkItem { [weak self] in self?.showCompiling() } // (another page may come on top without a render)
        recheck = work
        let delay = indicator == .ring && remaining > 0 ? remaining : 0.25
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    /// The page's centred spinner stays hidden while the dev button says what the wait is.
    private func quietSpinner() {
        router?.screen?.loadingQuiet = overlay.buttonVisible && (pending != nil || opening != nil || overlay.compiling != nil || overlay.isPill)
    }

    /// The tools' window (the in-app inspector goes there too, above the dev button).
    var toolsWindow: UIWindow? { overlay.button.window as? NNDevWindow }

    private func companionMessage(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "styles":
            serial { [weak self] in
                do { try await self?.syncBundle(route: self?.router?.top?.route ?? "/", full: false, push: true) }
                catch { self?.report(.fetch, "Could not reload styles", error) }
            }
        case "islands":
            serial { [weak self] in await self?.reloadIslands() }
        case "islands-patch":
            guard let code = message["code"] as? String, let modules = message["modules"] as? [String] else { return }
            let url = message["url"] as? String // the patch's own name in error frames (the companion maps them by it)
            serial { [weak self] in await self?.applyHotUpdate(code, modules: modules, url: url) }
        case "islands-error":
            overlay.show(.islands, "Build error", message["message"] as? String ?? "")
        case "web-pending":
            webPending = Set(message["modules"] as? [String] ?? [])
            if webPending.isEmpty { router?.retryHeld() }
        case "web":
            if message["css"] as? Bool == true { // the page's CSS only: swapped in place
                NNWebIslands.shared.reloadCss()
                NNDevLog.shared.add("info", "next-native: web islands css changed, swapped in place")
                return
            }
            if let changed = message["changed"] as? [String] { // a save: the islands that render a changed module
                let reloaded = NNWebIslands.shared.reloadPages(changed: Set(changed))
                if reloaded > 0 { NNDevLog.shared.add("info", "next-native: web islands page changed, \(reloaded) web island(s) reloaded") }
                return
            }
            if let modules = message["modules"] as? [String] { // new web islands only: the others keep their pages
                NNWebIslands.shared.reloadPages(of: Set(modules))
                NNDevLog.shared.add("info", "next-native: web islands page has new modules, their islands reloaded")
                return
            }
            NNWebIslands.shared.reloadPages() // WebIslands/: no Fast Refresh inside web islands
            NNDevLog.shared.add("info", "next-native: web islands page changed, web islands reloaded")
        case "reload":
            serial { await self.reload() }
        case "navigate":
            if let path = message["path"] as? String { router?.navigate(path) }
        case "hint":
            if let key = message["key"] as? String, let title = message["title"] as? String {
                overlay.hint(key, title, message["message"] as? String ?? "")
            }
        case "agent":
            guard let reqId = message["reqId"] as? String else { return }
            let method = message["method"] as? String ?? ""
            let params = message["params"] as? [String: Any] ?? [:]
            // no bundle (the error on screen): a call would act on nothing; screenshot shows the error, reload retries it
            if let why = bundleFailure, method != "screenshot", method != "reload" {
                companion?.send(["type": "agent-result", "reqId": reqId, "ok": false, "error": Self.noBundle(why)])
                return
            }
            Task {
                do {
                    let result = try await NNAutomation.perform(method, params)
                    companion?.send(["type": "agent-result", "reqId": reqId, "ok": true, "result": result])
                } catch {
                    companion?.send(["type": "agent-result", "reqId": reqId, "ok": false, "error": error.localizedDescription])
                }
            }
        default:
            break
        }
    }

    /// The agent's answer while the dev bundle has not loaded (Kotlin NNDevClient.noBundle says the same).
    static func noBundle(_ why: String) -> String {
        "the app has no dev bundle (\(why)): it loads it again when the companion has it (the islands build is done), or on `reload`"
    }

    // MARK: - Fast Refresh

    /// A client-component edit: React Fast Refresh in the running context, else a full islands reload.
    private func applyHotUpdate(_ code: String, modules: [String], url: String?) async {
        let t0 = NNJSEngine.now()
        overlay.hide(.islands) // before: errors the update's renders log ("Needs a DOM") stay up
        let (update, waitedMs) = await NNIslandsRuntime.shared.applyHotUpdate(code, modules: modules, url: url)
        switch update {
        case .applied(let remounted, let added):
            errorWeb.hide(.runtime)
            // the app's error.tsx / global-error.js shown for an island's error: the page again (React remounts the
            // failed boundary at a refresh in Chrome; the fix's save is such a refresh)
            let reset = NNIslandsRuntime.shared.resetIslandError()
            // new client modules (a patch, no new bundle): the screens they held mount now, the holds are asked again
            if added {
                hold.reset()
                NNIslandsRuntime.shared.mountHeld()
                router?.retryHeld()
            }
            let ms = NNJSEngine.now() - t0 - (waitedMs > 50 ? waitedMs : 0)
            var note = remounted > 0 ? ", \(remounted) component(s) remounted: hooks changed" : ""
            if added { note += ", new client modules: held screens mounted" }
            if reset { note += ", the error's segment rendered again" }
            if waitedMs > 50 { note += String(format: " (after waiting %.0f ms for a dialog to close)", waitedMs) }
            NNFirstFrame.after { NNDevLog.shared.add("info", String(format: "next-native: fast refresh %@ applied in %.1f ms%@", modules.joined(separator: ", "), ms, note)) }
        case .failed(let message):
            overlay.show(.islands, "Runtime error", message)
            showWeb(.runtime, message, error: NNDevErrorWeb.JSError(name: "Error", message: message, stack: nil))
            NNDevLog.shared.add("error", "next-native: fast refresh \(modules.joined(separator: ", ")): \(message)")
        case .reload(let reason):
            NNDevLog.shared.add("info", "next-native: full reload of the client components: \(reason)")
            await reloadIslands()
        }
    }

    private func reloadIslands() async {
        overlay.hide(.islands) // before: errors the new islands log as they mount stay up
        errorWeb.hide(.runtime)
        do {
            try await syncBundle(route: router?.top?.route ?? "/", full: true)
            bundleFailure = nil
        } catch {
            report(.fetch, "Could not reload client components", error)
        }
    }

    /// A held module (NNModuleHold): the companion answers once the islands rebuild next dev's new manifest started
    /// is done. With it, the islands reload once (as on its `islands` message: whichever comes first; the other finds
    /// nothing new). Without it, or when the reloaded islands still lack it, the held islands mount again and show
    /// the error with the companion's reason (the build error).
    /// The dev button spins meanwhile: a held screen whose page is all client components (a "use client" layout) has no
    /// server content to show.
    fileprivate func ensure(_ ref: String, generation: Int) {
        holding += 1
        overlay.busy = true
        Task { [weak self] in
            var why: String?
            var patch = false
            do {
                let query = ref.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ref
                let o = try JSONSerialization.jsonObject(with: try await self?.get("islands/ensure?module=" + query, timeout: 600) ?? Data()) as? [String: Any]
                patch = o?["patch"] as? Bool == true
                if o?["present"] as? Bool != true { why = o?["error"] as? String ?? "the companion does not have it" }
            } catch {
                why = "the companion did not answer: \(error.localizedDescription)"
            }
            let (answer, viaPatch) = (why, patch)
            self?.serial { [weak self] in await self?.held(ref, generation: generation, why: answer, patch: viaPatch) }
        }
    }

    /// The companion's answer for a held module (`answer` nil = present). `patch`: it came as a patch, sent over the
    /// socket before this answer: applied, it mounts the screen (applyHotUpdate) and this generation is over; not applied
    /// 2 s later, the islands reload as without one.
    private func held(_ ref: String, generation: Int, why answer: String?, patch: Bool) async {
        defer { holding -= 1; overlay.busy = holding > 0 }
        guard hold.generation == generation else { return } // the islands changed meanwhile (a bundle, or the patch)
        if answer == nil, patch {
            holding += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
                self?.serial { [weak self] in await self?.held(ref, generation: generation, why: nil, patch: false) }
            }
            return
        }
        var why = answer
        if why == nil {
            do { try await syncBundle(route: router?.top?.route ?? "/", full: true) } catch { report(.fetch, "Could not reload client components", error) }
            if hold.generation != generation { return }
            why = "the companion's islands bundle has it, the one this app loaded does not"
        }
        hold.fail(ref, why ?? "")
        if let bundle = router?.bundle { NNIslandsRuntime.shared.reload(bundle: bundle, preserving: router?.top?.screen) }
        router?.retryHeld() // (a push held on it shows its page now, with the error)
    }

    private func hello() {
        let env = ProcessInfo.processInfo.environment
        companion?.send([
            "type": "hello",
            "device": env["SIMULATOR_DEVICE_NAME"].map { "\($0) (Simulator)" } ?? UIDevice.current.name,
            "os": "iOS \(UIDevice.current.systemVersion)",
            "app": Bundle.main.bundleIdentifier ?? "",
            "route": router?.top?.route ?? "/",
        ])
        flushLogs()
    }

    /// Sends the log entries the companion has not seen (also those logged before it connected).
    private func flushLogs() {
        guard let companion, companion.isOpen else { return }
        let log = NNDevLog.shared
        for entry in log.entries.suffix(log.total - sentLogs) {
            companion.send(["type": "log", "level": entry.level, "msg": entry.msg])
        }
        sentLogs = log.total
    }

    /// The dev button stays over the app's views and above the tab bar.
    func routerDidLayoutTabBar(_ router: NNRouter) {
        overlay.raise()
    }

    /// A web island joined or left the window: the dev button counts and lists the screen's islands the DOM scan made (not "use web" or
    /// config ones: those were chosen), each logged once.
    func webIslandsChanged() {
        guard !islandsPending else { return }
        islandsPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            islandsPending = false
            let modules = NNWebIslands.shared.bundle?.manifest.web?.modules ?? [:]
            var islands: [NNDevOverlay.Island] = []
            for view in NNWebIslandView.live.allObjects where view.window != nil {
                guard let why = modules[view.module], why.hasPrefix("auto: ") else { continue }
                let name = view.module.replacingOccurrences(of: "[project]/", with: "")
                if islands.contains(where: { $0.name == name }) { continue }
                islands.append(.init(name: name, why: "needs a DOM: " + why.dropFirst(6)))
                if noticed.insert(name).inserted {
                    NNDevLog.shared.add("warn", "Web island: \(name) needs a DOM (\(why.dropFirst(6))), so it renders in a WKWebView. "
                                        + "Add \"use web\" to say so, or a .native.tsx variant to keep it native.")
                }
            }
            overlay.update(islands.sorted { $0.name < $1.name })
        }
    }

    /// A problem the dev overlay shows (a provider refusing the sign-in sheet: NNAuthSheet.refused).
    func notice(_ title: String, _ message: String) {
        NNDevLog.shared.add("warn", "\(title): \(message)")
        overlay.show(.fetch, title, message)
    }

    /// The dev button's state for the agent tree.
    var devInfo: [String: Any] {
        var info = overlay.info
        if NNHighlight.shared.isOn { info["highlight"] = NNHighlight.shared.info }
        return info
    }

    /// The dev button in window points (the highlight's legend keeps away from it); nil when it is not installed.
    var devButtonFrame: CGRect? { overlay.button.window == nil ? nil : overlay.button.convert(overlay.button.bounds, to: nil) }

    /// The dev button and its open menu in window points (the highlight draws nothing there: they stay above it).
    var devToolFrames: [CGRect] { overlay.surfaces.map { $0.convert($0.bounds, to: nil).insetBy(dx: -2, dy: -2) } }

    private var noticed: Set<String> = []
    private var islandsPending = false

    /// `server`: the companion for the dev bundle's requests (default: next dev).
    private func report(_ kind: NNDevOverlay.Kind, _ title: String, _ error: Error, server: URL? = nil) {
        failed = true
        let message = (server.map { Self.unreachable(error, server: $0, phone: Self.phone, companion: true) } ?? describe(error)) ?? error.localizedDescription
        overlay.show(kind, title, message)
        NNDevLog.shared.add("error", "\(title): \(message)")
        if launchMarks != nil, let step = Self.goLaunchStep { Self.goLaunchStep = nil; step("failed") }
    }

    func describe(_ error: Error) -> String? { Self.unreachable(error, server: config.server, phone: Self.phone) }

    #if targetEnvironment(simulator)
    private static let phone = false
    #else
    private static let phone = true
    #endif

    /// Why the dev servers could not be reached, with the fix (Android NNDevClient.unreachable): refused = the Mac
    /// answered and nothing listens (next dev, or next-native dev with the companion, is not running); a phone that gets
    /// no answer at all is on another network or lacks the Local Network permission. nil: another error.
    nonisolated static func unreachable(_ error: Error, server: URL, phone: Bool, companion: Bool = false) -> String? {
        let e = error as NSError
        guard e.domain == NSURLErrorDomain else { return nil }
        let command = "npx next-native dev ios\(phone ? " --device" : "")"
        let start = companion ? "Start it with \(command)." : "Start it with \(command) (or npm run dev)."
        let host = server.host ?? "the Mac"
        switch e.code {
        case NSURLErrorCannotConnectToHost:
            return companion ? "next-native dev is not running (no companion at \(server.absoluteString)). \(start)"
                : "next dev at \(server.absoluteString) is not running. \(start)"
        case NSURLErrorNotConnectedToInternet where "\(e)".contains("Local network prohibited"):
            return "This app may not use the local network, so it cannot reach \(server.absoluteString). Allow it in Settings › Privacy & Security › Local Network, then try again."
        case NSURLErrorTimedOut, NSURLErrorCannotFindHost, NSURLErrorNetworkConnectionLost, NSURLErrorNotConnectedToInternet:
            guard phone else { return nil }
            return "This iPhone cannot reach the Mac at \(host) (\(server.absoluteString)): is it on the same Wi-Fi as the Mac, and is Local Network on for this app (Settings › Privacy & Security › Local Network)? If the server stopped: \(start)"
        default:
            return nil
        }
    }

    /// Stable per install: the companion replaces a reconnecting device's socket by this id.
    private static let deviceId: String = {
        if let id = UserDefaults.standard.string(forKey: "NNDeviceId") { return id }
        let id = "ios-" + UUID().uuidString.prefix(8).lowercased()
        UserDefaults.standard.set(id, forKey: "NNDeviceId")
        return id
    }()
}
/// A client module a screen needs and the loaded dev islands lack: a route's first visit races the islands rebuild
/// next dev's new manifest started (a package's client component). Its island holds (renders nothing) while the
/// companion waits for that rebuild (NNDevClient.ensure); asked again once that failed, it says why. Any thread.
final class NNModuleHold: @unchecked Sendable {
    private let lock = NSLock()
    private var asked: Set<String> = []
    private var failed: [String: String] = [:]
    private var _generation = 0
    /// Bumped when the islands change: what was asked and failed before is asked again.
    var generation: Int { lock.withLock { _generation } }

    /// "" = hold; `ask` runs once per module and islands generation. Else why it fails.
    func answer(_ ref: String, ask: (Int) -> Void) -> String {
        let (why, generation, first) = lock.withLock { (failed[ref], _generation, asked.insert(ref).inserted) }
        if let why { return why }
        if first { ask(generation) }
        return ""
    }

    func fail(_ ref: String, _ why: String) { lock.withLock { failed[ref] = why.isEmpty ? "it did not come" : why } }

    func reset() { lock.withLock { asked = []; failed = [:]; _generation += 1 } }
}
#endif

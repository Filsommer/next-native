// OTA by deployment, the app's side (SPEC §15, §6): which deployment the app runs,
// when it adopts a new one, and how its requests are pinned. The files and the rules are NNDeploymentStore.swift.
//
//   cold launch    the state is read before the first frame (no network): a new binary starts from its embedded
//                  deployment, a deployment with a recorded crash while armed (its first render or 2 s after its first frame
//                  or a switch) is reverted (twice: not adopted again until the server moves on), a prepared (pending)
//                  one is adopted now, and a deployment whose files are not all on the device (a damaged initial shell
//                  included) gives way to the last complete one; the foreground scene arms the crash guard before the
//                  first render of a deployment adopted over the air; the first frame shows the current deployment's
//                  initial shell, its holes filled from the server
//   first frame    the latest check: the route tree of the page shown, unpinned, with the app's cookies (~0.3 KB). Another
//                  key → prepare it (manifest, missing blobs, initial shell); done before the user's first input, with
//                  nothing presented, within 2 s → switch in place (the screen re-renders from it), else it is pending
//   resume         after more than `updates.resumeMinutes` (30) in the background (a clock that runs while the device
//                  sleeps): a pending deployment is adopted before the first input, then the same check
//   in a session   nothing changes by itself: requests are pinned to the current deployment (`x-deployment-id`,
//                  `__vdpl`) where the host can pin (a deploymentId); a payload another deployment rendered (no pinning, a
//                  pin past its max age) is never rendered and a Server Action the server does not know fails as on the
//                  web: that deployment is prepared and pending (`answered`, `actionNotFound`), and the user is asked
//                  ("A new version is available", Reload: `reload`). The web makes a hard navigation here; the app asks,
//                  unless a tap waits for that answer with nothing of the user's held (G2: the tapped page opens from the
//                  new deployment at once) or it is a tap with work held or a Server Action (G1: "Update to continue")
//   required       a deployment whose `updates.requiredBefore` is later than the running one's `builtAt`: switched at
//                  the safe point, else the "Update required" card
// Every automatic switch in place goes through one rule, `NNDeploymentPolicy.arrival` (`switchNow`): the launch or resume
// window before the first input with nothing presented (`safePoint`), or G2; the only other switch in place is the user's
// Reload. The app can draw each case itself and defer updates (next-native/updates: `NNUpdatesModule`, `reconcile`).
// is the contract the twins and the JS package share.
// Network work runs on the store's serial queue with completion handlers (smaller code than async functions).

import JavaScriptCore
import UIKit
import yoga

@MainActor
final class NNDeployments {
    static let shared = NNDeployments()

    /// Set by the launch (preload thread, before main reads it): nil for dev bundles and bundles without a deployment.
    nonisolated(unsafe) private(set) static var store: NNOTAStore?
    /// The embedded bundle (its prerendered payloads are the binary's deployment). A launch that runs a deployment adopted
    /// over the air reads only its manifest (`embeddedManifest`): the rest (style table, module map, fonts) is read the
    /// first time it is asked for, on the store's queue after the first frame (`launched`), or by a switch to it.
    nonisolated static var embedded: NNBundle? {
        embeddedLock.withLock {
            if embeddedBundle == nil, let (root, manifest) = embeddedSource { embeddedBundle = try? NNBundle(root: root, manifest: manifest) }
            return embeddedBundle
        }
    }
    nonisolated(unsafe) private static var embeddedBundle: NNBundle?
    nonisolated(unsafe) private static var embeddedSource: (URL, NNManifest)?
    nonisolated private static let embeddedLock = NSLock()
    /// The embedded bundle's manifest (set by the launch, before main reads it).
    nonisolated(unsafe) private(set) static var embeddedManifest: NNManifest?
    /// What the launch did ("reset", "revert", "pending", "fallback", "none"), for the log.
    nonisolated(unsafe) private static var launchOutcome = "none"
    /// The key requests are pinned to; nil when the current deployment cannot be pinned (a build id) or in dev. Written
    /// at a switch (main) while any thread's requests read it (`pin`, `decorate`: image queues): under `pinLock`.
    nonisolated private(set) static var pinnedKey: String? {
        get { pinLock.withLock { pinned.key } }
        set { pinLock.withLock { pinned.key = newValue } }
    }
    nonisolated(unsafe) private static var pinned: (key: String?, server: URL?) = (nil, nil)
    private static let pinLock = NSLock()

    private weak var router: NNRouter?
    /// The launch or resume window: started at the first frame / the return to the foreground.
    private var windowStart: Double?
    private var firstInput: Double?
    /// When the app went to the background (ns, CLOCK_MONOTONIC: it runs while the device sleeps; CACurrentMediaTime
    /// does not, so a night in a drawer would count as minutes).
    private var backgroundAt: UInt64?
    /// The last latest check (whether its key came from the deployment id header, and when) and the callers waiting
    /// for a running one.
    /// The latest check's answer; `redirected`: the path the server redirected for this user (the check sends the app's
    /// cookies), whose bundled page then loads from the server.
    private var latest: (check: NNPrefetcher.DeploymentCheck, pinnable: Bool, at: Double, redirected: String?)?
    private var waiting: [(NNPrefetcher.DeploymentCheck) -> Void] = []
    /// Keys being prepared: per key the strongest reason a caller gave (`rank`: a Reload forces the switch, an answer or
    /// action asks the user when it is refused) and what to run if it cannot be adopted (a page with nothing to show: its
    /// error).
    private var adopting: [String: (reason: String, failures: [() -> Void])] = [:]
    /// Deployments refused for integrity (NNOTASigning, a blob not matching its name), by key: why, for the error page.
    private var refusals: [String: String] = [:]
    /// Why deployment `key` was refused for integrity, if it was (NNServerHints.unadoptable).
    func refusal(_ key: String?) -> String? { key.flatMap { refusals[$0] } }
    /// "A new version is available — Reload": shown while a deployment the server answered with is pending
    /// (`promptWanted`), unless the app draws it or a screen defers updates (`reconcile`).
    private(set) var prompt: NNReloadPrompt?
    private var promptWanted = false
    /// The page on top that waits for a navigation's answer another deployment gave (`answered(by:)`): G2 / G1.
    private weak var awaitingAnswer: NNPage?
    /// The session cannot go on with its deployment: `gone` (G1) or `required` (the card), and the deployment it needs.
    private var mustUpdate: (reason: String, key: String)?
    /// The built-in "Update required" card and G1's Server Action card (presented) while they show.
    private(set) var requiredCard: NNUpdateCard?
    private(set) weak var goneAlert: UIViewController?
    /// First-launch splash hold state: active while holding the native splash on a newly installed binary.
    private var holdingFirstLaunch = false
    private var firstLaunchGen = 0
    private var firstLaunchRoute: String?
    private var firstLaunchRetryCard: NNUpdateCard?
    /// next-native/updates `configure`: the cases the app draws itself ("ready", "required", "store") and whether a
    /// screen defers updates. Reset when the JS context is replaced (`contextReplaced`): the new one registers again.
    private(set) var handled: Set<String> = []
    private(set) var deferred = false
    private var observing = false
    /// The deployment this cold launch armed when its scene connected (a healthy run then clears its strikes), and the
    /// crash guard's latest arming (a healthy mark scheduled for an earlier one does not clear a later one).
    nonisolated(unsafe) private static var armedLaunch: String?
    private static var launchArmed = false
    private var armings = 0

    /// The OTA requests' session: no cookies (a `__vdpl` cookie would pin the latest check), no cache, no redirects.
    nonisolated private static let session: URLSession = {
        let config = NNOTAStore.sessionConfiguration(userAgent: NNWebPlatformIOS.userAgent)
        return URLSession(configuration: config, delegate: NNNoRedirectsOTA.shared, delegateQueue: nil)
    }()

    // MARK: - Launch (preload thread)

    /// The bundle of the first frame: the embedded one, or the deployment the store says the app runs.
    nonisolated static func launchBundle(root: URL) throws -> NNBundle {
        let manifest = try NNBundle.readManifest(root)
        guard manifest.mode == "release", root == NNBundle.embeddedRoot, let key = manifest.deployment ?? manifest.buildId,
              let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        else { return try NNBundle(root: root, manifest: manifest) }
        embeddedManifest = manifest
        embeddedLock.withLock { embeddedSource = (root, manifest) }
        NNLaunch.mark("embeddedRead")
        let store = NNOTAStore(dir: support.appendingPathComponent("next-native/ota"), embeddedRoot: root, embeddedKey: key,
                               embeddedFiles: manifest.embeddedFiles, trust: NNOTASigning.Trust(manifest.signing), embeddedSeq: manifest.seq,
                               nextSupported: manifest.nextSupported, embeddedRoutes: manifest.routes)
        self.store = store
        var s = store.state
        let before = s
        let failure = s.attempt == nil ? 0 : NNStartupFailure(store.dir.appendingPathComponent("startup.crash").path)
        launchOutcome = NNDeploymentPolicy.launch(&s, binary: NNRuntime.binary + " " + key, embedded: key,
                                                   failedAttempt: failure == 0 ? nil : String(failure))
        if NNDeploymentPolicy.fallback(&s, embedded: key, complete: store.runs) { launchOutcome = "fallback" }
        // rollback protection: never older than the deployment the binary embeds (`build --server-deployment` embeds a
        // signed one with its seq; a build of this machine's code has none)
        if let seq = manifest.seq, seq > s.seq ?? 0 { s.seq = seq }
        NNLaunch.mark("storeRead")
        // an adopted deployment's bundle from the embedded folder and manifest: the embedded style table, module map and
        // fonts are not read at this launch (the module map only for a deployment without pages of its own)
        let build = { (key: String) in
            store.manifest(key).flatMap {
                try? NNBundle(root: root, embedded: manifest, deployment: $0, store: store, origin: manifest.serverUrl.flatMap(URL.init(string:)),
                              embeddedMap: NNBundle.readModuleMap(root, manifest))
            }
        }
        var ota: NNBundle?
        if let current = s.current, current != key {
            ota = build(current)
            if ota == nil { // unreadable after all (a file damaged on disk: fetched again by the next prepare): the last one that reads
                if let m = store.manifest(current) { store.discardDamaged(m) }
                if let previous = s.previous, previous != current, previous != key, store.runs(previous) { ota = build(previous) }
                s.current = ota?.key ?? key
                s.previous = nil
                s.pending = nil
                s.switchedAt = nil
                launchOutcome = "fallback"
            }
        }
        if s != before { store.state = s }
        let current: NNBundle
        if let ota {
            NNBundle.registerApp(root: root, manifest: manifest)
            current = ota
        } else {
            current = try NNBundle(root: root, manifest: manifest)
            embeddedLock.withLock { embeddedBundle = current }
        }
        pinnedKey = current.pinnable ? current.key : nil
        serverOrigin = current.origin // the first frame's image requests are pinned (`decorate`)
        return current
    }

    /// The stored initial shell of `bundle`'s deployment did not parse at launch: deleted (the deployment is incomplete:
    /// the launch falls back, the next check fetches it again). Returns whether there was one to delete.
    nonisolated static func discardShell(of bundle: NNBundle) -> Bool {
        guard bundle.store != nil, let key = bundle.key, let store else { return false }
        return store.discardShell(key)
    }

    /// The scene connects, before the first render (NNLaunch.rootController, after the preload): from here a crash counts
    /// against a deployment adopted at this launch or over the air (`NNDeploymentPolicy.arm`). A launch without a scene
    /// (a push, a background refresh, a prewarmed process: UIKit connects no scene for them) is not armed. The
    /// application state cannot tell more here: it is `.background` in `scene(_:willConnectTo:)` of a foreground launch
    /// too (iOS 26.4). Returns false when the guard could not be written (a full disk): a crash could not be recorded,
    /// so the launch runs the embedded deployment instead (`runEmbedded`).
    static func sceneConnected() -> Bool {
        guard let store, !launchArmed else { return true } // the launch's first scene only (another window is no launch)
        launchArmed = true
        var armed = false
        let attempt = UInt64.random(in: 1...UInt64.max)
        let saved = store.update {
            armed = NNDeploymentPolicy.arm(&$0, embedded: store.embeddedKey, now: Date().timeIntervalSince1970, attempt: String(attempt))
        }
        if armed { armedLaunch = store.state.current }
        return !armed || saved && NNStartupArm(store.dir.appendingPathComponent("startup.crash").path, attempt)
    }

    /// The crash guard could not be armed (`sceneConnected`): this launch runs the binary's own deployment, which needs
    /// no guard. In memory only: state.json keeps what it has for a launch that can write it, and nothing is adopted
    /// meanwhile (`switchNow` needs the guard on disk too).
    static func runEmbedded() -> NNBundle? {
        guard let store, let embedded else { return nil }
        store.runEmbeddedForLaunch()
        armedLaunch = nil
        launchOutcome = "unwritable"
        pinnedKey = embedded.pinnable ? embedded.key : nil
        serverOrigin = embedded.origin
        return embedded
    }

    /// The first frame's payload when the app runs a deployment adopted over the air: its initial route's static shell.
    nonisolated static func initialPayload(route: String, bundle: NNBundle) -> Data? {
        guard bundle.store != nil, let key = bundle.key, route == bundle.manifest.initialRoute else { return nil }
        return store?.initialPayload(key)
    }

    // MARK: - JS (`__nnHost.deployment()`, `__nnHost.native`)

    /// Before islands.js evaluates (any thread): the deployment's registry, id map and Server Action ids, and what the
    /// binary has natively (`hasNative()`, next-native/platform: module names in lower case).
    nonisolated static func install(on engine: NNJSEngine, bundle: NNBundle, modules: [String], startupRoute: String? = nil) {
        var features = modules.map { $0.lowercased() } + ["tabbar", "sheet", "menu", "toast", "webview"]
        if #available(iOS 26, *) { features.append("glass") }
        var native: [String: Any] = ["features": features.sorted(), "runtime": ["platform": "ios", "abi": NNRuntime.abi, "build": Int(NNRuntime.build).map { $0 as Any } ?? NNRuntime.build,
                                                         "version": NNRuntime.version]]
        native["startupRoute"] = startupRoute
        var host: [String: Any] = ["native": native]
        if let registry = bundle.manifest.registry {
            let data: [String: Any] = ["registry": registry, "actions": bundle.manifest.actions ?? [:], "idMap": bundle.moduleMap?.idMap(for: registry) ?? [:]]
            let deployment: @convention(block) () -> [String: Any] = { data }
            host["deployment"] = deployment
        }
        engine.install("__nnHost", host)
    }

    // MARK: - Requests (any thread)

    /// Pins a request to the app's server to the current deployment (`x-deployment-id`, when the host can pin).
    nonisolated static func pin(_ request: inout URLRequest) {
        // URLSession's defaults were frozen at creation. Use the hinge state at request time.
        request.setValue(NNRuntime.appHeader, forHTTPHeaderField: "X-Next-Native")
        if let key = pinnedKey { request.setValue(key, forHTTPHeaderField: "x-deployment-id") }
    }

    /// Requests to the app's server that do not go through NNRouteFetch's session (images, public files, captions,
    /// animations): its runtime headers and the pin (the `__vdpl` cookie also pins them, on hosts that read it).
    nonisolated static func decorate(_ request: inout URLRequest) {
        guard identify(&request) else { return }
        pin(&request)
    }

    /// `x-nn-runtime` and `X-Next-Native` on a request to the app's server (the deployment's, else the one the app
    /// talks to: the dev server in dev, also before the launch's first frame); true when it is one. Islands' fetch()
    /// and WebSockets, the sign-in hand-back.
    @discardableResult
    nonisolated static func identify(_ request: inout URLRequest) -> Bool {
        // (a WebSocket's ws: / wss: is the origin's http: / https:)
        let scheme = request.url?.scheme.map { ["ws": "http", "wss": "https"][$0.lowercased()] ?? $0.lowercased() }
        guard let url = request.url, let server = serverOrigin ?? NNWebPlatformIOS.appOrigin, scheme == server.scheme?.lowercased(),
              url.host == server.host, url.port == server.port else { return false }
        for (name, value) in NNRuntime.serverHeaders { request.setValue(value, forHTTPHeaderField: name) }
        return true
    }

    /// The server `decorate` adds headers for (`pinLock`, as `pinnedKey`).
    nonisolated private static var serverOrigin: URL? {
        get { pinLock.withLock { pinned.server } }
        set { pinLock.withLock { pinned.server = newValue } }
    }

    /// The `__vdpl` cookie pins what does not go through `pin` (islands' fetch(), form posts) on hosts that read it.
    private static func pinCookie(_ bundle: NNBundle) {
        serverOrigin = bundle.origin
        guard let origin = bundle.origin, let host = origin.host else { return }
        let storage = HTTPCookieStorage.shared
        for cookie in storage.cookies(for: origin) ?? [] where cookie.name == "__vdpl" { storage.deleteCookie(cookie) }
        if let key = pinnedKey, let cookie = HTTPCookie(properties: [.name: "__vdpl", .value: key, .domain: host, .path: "/"]) {
            storage.setCookie(cookie)
        }
    }

    // MARK: - Checks

    /// `NNBench` launches (the launch benches) never hold the first launch.
    private static let benchLaunch = UserDefaults.standard.bool(forKey: "NNBench") || ProcessInfo.processInfo.environment["NNBench"] == "1"

    /// The binary's own `updates.firstLaunch` / `firstLaunchTimeout` (tests: `-NNFirstLaunch`, `-NNFirstLaunchTimeout`).
    private var firstLaunchMode: String? {
        NNAppShell.testArgument("NNFirstLaunch") ?? Self.embeddedManifest?.updates?.firstLaunch
    }

    private var firstLaunchTimeoutMs: Double? {
        NNAppShell.testArgument("NNFirstLaunchTimeout").flatMap(Double.init) ?? Self.embeddedManifest?.updates?.firstLaunchTimeout
    }

    /// Before the first frame (`NNSplash.install`): this launch holds the splash for the first launch's check
    /// (docs/guides/updates.md "just installed"). `launched` holds only when the splash does.
    func willHoldFirstLaunch() -> Bool {
        guard let store = Self.store, let router = NNAppShell.router, router.dev == nil, router.bundle?.origin != nil else { return false }
        if holdingFirstLaunch { return true } // (a window made again meanwhile)
        guard self.router == nil else { return false } // once per launch
        return NNDeploymentPolicy.holdsFirstLaunch(outcome: Self.launchOutcome, firstLaunch: firstLaunchMode,
                                                   firstLaunchPending: store.state.firstLaunchPending, hasServer: true,
                                                   bench: Self.benchLaunch, timeoutMs: firstLaunchTimeoutMs)
    }

    /// The hold's one deadline from its start (`updates.firstLaunchTimeout`, default 1.5 s): the check and the download
    /// both fit in it or the app shows what it has. require-latest: while the check or a prepare runs at the deadline,
    /// the hold (spinner, or the busy card after Try again) continues until it ends ("wait").
    private func scheduleFirstLaunchTimer() {
        firstLaunchGen += 1
        let gen = firstLaunchGen
        DispatchQueue.main.asyncAfter(deadline: .now() + NNDeploymentPolicy.firstLaunchWait(timeoutMs: firstLaunchTimeoutMs)) { [weak self] in
            guard let self, self.holdingFirstLaunch, self.firstLaunchGen == gen else { return }
            self.endFirstLaunch(reason: "timeout")
        }
    }

    /// The splash's 30 s cap (NNSplashOverlay): whether it may leave. A hold the cap ends reveals (fallback: the launch
    /// window closes, as at the deadline); require-latest's never shows the embedded UI: the splash stays while the check
    /// or a prepare runs, else under the retry card.
    func splashCapReached() -> Bool {
        guard holdingFirstLaunch else { return true }
        endFirstLaunch(reason: "cap")
        return !holdingFirstLaunch
    }

    private func endFirstLaunch(reason: String) {
        guard holdingFirstLaunch else { return }
        let action = NNDeploymentPolicy.firstLaunchEnd(mode: firstLaunchMode, reason: reason, working: !waiting.isEmpty || !adopting.isEmpty)
        log("first-launch-end", "\"reason\":\"\(reason)\",\"action\":\"\(action)\"")
        if action == "wait" {
            if reason == "timeout" { scheduleFirstLaunchTimer() }
            return
        }
        firstLaunchGen += 1
        if action == "retry" {
            if let card = firstLaunchRetryCard {
                card.busy = false
            } else if let window = NNSplash.hostWindow ?? router?.view.window {
                let appName = Self.embeddedManifest?.app?.name ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String) ?? "this app"
                let card = NNUpdateCard(title: "Connect to the internet", text: "An internet connection is needed to finish setting up \(appName).",
                                        button: "Try again", symbol: "wifi.exclamationmark",
                                        failureText: "Still no connection. Check your network and try again.", backdrop: .canvas,
                                        busyOnTap: false) { [weak self] in self?.retryFirstLaunch() }
                card.show(in: window)
                firstLaunchRetryCard = card
            }
            return
        }
        holdingFirstLaunch = false
        Self.store?.update { if $0.firstLaunchPending { $0.firstLaunchPending = false } }
        let card = firstLaunchRetryCard
        firstLaunchRetryCard = nil
        // the launch window is over: a deployment ready after the reveal pends for the next cold launch or resume window,
        // never swapped in under the user's eyes (no prompt either: a launch check's arrival never asks); 0: a window
        // long closed (nil would be an open one: `safePoint`)
        windowStart = 0
        // adopted: the card (after Try again) and the splash leave once the adopted screen's frame is drawn, never
        // uncovering the embedded UI for a frame
        if reason == "adopted" {
            NNFirstFrame.after { card?.removeFromSuperview(); NNSplash.resolveFirstLaunch() }
        } else {
            card?.removeFromSuperview()
            NNSplash.resolveFirstLaunch()
        }
    }

    private func retryFirstLaunch() {
        guard holdingFirstLaunch else { return }
        firstLaunchRetryCard?.busy = true
        scheduleFirstLaunchTimer()
        check("launch", route: firstLaunchRoute)
    }

    /// After the launch's first frame (release, with a server). `route`: the route the app opened (a launch redirect may
    /// have moved the page shown since: the check asks what the app asked, as a browser's document request did).
    func launched(_ router: NNRouter, route: String) {
        guard let store = Self.store, router.dev == nil, let bundle = router.bundle, bundle.origin != nil else { return }
        self.router = router
        windowStart = CACurrentMediaTime()
        firstInput = nil
        Self.pinCookie(bundle)
        let state = store.state
        var fields = "\"outcome\":\"\(Self.launchOutcome)\",\"current\":\"\(bundle.key ?? "")\",\"embedded\":\"\(store.embeddedKey)\","
            + "\"armed\":\(state.switchedAt ?? -1)"
        if Self.launchOutcome == "revert", let key = state.bad.last {
            fields += ",\"reverted\":\(Self.quote(key)),\"strikes\":\(state.bad.filter { $0 == key }.count)"
        }
        log("launch", fields)
        if state.switchedAt != nil { markHealthySoon() }
        observe()
        // off the main thread, before the check's prepare (the store's queue): the stored blobs are checked against their
        // names (one damaged on disk is deleted: a launch falls back, a prepare fetches it again); after a new binary's
        // reset the old deployments' files are evicted (else eviction follows a healthy switch only: a prepare that
        // failed and a deployment a launch fell back from keep their files for the next attempt, which fetches only what
        // is missing)
        let reset = Self.launchOutcome == "reset"
        store.queue.async {
            let damaged = store.discardDamaged()
            if reset { store.evict() }
            if damaged > 0 { DispatchQueue.main.async { self.log("damaged", "\"blobs\":\(damaged)") } }
            _ = Self.embedded // a launch on an adopted deployment read only its manifest: built here, not by a switch on main
        }
        if NNSplash.holdsFirstLaunch {
            holdingFirstLaunch = true
            firstLaunchRoute = route
            if firstLaunchMode == "require-latest", !store.state.firstLaunchPending {
                store.update { $0.firstLaunchPending = true }
            }
            log("first-launch-hold", "\"mode\":\"\(firstLaunchMode ?? "fallback")\",\"waitMs\":\(Int(NNDeploymentPolicy.firstLaunchWait(timeoutMs: firstLaunchTimeoutMs) * 1000))")
            scheduleFirstLaunchTimer()
        }
        check("launch", route: route)
    }

    /// The user touched, scrolled, pressed a key or typed (NNApplication.sendEvent, any window of the app; text typed on
    /// the software keyboard, the keyboard shown, VoiceOver's focus moved: `observe`; DEBUG: NNTestScript's taps and
    /// keystrokes): the window for an automatic switch in place is over.
    func userInput() {
        guard !holdingFirstLaunch else { return }
        if windowStart != nil, firstInput == nil { firstInput = CACurrentMediaTime() }
    }

    /// The deployment that answers this app's requests: the pinned one, else what the server runs now (the latest
    /// check, shared with a running one and reused for Next's static stale time). For `revalidateBundled`.
    /// A route the server redirected for this user answers `.unknown`: its page loads from the server, which redirects.
    func answering(route: String, _ done: @escaping (NNPrefetcher.DeploymentCheck) -> Void) {
        if let key = Self.pinnedKey { return done(.build(key)) }
        latest(route: route) { [weak self] check in
            done(self?.latest?.redirected == Self.checkPath(route) ? .unknown : check)
        }
    }

    private static func checkPath(_ route: String) -> String { String(route.prefix { $0 != "?" && $0 != "#" }) }

    /// The latest check: `GET <route>?_rsc=…&_nnc=<ms>` for the route tree (never answered by a URL-keyed cache), unpinned, with the app's cookies for the server but not
    /// the pin (NNOTAStore.latestCookieHeader): the server answers as it answers this user. The key is
    /// `x-nextjs-deployment-id`, else the payload's build id (Next's own rule). An answer is reused for Next's static
    /// stale time (5 min); callers that need a fresh one clear `latest` first.
    private func latest(route: String, _ done: @escaping (NNPrefetcher.DeploymentCheck) -> Void) {
        if let latest, CACurrentMediaTime() - latest.at < 300 { return done(latest.check) }
        waiting.append(done)
        if waiting.count == 1 { askLatest(route) }
    }

    private func askLatest(_ route: String) {
        guard let origin = router?.bundle?.origin else { return answered(.unreachable, pinnable: false) }
        let path = Self.checkPath(route)
        // a static export's host: the route's `.txt` file (it answers `?_rsc` with the HTML, which names no build)
        let export = router?.bundle?.manifest.staticExport
        let headers = export != nil ? [:] : ["RSC": "1", "Next-Router-Prefetch": "1", "Next-Router-Segment-Prefetch": "/_tree"]
        let target = export.map { NNOTAStore.latestExportCheckURLPath(path, export: $0) } ?? NNOTAStore.latestCheckURLPath(path, rsc: NNPrefetcher.cacheBustingParam(headers))
        var request = NNOTAStore.request(URL(string: target, relativeTo: origin)?.absoluteURL ?? origin)
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        // the session keeps no cookies; the store's for this URL go as a header (the server's only: they match its host)
        if let url = request.url, let cookie = NNOTAStore.latestCookieHeader(HTTPCookieStorage.shared.cookies(for: url) ?? []) {
            request.setValue(cookie, forHTTPHeaderField: "Cookie")
        }
        Self.session.dataTask(with: request) { data, response, _ in
            var answer = (check: NNPrefetcher.DeploymentCheck.unreachable, pinnable: false, redirected: false)
            if let http = response as? HTTPURLResponse {
                let a = NNOTAStore.latestAnswer(status: http.statusCode, body: data) { http.value(forHTTPHeaderField: $0) }
                answer = (a.key.map { .build($0) } ?? .unknown, a.pinnable, a.redirected)
            }
            DispatchQueue.main.async { self.answered(answer.check, pinnable: answer.pinnable, redirected: answer.redirected ? path : nil) }
        }.resume()
    }

    private func answered(_ check: NNPrefetcher.DeploymentCheck, pinnable: Bool, redirected: String? = nil) {
        latest = (check, pinnable, CACurrentMediaTime(), redirected)
        let callers = waiting
        waiting = []
        callers.forEach { $0(check) }
    }

    /// On the store's queue: `key`'s files on the device (downloaded when missing) and `key` pending, before an eviction
    /// can run. Nil when nothing had to be downloaded.
    nonisolated private static func ready(_ key: String, store: NNOTAStore, origin: URL, pinnable: Bool) throws -> NNOTAStore.Prepared? {
        var prepared = try store.runs(key) && store.admits(key) ? nil : store.prepare(key, origin: origin, pinnable: pinnable, session: session)
        if key != store.embeddedKey, let embedded, let m = store.manifest(key) {
            // every stored file checked against its name: one damaged on disk (also when another deployment shares it) is
            // fetched again
            if store.discardDamaged(m) > 0 { prepared = try store.prepare(key, origin: origin, pinnable: pinnable, session: session) }
            // the dry run: what a launch on it runs before its crash guard is armed (its bundle: style table, module map,
            // islands.js; the first frame's payload, symbols and fonts: NNLaunch.firstFrame). One that fails is never
            // pending; one that crashes the app does so in a prepare, never in an unguarded launch
            do {
                let bundle = try NNBundle(embedded: embedded, deployment: m, store: store)
                _ = try NNLaunch.firstFrame(bundle, route: NNAppShell.initialRoute(bundle))
            } catch { store.discardDamaged(m); throw error }
        }
        let seq = store.manifest(key)?.seq ?? 0
        store.update {
            if $0.current != key { $0.pending = key }
            if seq > $0.seq ?? 0 { $0.seq = seq } // (rollback protection: nothing signed earlier is taken from now on)
        }
        return prepared
    }

    /// A launch or resume check: adopt the latest deployment, now if it is ready inside the window, else when the app
    /// next launches (or resumes after the threshold).
    private func check(_ reason: String, route: String? = nil) {
        guard Self.store != nil, let router, let top = router.top else { return }
        if waiting.isEmpty { latest = nil }
        latest(route: route ?? top.route) { [self] answer in
            guard case .build(let key) = answer else {
                let kind = answer == .unreachable ? "unreachable" : "unknown"
                log("check", "\"reason\":\"\(reason)\",\"latest\":\"\(kind)\"")
                if reason == "launch", holdingFirstLaunch { endFirstLaunch(reason: kind) }
                return
            }
            adopt(key, reason: reason, pinnable: latest?.pinnable ?? false)
        }
    }

    /// A payload the router did not render because another deployment than the app runs rendered it (a host without
    /// pinning, a pin past its max age; `NNRouteFetch.other`, SPEC §15.1). The page keeps what it shows (a navigation its
    /// loading state, holes theirs) and that deployment is prepared: switched to in the launch or resume window
    /// (`safePoint`), else pending, and the user is asked to Reload (Next's hard navigation, Q17: the user's choice).
    /// `failed`: it cannot be adopted (it names no deployment, it is kept out, its prepare fails or it cannot run here).
    func answered(by key: String?, pinnable: Bool, page: NNPage, router: NNRouter, failed: @escaping () -> Void) {
        if self.router == nil { self.router = router } // before the first frame's `launched`
        guard let key, NNOTAStore.isValidKey(key) else {
            log("answer", "\"route\":\(Self.quote(page.route)),\"key\":null")
            return failed()
        }
        // a navigation's answer the page on top waits for (nothing complete of its own), not a prefetch's or a refresh's
        // of what shows: `switchNow` may open the page from that deployment at once (G2) or say why it cannot (G1)
        if page === router.top, page.waitsForContent { awaitingAnswer = page }
        adopt(key, reason: "answer", pinnable: pinnable, failed: failed)
    }

    /// Adopts deployment `key`, which answered the app (the latest check, a payload from another deployment, a Server
    /// Action it does not know): unless it is the current one, kept out (`bad`) or for another runtime, it is prepared on
    /// the store's queue (manifest, missing blobs, initial shell, the dry run) and becomes pending; then it is switched to
    /// if this is a safe point (`switchNow`), else it waits (and, when the server answered with it, the user is asked).
    /// `failed` runs when it cannot be adopted.
    private func adopt(_ key: String, reason: String, pinnable: Bool, failed: (() -> Void)? = nil) {
        guard let store = Self.store, let router, let origin = router.bundle?.origin else { failed?(); return }
        var decision = ""
        let waited = store.state.pending != nil || mustUpdate != nil
        store.update { decision = NNDeploymentPolicy.latest(&$0, key: key, runs: true) }
        log(reason == "launch" || reason == "resume" ? "check" : "answer", "\"reason\":\"\(reason)\",\"latest\":\"\(key)\",\"current\":\"\(store.state.current ?? "")\",\"decision\":\"\(decision)\"")
        NNUpdateGate.shared.check(bundle: router.bundle, latestRuns: true)
        if decision == "same", waited {
            promptWanted = false
            mustUpdate = nil
            goneAlert?.dismiss(animated: true)
            reconcile()
        }
        if decision == "same", key != store.embeddedKey {
            // the deployment the app runs: a file of it found damaged (the launch's check above) is fetched again
            store.queue.async {
                guard !store.runs(key), let p = try? store.prepare(key, origin: origin, pinnable: pinnable, session: Self.session) else { return }
                DispatchQueue.main.async { self.log("repaired", "\"key\":\"\(key)\",\"blobs\":\(p.blobs),\"initialBytes\":\(p.initialBytes)") }
            }
            fetchPages(key, store: store, origin: origin, pinnable: pinnable) // (those an earlier launch did not get)
        }
        guard decision == "prepare" || decision == "prepared" else {
            if holdingFirstLaunch { endFirstLaunch(reason: decision) }
            failed?()
            return
        }
        // already pending (prepared and dry-run, its files on the device): no new prepare, no dry run beside the user's
        // screen at every answer it gives (a search field's keystrokes)
        if decision == "prepared", adopting[key] == nil, store.runs(key) { return switchNow(key, reason: reason, force: reason == "reload") }
        if var joined = adopting[key] { // its prepare runs: this caller is told if it fails, and its reason counts when it ends
            joined.failures.append(failed ?? {})
            if Self.rank(reason) > Self.rank(joined.reason) { joined.reason = reason }
            adopting[key] = joined
            return
        }
        adopting[key] = (reason, [failed ?? {}])
        store.queue.async {
            let t0 = CACurrentMediaTime()
            let result = Result { try Self.ready(key, store: store, origin: origin, pinnable: pinnable) }
            DispatchQueue.main.async { [self] in
                let (reason, failures) = adopting.removeValue(forKey: key) ?? (reason, [])
                switch result {
                case .success(let p):
                    log("prepared", "\"key\":\"\(key)\",\"manifestBytes\":\(p?.manifestBytes ?? 0),\"blobs\":\(p?.blobs ?? 0),\"blobBytes\":\(p?.blobBytes ?? 0),"
                        + "\"initialBytes\":\(p?.initialBytes ?? 0),\"ms\":\(Int((CACurrentMediaTime() - t0) * 1000))")
                    switchNow(key, reason: reason, force: reason == "reload")
                    fetchPages(key, store: store, origin: origin, pinnable: pinnable)
                case .failure(let error):
                    log("prepare-failed", "\"key\":\"\(key)\",\"error\":\(Self.quote(error.localizedDescription))")
                    // refused for integrity (a signature, rollback protection, a changed blob): the error page says why
                    if let f = error as? NNOTAStore.Failure, f.refused { refusals[key] = f.message }
                    // a deployment this binary cannot run: the update gate may block
                    let incompatible = (error as? NNOTAStore.Failure)?.message.hasSuffix("native runtime") == true
                    if incompatible {
                        NNUpdateGate.shared.check(bundle: router.bundle, latestRuns: false)
                    }
                    if holdingFirstLaunch {
                        endFirstLaunch(reason: incompatible ? "incompatible" : "failed")
                    }
                    failures.forEach { $0() }
                }
            }
        }
    }

    /// The deployment's built-in pages the device lacks (`prerenders`), after everything that decides whether it runs: a
    /// few at a time on the store's queue, so a prepare or an eviction never waits for them all. A page shows from its blob
    /// once it is there (`NNBundle.payload`).
    private func fetchPages(_ key: String, store: NNOTAStore, origin: URL, pinnable: Bool, asked: Set<String> = [], pages: Int = 0,
                            bytes: Int = 0, failed: Int = 0, error: String? = nil) {
        store.queue.async {
            let got = Result { try store.preparePages(key, origin: origin, pinnable: pinnable, session: Self.session, skip: asked) }
            DispatchQueue.main.async { [self] in
                let r = try? got.get()
                let e = error ?? { if case .failure(let e) = got { return e.localizedDescription }; return r?.failure?.localizedDescription }()
                // a batch asked some: the next one, past them (a lost blob does not hold back the others)
                if let r, !r.asked.isEmpty {
                    return fetchPages(key, store: store, origin: origin, pinnable: pinnable, asked: asked.union(r.asked), pages: pages + r.stored,
                                      bytes: bytes + r.bytes, failed: failed + r.asked.count - r.stored, error: e)
                }
                let tail = e.map { ",\"failed\":\(failed),\"error\":" + Self.quote($0) } ?? ""
                if pages > 0 || e != nil { log("pages", "\"key\":\"\(key)\",\"pages\":\(pages),\"bytes\":\(bytes)" + tail) }
            }
        }
    }

    /// A caller's reason for adopting: the user's Reload (the switch runs), the server answering with the deployment (an
    /// answer, an unknown action: the user is asked when the switch is refused), a launch or resume check.
    private static func rank(_ reason: String) -> Int { reason == "reload" ? 2 : reason == "answer" || reason == "action" ? 1 : 0 }

    // MARK: - Switching

    /// Something is presented over the screen: a document overlay (a sheet, a menu, a dialog), a UIKit presentation
    /// (alert()/confirm()/prompt(), a share sheet, a native module's controller, the update gate), a modal route (its
    /// sheet, or inline: the web's overlay in the page).
    private var presenting: Bool {
        guard let router else { return false }
        // (a persistent sheet is its page's: what is presented over it counts)
        let presented = NNOverlays.isPersistent(router.presentedViewController) ? router.presentedViewController?.presentedViewController : router.presentedViewController
        return presented != nil || NNWebDialog.depth > 0 || router.screen?.document.overlays.hasOpen == true
            || router.screen?.filledSlots().isEmpty == false
    }

    /// The screen holds the user's input (a focused field, a field the user edited that is not empty: a draft): a switch
    /// in place would rebuild it, so the resume window does not switch (`switchNow`). `stack`: on a page below kept for
    /// going back too, where a gone deployment asks (G1) instead of opening the tapped page from the new one (G2).
    private func holdsInput(stack: Bool) -> Bool {
        guard let router, let screen = router.screen else { return false }
        return NNForms.holdsInput(screen.document, parked: stack ? router.allPages.compactMap(\.below) : [])
    }

    /// Adopts the prepared deployment `key` now if `NNDeploymentPolicy.arrival` says so (the safe point, design §6.1: the
    /// launch or resume window before the first input, nothing presented, no input held; G2: a tap waits for its answer
    /// and nothing of the user's is held) or the user asked (`force`: Reload): a new bundle, a new JS context, the screen
    /// re-rendered from it. Else a required update shows its card, a gone deployment with work held "Update to continue"
    /// (G1), and anything else stays pending for the next cold launch or resume window (the user asked to Reload when the
    /// server answered with it).
    private func switchNow(_ key: String, reason: String, force: Bool = false) {
        var switched = false
        // a Reload that could not switch: the prompt asks again, the update cards say so under their button
        defer { if force { prompt?.busy = false; if !switched { NNUpdateCard.switchFailed() } } }
        guard let store = Self.store, let embedded = Self.embedded, let router, let old = router.bundle else { return }
        var forced = force
        var via = force ? "forced" : "" // what let it switch (the switch event's `via`: safe, g2, first-launch, forced; Android's twin)
        if !force, holdingFirstLaunch {
            forced = true
            via = "first-launch"
        } else if !force {
            // Keep: a screen that
            // holds the user's input (a typed draft, a focused field) is never switched in place by the launch or resume
            // window; the deployment pends and the user is asked.
            let input = holdsInput(stack: false)
            let safe = NNDeploymentPolicy.safePoint(now: CACurrentMediaTime(), windowStart: windowStart, firstInput: firstInput, presenting: presenting || input)
            let required = NNDeploymentPolicy.required(requiredBefore: store.manifest(key)?.updates?.requiredBefore, builtAt: old.manifest.built)
            let waiting = reason == "answer" && awaitingAnswer.map { $0 === router.top && $0.waitsForContent } == true
            let held = input || waiting && holdsInput(stack: true)
            switch NNDeploymentPolicy.arrival(safe: safe, deferred: deferred, required: required, waiting: waiting, action: reason == "action",
                                              holdsInput: held, presenting: presenting) {
            case "switch": via = "safe"
            case "g2": forced = true; via = "g2"
            case "required": return requireUpdate(key, reason: reason)
            case "g1": return updateToContinue(key, reason: reason, input: held)
            default:
                let why = firstInput != nil ? "the user's input" : presenting ? "a presentation" : input ? "input on the screen"
                    : deferred ? "deferred" : "not ready within 2 s"
                log("pending", "\"key\":\"\(key)\",\"reason\":\"\(reason)\",\"why\":\"\(why)\"")
                if reason == "answer" || reason == "action" || reason == "resume" && input { promptWanted = true }
                return reconcile()
            }
        }
        let bundle: NNBundle
        if key == store.embeddedKey {
            bundle = embedded
        } else {
            guard let m = store.manifest(key), let ota = try? NNBundle(embedded: embedded, deployment: m, store: store) else { return }
            bundle = ota
        }
        bundle.origin = old.origin
        // the crash guard must be on disk before the deployment runs (a full disk: the app stays on what it runs)
        let before = store.state
        let attempt = UInt64.random(in: 1...UInt64.max)
        guard store.update({ NNDeploymentPolicy.switchTo(&$0, key, now: Date().timeIntervalSince1970, attempt: String(attempt)) }),
              NNStartupArm(store.dir.appendingPathComponent("startup.crash").path, attempt) else {
            store.state = before
            log("switch-refused", "\"key\":\"\(key)\",\"why\":\"startup guard cannot be written\"")
            return
        }
        Self.pinnedKey = bundle.pinnable ? bundle.key : nil
        Self.pinCookie(bundle)
        // A screen whose pages' client files this deployment changed (their chunks and all they require, the layouts' too,
        // the runtime, the style table; a modal route's entry: the intercepting route and the page under it) is replaced,
        // layouts included, never re-rendered with the new code (Q20); the other entries show their loading state when
        // shown again (`clientChanged`). Reload replaces every one, as a cold launch of the route shown would (a modal
        // route's URL: its full page).
        let changed = { (page: NNPage) -> Bool in
            let shown = router.shownPages(page)
            return forced || !NNDeploymentPolicy.sameScreen(path: shown.path, modals: shown.modals, old.manifest, bundle.manifest, table: old.routeTable)
        }
        let replacing = router.top.map(changed) ?? false
        // a kept screen: the deployment's initial shell when it is the whole page (a static route); with holes, the page
        // is refetched from it while the old screen stays
        var initial: (NNRoutePayload, Data)?
        if !replacing, let top = router.top, top.route == bundle.manifest.initialRoute, let data = Self.initialPayload(route: top.route, bundle: bundle),
           let payload = try? Flight.parse(FlightDataBytes(data), moduleMap: bundle.moduleMap), NNRouter.isComplete(payload, depth: top.depth) {
            initial = (payload, data)
        }
        Self.armedLaunch = nil // a switch in place that runs does not clear strikes
        prompt?.removeFromSuperview()
        prompt = nil
        promptWanted = false
        mustUpdate = nil
        awaitingAnswer = nil
        requiredCard?.removeFromSuperview()
        requiredCard = nil
        goneAlert?.dismiss(animated: true)
        router.adopt(bundle, top: initial, clientChanged: changed, rebuild: forced)
        switched = true
        log("switch", "\"from\":\"\(old.key ?? "")\",\"to\":\"\(key)\",\"reason\":\"\(reason)\",\"via\":\"\(via)\",\"replaced\":\(replacing)")
        markHealthySoon()
        if holdingFirstLaunch { endFirstLaunch(reason: "adopted") }
    }

    /// G1 (skew-lab-decisions §1.3.1): the session's deployment is gone and the tap or Server Action needs the new one,
    /// but the user's work is held (input, a presentation, a deferring screen; an action is input in flight). The user
    /// decides: a navigation's page says "Update to continue" (its button updates), an action's alert keeps what was
    /// entered until "Update"; nothing built-in when the app handles `required`.
    private func updateToContinue(_ key: String, reason: String, input: Bool) {
        log("gone", "\"key\":\"\(key)\",\"reason\":\"\(reason)\",\"holdsInput\":\(input),\"presenting\":\(presenting),\"deferred\":\(deferred)")
        if mustUpdate?.reason != "required" { mustUpdate = ("gone", key) }
        defer { reconcile() }
        guard !handled.contains("required"), let router else { return }
        if reason == "action" {
            guard goneAlert == nil else { return }
            // "Not now": the banner stays as the way to update later
            let card = NNUpdateCard(title: "Update to continue", text: "What you entered stays on this screen until you update.",
                                    secondary: ("Not now", { [weak self] in
                                        self?.goneAlert?.dismiss(animated: true)
                                        self?.promptWanted = true
                                        self?.reconcile()
                                    })) { [weak self] in self?.reload() }
            let alert = NNUpdateCard.Controller(card)
            var top: UIViewController = router
            while let presented = top.presentedViewController { top = presented }
            top.present(alert, animated: true)
            goneAlert = alert
        } else {
            router.top?.showError(NNUpdateCard.continuePage, button: "Update") { [weak self] in self?.reload() }
        }
    }

    /// A required update that could not switch at a safe point (skew-lab-decisions §1.3.2): the "Update required" card
    /// (`reconcile`), never an abrupt restart: what the screen under it holds is lost only when the user taps Update.
    private func requireUpdate(_ key: String, reason: String) {
        if mustUpdate?.reason != "required" || mustUpdate?.key != key {
            log("required", "\"key\":\"\(key)\",\"reason\":\"\(reason)\",\"custom\":\(handled.contains("required"))")
        }
        mustUpdate = ("required", key)
        reconcile()
    }

    /// Shows or removes each built-in update UI from the state (skew-lab-decisions §1.3.5): the banner while the server
    /// answered with a pending deployment, `updates.prompt` is not false (the running deployment's: its code draws the
    /// app's own UI), the app does not handle `ready` and no screen defers; the required card unless the app handles
    /// `required`; the update gate's alert unless it handles `store`. G1's page and alert are decided when they show.
    func reconcile() {
        let state = Self.store?.state
        let pending = state?.pending.map { $0 != state?.current } ?? false
        if promptWanted, pending, router?.bundle?.manifest.updates?.prompt != false, !handled.contains("ready"), !deferred {
            showPrompt()
        } else if let prompt, !prompt.busy {
            prompt.removeFromSuperview()
            self.prompt = nil
        }
        if mustUpdate?.reason == "required", !handled.contains("required") {
            if requiredCard == nil, let window = router?.view.window {
                let card = NNUpdateCard(title: "Update required",
                                        text: "Update now to keep using the app; unsaved changes on this screen will be lost.") { [weak self] in self?.reload() }
                card.show(in: window)
                requiredCard = card
            }
        } else {
            requiredCard?.removeFromSuperview()
            requiredCard = nil
        }
        NNUpdateGate.shared.reconcile(handled: handled.contains("store"))
        NNUpdatesModule.publish()
    }

    /// next-native/updates `configure` (main thread).
    func configure(handle: Set<String>, deferred: Bool) {
        guard handle != handled || deferred != self.deferred else { return }
        handled = handle
        self.deferred = deferred
        reconcile()
    }

    /// The islands' JS context was replaced (a switch in place, a dev reload): what the old one configured goes; the new
    /// one's components register again when they mount.
    func contextReplaced() { configure(handle: [], deferred: false) }

    /// next-native/updates `state` (skew-lab-decisions §1.2), without its `version` (NNUpdatesModule's).
    func updateState() -> [String: Any] {
        let s = Self.store?.state
        let pending = s?.pending.flatMap { $0 != s?.current ? $0 : nil }
        let downloading = adopting.keys.first { $0 != s?.current }
        let gate = NNUpdateGate.shared
        let (state, reason) = NNDeploymentPolicy.updateState(store: gate.blocking, required: mustUpdate?.reason, pending: pending != nil,
                                                             downloading: downloading != nil)
        let null = { (value: String?) -> Any in value.map { $0 as Any } ?? NSNull() } // (JSON null, never an Optional in Any)
        return ["state": state, "reason": null(reason), "storeUrl": null(state == "store" ? gate.storeUrl : nil), "deployment": mustUpdate?.key ?? pending ?? downloading ?? "",
                "current": (router ?? NNAppShell.router)?.bundle?.key ?? s?.current ?? ""]
    }

    /// next-native/updates `apply()`: the user's choice, as the banner's Reload (`ready`, `required`) or the gate's
    /// button (`store`).
    func applyUpdate() {
        let state = updateState()
        switch state["state"] as? String {
        case "store": if let url = (state["storeUrl"] as? String).flatMap(URL.init(string:)) { UIApplication.shared.open(url) }
        case "ready", "required": reload()
        default: break
        }
    }

    /// "A new version is available — Reload" over the screen (the user decides; nothing switches by itself).
    private func showPrompt() {
        guard prompt == nil, let router, router.isViewLoaded else { return }
        let prompt = NNReloadPrompt(reload: { [weak self] in self?.reload() }, dismiss: { [weak self] in
            self?.promptWanted = false // dismissed: not now (the state stays `ready`; the next answer asks again)
            self?.reconcile()
        })
        prompt.show(in: router.view, above: router.bottomTabBar)
        self.prompt = prompt
        log("prompt", "\"key\":\"\(Self.store?.state.pending ?? "")\"")
    }

    /// The user tapped Reload: the newest deployment now, as a cold launch of the route shown would run it (every entry
    /// from it, their island state gone: the user's choice). Newest: what the latest check names (one ~0.3 KB request),
    /// prepared first when it is not the pending one (deployed after the prompt appeared: the pending one's code could
    /// not render its answers), the deployment the app runs when it names that one (a rollback behind the prompt: the
    /// screen reloaded from it, the pending one dropped); the pending one when the check names none or that one cannot be
    /// adopted. From the tap to the switch (the check, a prepare: seconds on a slow network) the prompt stays, busy.
    private func reload() {
        guard let store = Self.store, let top = router?.top else {
            prompt?.removeFromSuperview()
            prompt = nil
            NNUpdateCard.switchFailed()
            return
        }
        // A withdrawal can leave G1's page without a pending update. Only an explicit answer can reload current.
        let pending = store.state.pending
        let fallback = { [self] in
            if let pending, pending == store.state.pending, pending != store.state.current { switchNow(pending, reason: "reload", force: true) }
            else { prompt?.busy = false; NNUpdateCard.switchFailed() }
        }
        prompt?.busy = true
        if waiting.isEmpty { latest = nil }
        latest(route: top.route) { [self] answer in
            guard case .build(let key) = answer else { return fallback() }
            if key == store.state.current || key == pending && pending == store.state.pending { return switchNow(key, reason: "reload", force: true) }
            adopt(key, reason: "reload", pinnable: latest?.pinnable ?? false, failed: fallback)
        }
    }

    /// A deployment that ran 2 s after its first frame or a switch (or left the foreground: the user opened the app
    /// switcher, went home) is kept; then the store is evicted.
    private func markHealthySoon() {
        armings += 1
        let arming = armings
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in if self?.armings == arming { self?.markHealthy() } }
    }

    private func markHealthy(interrupted: Bool = false) {
        guard let store = Self.store, store.state.switchedAt != nil else { return }
        NNStartupDisarm()
        let launch = !interrupted && Self.armedLaunch != nil && Self.armedLaunch == store.state.current
        store.update { NNDeploymentPolicy.healthy(&$0, launch: launch) }
        Self.armedLaunch = nil
        store.queue.async { store.evict() } // after any prepare in flight, whose key is pending by then
    }

    // MARK: - Lifecycle

    private func observe() {
        guard !observing else { return }
        observing = true
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { NNDeployments.shared.markHealthy(interrupted: true) } // it left the foreground normally: not a crash
        }
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { NNDeployments.shared.backgroundAt = clock_gettime_nsec_np(CLOCK_MONOTONIC) }
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { NNDeployments.shared.resumed() }
        }
        // input that never reaches NNApplication.sendEvent: the software keyboard (another process) and VoiceOver
        for name in [UIResponder.keyboardWillShowNotification, UITextField.textDidChangeNotification, UITextView.textDidChangeNotification,
                     UIAccessibility.elementFocusedNotification] {
            center.addObserver(forName: name, object: nil, queue: .main) { _ in MainActor.assumeIsolated { NNDeployments.shared.userInput() } }
        }
    }

    private func resumed() {
        guard let store = Self.store, let at = backgroundAt else { return }
        backgroundAt = nil
        // `-NNResumeMinutes <m>` overrides the deployment's `updates.resumeMinutes` (tests)
        let minutes = NNAppShell.testArgument("NNResumeMinutes").flatMap(Double.init) ?? router?.bundle?.manifest.updates?.resumeMinutes
        let seconds = Double(clock_gettime_nsec_np(CLOCK_MONOTONIC) &- at) / 1e9
        guard NNDeploymentPolicy.checksOnResume(backgroundSeconds: seconds, resumeMinutes: minutes) else { return }
        windowStart = CACurrentMediaTime()
        firstInput = nil
        if let pending = store.state.pending, pending != store.state.current { switchNow(pending, reason: "resume") }
        check("resume")
    }

    // MARK: - Server Actions

    /// The server did not know a Server Action of `page` (another deployment answered: no pinning, a pin past its max
    /// age). It did not run, and is never run on another deployment's code with this one's arguments; the call fails as
    /// on the web (`UnrecognizedActionError`) and the page keeps what it shows, the user's input included. The
    /// deployment that answers (the latest check) is prepared and pending (at once only inside the launch or resume
    /// window), and the user is asked to Reload.
    func actionNotFound(on page: NNPage) {
        guard Self.store != nil, router != nil else { return }
        if waiting.isEmpty { latest = nil }
        latest(route: page.route) { [self] answer in
            guard case .build(let key) = answer else { return }
            adopt(key, reason: "action", pinnable: latest?.pinnable ?? false)
        }
    }

    // MARK: - Log

    /// `Application Support/next-native/ota/events.log` (JSON lines, the last ~64 KB) and the system log. `fields`: the
    /// event's other members as JSON text (keys are validated; anything else goes through `quote`).
    func log(_ event: String, _ fields: String) {
        guard let store = Self.store else { return }
        let text = "{\"event\":\"\(event)\",\(fields)}"
        // every event may change next-native/updates' state: published once the caller's step is done
        DispatchQueue.main.async { MainActor.assumeIsolated { NNUpdatesModule.publish() } }
        NSLog("next-native OTA: %@", text)
        let file = store.dir.appendingPathComponent("events.log"), line = Data((text + "\n").utf8)
        try? FileManager.default.createDirectory(at: store.dir, withIntermediateDirectories: true)
        guard let handle = try? FileHandle(forWritingTo: file) else { try? line.write(to: file); return }
        if (try? handle.seekToEnd()) ?? 0 > 64 * 1024 { try? handle.truncate(atOffset: 0) }
        try? handle.write(contentsOf: line)
        try? handle.close()
    }

    /// A JSON string literal.
    nonisolated static func quote(_ s: String) -> String {
        "\"" + s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"").replacingOccurrences(of: "\n", with: " ") + "\""
    }
}

/// "New version — Update" (Q17): a compact floating pill at the bottom above the
/// tab bar and the keyboard, Liquid Glass on iOS 26 (the blur material before, solid under Reduce Transparency), its
/// icon and button in the app's colour (NNAppAccent), non-modal (the rest of the screen keeps
/// its touches; anything presented covers it), announced to VoiceOver without moving its focus. Its × or a swipe
/// dismisses it (`dismiss`: not now). `busy` from the Update tap to the switch: "Updating…", the button a spinner.
final class NNReloadPrompt: UIView {
    private let effect = UIVisualEffectView()
    private let label = UILabel()
    private let button: UIButton
    private let close: UIButton
    private let dismiss: () -> Void

    init(reload: @escaping () -> Void, dismiss: @escaping () -> Void) {
        self.dismiss = dismiss
        button = UIButton(configuration: NNAppAccent.button("Update", size: .medium), primaryAction: UIAction { _ in reload() })
        var x = UIButton.Configuration.plain()
        x.image = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(textStyle: .footnote, scale: .medium))
        x.baseForegroundColor = .secondaryLabel
        x.contentInsets = .init(top: 10, leading: 10, bottom: 10, trailing: 10)
        close = UIButton(configuration: x)
        super.init(frame: .zero)
        close.addAction(UIAction { [weak self] _ in self?.dismissNow() }, for: .primaryActionTriggered)
        if #available(iOS 26, *), let glass = NNAppAccent.glass() {
            effect.effect = glass
            effect.cornerConfiguration = .capsule()
        } else {
            // the blur material before iOS 26; solid under Reduce Transparency
            if UIAccessibility.isReduceTransparencyEnabled { effect.backgroundColor = NNAppAccent.card }
            else { effect.effect = UIBlurEffect(style: .systemThickMaterial) }
            effect.clipsToBounds = true
        }
        let icon = UIImageView(image: UIImage(systemName: "arrow.down.circle.fill"))
        icon.tintColor = NNAppAccent.color
        icon.preferredSymbolConfiguration = .init(textStyle: .title3)
        icon.setContentHuggingPriority(.required, for: .horizontal)
        label.text = "New version"
        label.font = UIFont(descriptor: UIFontDescriptor.preferredFontDescriptor(withTextStyle: .subheadline).withSymbolicTraits(.traitBold)
                            ?? UIFontDescriptor.preferredFontDescriptor(withTextStyle: .subheadline), size: 0)
        label.adjustsFontForContentSizeCategory = true
        label.numberOfLines = 0 // wraps only when it must (Dynamic Type, a narrow screen)
        label.accessibilityLabel = "A new version is available"
        button.accessibilityHint = "Opens this screen in the new version"
        close.accessibilityLabel = "Dismiss"
        close.accessibilityHint = "Hides this message; the update waits"
        for v in [button, close] as [UIView] { v.setContentHuggingPriority(.required, for: .horizontal); v.setContentCompressionResistancePriority(.required, for: .horizontal) }
        let row = UIStackView(arrangedSubviews: [icon, label, button, close])
        row.alignment = .center
        row.spacing = 10
        row.setCustomSpacing(2, after: button)
        row.translatesAutoresizingMaskIntoConstraints = false
        effect.translatesAutoresizingMaskIntoConstraints = false
        addSubview(effect)
        effect.contentView.addSubview(row)
        NSLayoutConstraint.activate([
            effect.topAnchor.constraint(equalTo: topAnchor), effect.bottomAnchor.constraint(equalTo: bottomAnchor),
            effect.leadingAnchor.constraint(equalTo: leadingAnchor), effect.trailingAnchor.constraint(equalTo: trailingAnchor),
            row.topAnchor.constraint(equalTo: effect.contentView.topAnchor, constant: 6),
            row.bottomAnchor.constraint(equalTo: effect.contentView.bottomAnchor, constant: -6),
            row.leadingAnchor.constraint(equalTo: effect.contentView.leadingAnchor, constant: 14),
            row.trailingAnchor.constraint(equalTo: effect.contentView.trailingAnchor, constant: -4),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
        ])
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.18
        layer.shadowRadius = 16
        layer.shadowOffset = CGSize(width: 0, height: 6)
        accessibilityCustomActions = [UIAccessibilityCustomAction(name: "Dismiss") { [weak self] _ in self?.dismissNow(); return true }]
        for direction in [UISwipeGestureRecognizer.Direction.down, .left, .right] {
            let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swiped(_:)))
            swipe.direction = direction
            addGestureRecognizer(swipe)
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    var busy = false {
        didSet {
            guard busy != oldValue else { return }
            label.text = busy ? "Updating…" : "New version"
            label.accessibilityLabel = busy ? "Loading the new version" : "A new version is available"
            button.configuration?.showsActivityIndicator = busy
            button.isUserInteractionEnabled = !busy
            close.isHidden = busy
            if busy { UIAccessibility.post(notification: .announcement, argument: "Loading the new version") }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if effect.clipsToBounds { effect.layer.cornerRadius = bounds.height / 2 } // (glass: its capsule configuration)
    }

    @objc private func swiped(_ swipe: UISwipeGestureRecognizer) {
        guard !busy else { return }
        let dx: CGFloat = swipe.direction == .left ? -bounds.width : swipe.direction == .right ? bounds.width : 0
        UIView.animate(withDuration: 0.2, animations: {
            self.transform = CGAffineTransform(translationX: dx, y: dx == 0 ? self.bounds.height + 40 : 0)
            self.alpha = 0
        }, completion: { _ in self.dismiss() })
    }

    private func dismissNow() {
        guard !busy else { return }
        UIView.animate(withDuration: 0.15, animations: { self.alpha = 0 }, completion: { _ in self.dismiss() })
    }

    /// Joins `view` (the router's: below whatever is presented), centered above `tabBar` and the keyboard, never wider
    /// than the screen less its margins.
    func show(in view: UIView, above tabBar: UIView?) {
        translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(self)
        let bottom = bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -12)
        bottom.priority = .defaultLow
        NSLayoutConstraint.activate([
            centerXAnchor.constraint(equalTo: view.centerXAnchor), bottom,
            leadingAnchor.constraint(greaterThanOrEqualTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor, constant: -12),
            bottomAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -8),
        ] + (tabBar.map { [bottomAnchor.constraint(lessThanOrEqualTo: $0.topAnchor, constant: -12)] } ?? []))
        alpha = 0
        transform = CGAffineTransform(translationX: 0, y: 24)
        UIView.animate(withDuration: 0.3, delay: 0, usingSpringWithDamping: 0.85, initialSpringVelocity: 0) { self.alpha = 1; self.transform = .identity }
        UIAccessibility.post(notification: .announcement, argument: "A new version is available")
    }
}

// Client-component islands, native modules and overrides for every screen (SPEC §4.4, §4.9
// §5–§6). One JavaScriptCore context (NNJSEngine) runs nn/islands.js with one React root per screen.
// After launch, JS normally runs on main. See startCalls for the optional test queue.
// The context starts on a background thread for the first screen with islands, document scripts or
// instrumentation-client. The thread evaluates the bundle and that screen's client modules
// while the screen renders; its islands mount once JS is ready (at launch: after the first frame, so the first frame
// never waits for JS) and placeholders show their server children meanwhile. Later screens mount theirs in their first
// render, evaluating client modules not used before (a split bundle loads their chunks then); a press on a link
// evaluates the modules of the page it opens ahead of the tap (`prefetch`).

import JavaScriptCore
import UIKit

final class NNIslandsRuntime: NNIslandHost, NNModuleContext {
    static let shared = NNIslandsRuntime()

    /// In-app navigation requested from JS (`next/link` in islands, `useRouter().push`; `replace` for
    /// `router.replace()` and `<Link replace>`; `scroll: false` keeps the scroll position). `origin` is the element whose
    /// event handler asked for it (nil outside an event: an effect, a timer, after an await). Set by the app shell.
    var onNavigate: ((NNScreenController, String, _ replace: Bool, _ scroll: Bool, _ origin: NNElement?) -> Void)?
    /// `useRouter().forward()`. Set by the app shell.
    var onForward: (() -> Void)?
    /// What next/navigation reports for a screen's route (`{pathname, search, params, segments}`). Set by the app shell.
    var routeState: ((String) -> [String: Any])?
    /// The current tab of a next-native/tab-bar with app tab mechanics (its stack is shown), part of the route state:
    /// switching between two tabs that show the same route still tells JS (SPEC §10.0 item 5).
    var routeTab: (() -> String?)?
    /// Console output from JS (`level`: 0 log, 1 info, 2 warn, 3 error, 4 debug), on the main thread. Set by the dev client.
    var onLog: ((Int, String) -> Void)?
    /// Dev (NNDevClient): a client module the loaded islands lack (islands.js `load`): "" holds its island until the
    /// islands reload with it, else why it will not come. Any thread (a preload runs on the JS launch thread).
    var onMissingModule: ((String) -> String?)?
    /// `useRouter().back()`; by default the screen's navigation controller pops.
    var onBack: ((NNScreenController) -> Void)?
    /// `useRouter().refresh()`: refetch the screen's payload; `done` (a pull-to-refresh's spinner) once it shows or
    /// failed. Set by the app shell.
    var onRefresh: ((NNScreenController, (() -> Void)?) -> Void)?
    /// `useRouter().prefetch(href, {kind})`: `full` for the per-link prefetch. Set by the app shell.
    var onPrefetch: ((NNScreenController, String, NNLinkPrefetch, Bool) -> Void)?
    /// A navigation next/navigation's router started inside the caller's transition (its `nav` id), once native took it:
    /// the router ends it when its destination commits (NNRouter.navigationStarted), and `navigationDone` ends the
    /// transition in JS (isPending). Set by the app shell (without a router: done at once).
    var onNavigationStarted: ((Int) -> Void)?
    /// A next/navigation call names the island that made it (its JS handle), before the router takes it
    /// (NNRouter.navigationFrom). Set by the app shell.
    var onNavigationFrom: ((Int, Bool) -> Void)?
    private var updatingChildrenOf: Int?
    /// The newest island handle JS returned (handles only grow): islands above a mark mounted after it was taken.
    private(set) var lastHandle = 0
    /// Islands whose first render waits outside every Suspense boundary (islands.js `islandHeld`): "screen:placeholder"
    /// → the order they were held in. A page holding one has not committed (NNRouter.holdsChanged).
    private(set) var holds: [String: Int] = [:]
    private(set) var holdCount = 0
    var onHoldsChanged: (() -> Void)?

    /// Whether an island held after `mark` (`holdCount` then) still waits.
    func holds(since mark: Int) -> Bool { holds.values.contains { $0 > mark } }

    /// Whether islands of `screen` have not mounted yet (the mount task has not run, or JS is still starting).
    func mountsPending(_ screen: NNScreenController) -> Bool { session(for: screen)?.pending.isEmpty == false }

    /// A tap on a server-rendered link of `screen`: the islands mounted inside it hear that its navigation started
    /// (useLinkStatus is pending until the router ends it: shims/next-link.js); its id, 0 when no island there listens.
    func linkNavigation(_ link: NNElement, in screen: NNScreenController) -> Int {
        guard let keys = session(for: screen)?.keys(inside: link), !keys.isEmpty else { return 0 }
        return Int(engine?.call("__nnLinkNavigation", [keys], as: .int32) ?? 0)
    }

    /// glimm's <InterceptLinks> (shims/glimm.js) takes a link's navigation (`{href, replace, scroll}`) as a sweep:
    /// true when it did (it navigates from JS once its band covers the screen).
    func glimmLink(_ json: String) -> Bool {
        engine?.call("__nnGlimmLink", [json], as: .bool) ?? false
    }

    /// A fresh push showed `root` again, content the back/forward cache kept (its islands keep their state): their
    /// router.bfcacheId is new, as Next gives a pushed segment a new id (back / forward keep it).
    func renewBfcache(_ screen: NNScreenController, under root: NNElement) {
        guard let keys = session(for: screen)?.keys(inside: root), !keys.isEmpty else { return }
        engine?.call("__nnRenewBfcache", [keys])
    }

    /// A redirect thrown at `el` (a Server Action's, redirect() in a render; a server-rendered form's action) is caught by
    /// Next's RedirectBoundary of the segment `el` is in, which renders that segment anew with the navigation: once the
    /// navigation ended, the segment's islands start over (but the one JS restarted, `except`: its placeholder's id) and
    /// its server-rendered fields have their defaults. Nothing for an element of a page parked for going back, or a
    /// segment the navigation left. Android: NNIslands.remountSegment.
    @MainActor
    func remountSegment(above el: NNElement, in screen: NNScreenController, except at: Int = 0) {
        guard let boundary = screen.redirectBoundary(above: el) else { return }
        let remount = { [weak self, weak screen] in
            guard let self, let screen, let root = boundary() else { return }
            NNForms.resetServerFields(under: root, in: screen.document)
            if let keys = session(for: screen)?.keys(inside: root), !keys.isEmpty {
                NNEventLoop.afterEvent { [weak self] in _ = self?.engine?.call("__nnRemount", [keys, at]) }
            }
        }
        if let router = NNAppShell.router { router.whenSettled(remount) } else { remount() }
    }

    /// The prefetch cache was invalidated (NNPrefetch.invalidate): router.prefetch's `onInvalidate` callbacks run once.
    func prefetchInvalidated() {
        NNEventLoop.afterEvent { [weak self] in _ = self?.engine?.call("__nnPrefetchInvalidated", []) }
    }

    /// Ends next/navigation's navigations up to `id` in JS (their transitions stop pending), after the current event.
    func navigationDone(_ id: Int) {
        NNEventLoop.afterEvent { [weak self] in self?.engine?.call("__nnNavigationDone", [id]) }
    }

    /// The bundle whose islands.js runs (the last one attached or reloaded).
    private(set) var bundle: NNBundle?
    private(set) var engine: NNJSEngine?
    /// Bumped by `reload`, so a background engine that finishes late is dropped.
    private var generation = 0
    /// A background thread is creating the engine.
    private var starting = false
    private var screens: [NNIslandScreen] = []
    private var nextScreenId = 1
    /// The screen whose event is being dispatched (module calls and navigation act on it).
    private weak var activeScreen: NNIslandScreen?
    /// The element whose event handler runs (the origin of a navigation it asks for).
    private weak var activeElement: NNElement?
    /// The screen and route JS currently sees (`__nnSetRoute`).
    private weak var routeScreen: NNIslandScreen?
    private var routeSent: String?
    /// The route state last sent (its JSON): a mount sends it again when it changed under the same route.
    private var routeStateSent: String?
    /// While mounting (and while a display frame's rAF callbacks run: `batched`), commits are applied without layout;
    /// the screens are flushed once at the end.
    private var batch: [NNIslandScreen]?
    /// The app's native modules (SPEC §4.9).
    private lazy var modules = NNModuleRegistry(nnGeneratedModules + [NNSplashModule.self, NNGlimmModule.self, NNUpdatesModule.self], context: self)

    /// Main thread. A web island's `__nnModules.call` (WebIslands/NNWebIslandView.swift `{type: "module"}`): the same
    /// modules as the islands' own calls.
    func callModule(_ module: String, _ method: String, argsJSON: String, done: @escaping (Bool, String) -> Void) {
        modules.call(module, method, argsJSON: argsJSON, done: done)
    }
    private var launch: NNIslandsLaunch?

    /// Called for every screen before its first render (initial route, pushed routes, dev reloads).
    func attach(to screen: NNScreenController, bundle: NNBundle) {
        screen.islandHost = self
        screen.overrideHost = self
        guard session(for: screen) == nil else { return }
        prune()
        let isLaunch = self.bundle == nil
        let s = NNIslandScreen(id: nextScreenId, controller: screen, frameShown: !isLaunch)
        nextScreenId += 1
        screens.append(s)
        guard isLaunch else { return }
        self.bundle = bundle
        NNOverlays.configured = bundle.manifest.presentation ?? [:]
        MainActor.assumeIsolated { NNWebIslands.shared.bundle = bundle }
        launch = NNIslandsLaunch()
        NNFirstFrameWatcher.watch(screen) { [weak self, weak s] in
            guard let self, let s else { return }
            launch?.mark("firstFrame")
            s.frameShown = true
            if let screen = s.controller { s.overrides.hostDeferred(in: screen) }
            mountPending(s)
            if engine == nil, !starting { MainActor.assumeIsolated { NNWebIslands.shared.warmAfterLaunch() } } // no islands on the launch screen
        }
        #if DEBUG
        NNTestScript.startIfRequested(self)
        #endif
    }

    /// Replaces the JS context and remounts all islands. Dev can keep the current server document,
    /// whose startup scripts then need a fresh run. Deployment adoption replaces that document instead.
    @discardableResult
    func reload(bundle: NNBundle, preserving screen: NNScreenController? = nil) -> Double {
        let t0 = NNJSEngine.now()
        generation += 1
        self.bundle = bundle
        if !holds.isEmpty { holds = [:]; MainActor.assumeIsolated { onHoldsChanged?() } } // (the islands re-mount)
        for s in screens where !s.suspended.isEmpty { s.suspended = []; syncSuspense(s, flush: true) }
        NNOverlays.configured = bundle.manifest.presentation ?? [:]
        MainActor.assumeIsolated {
            NNWebIslands.shared.bundle = bundle
            NNDeployments.shared.contextReplaced() // (next-native/updates: the new context configures again)
        }
        prune()
        screens.forEach { $0.reset() }
        engine?.invalidate()
        engine = nil
        documentEvents = []
        starting = false
        bootScripts = false
        routeScreen = nil
        routeSent = nil
        let startup = screen.flatMap { screen -> NNIslandScreen? in
            guard let s = session(for: screen), s.pending.isEmpty, NNHeadItem.runsScripts(screen.head) else { return nil }
            return s
        }
        // Preserve the current URL on a dev reload. On adoption the current screen supplies only its
        // route. Its previous deployment's head must not boot in the new context.
        let shown = bundle.manifest.instrumentation == true ? (screen.flatMap { session(for: $0) } ?? visibleScreen) : nil
        if startup != nil || shown != nil || screens.contains(where: { !$0.pending.isEmpty }) {
            engine = makeEngine(bundle, startupRoute: startupRoute(shown))
            if let engine {
                startCalls(engine)
                if let shown { setRoute(shown) }
                if let startup {
                    setRoute(startup)
                    engine.call("__nnBoot", [true])
                    MainActor.assumeIsolated { NNRootTheme.settle() }
                }
            }
        }
        for s in screens {
            s.frameShown = true
            if engine == nil { s.document?.flush() } else { mountPending(s) }
        }
        let ms = NNJSEngine.now() - t0
        log(1, String(format: "next-native: islands reloaded in %.1f ms", ms))
        return ms
    }

    /// `__nn.formOp("slot", holderId)`: the server children in a holder as a web island's elements (NNIslandScreen.serverTree).
    func serverTree(_ holderId: Int) -> String {
        guard let s = screens.first(where: { $0.document?.element(holderId) != nil }) else { return "[]" }
        return NNPropsJSON.serialize(s.serverTree(holderId))
    }

    /// `useSelectedLayoutSegments(slot)` of an island of screen `id` in the layout at `depth` (NNScreenController.slotSegments).
    @MainActor func slotSegments(screen id: Int, depth: Int, slot: String) -> [String] {
        let s = screens.first(where: { $0.id == id })
        s?.asksSlots = true
        var controller = s?.controller
        if controller == nil { controller = NNAppShell.router?.screen }
        return controller?.slotSegments(depth: depth, slot: slot) ?? []
    }

    func session(for screen: NNScreenController) -> NNIslandScreen? {
        screens.first { $0.controller === screen }
    }

    /// The agent tree's `js`: whether JavaScript runs yet and, for a split bundle, the chunks loaded so far; `islands`:
    /// how many islands were mounted fresh, adopted by a re-render (kept their React state) and unmounted so far.
    var agentInfo: [String: Any] {
        if engine?.isModal == true { return ["running": true, "paused": "a dialog is open"] } // JS waits in alert()/confirm()/prompt()
        guard let engine, let json = engine.query("__nnRuntimeInfo", [], as: .string),
              let info = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else { return ["running": false] }
        return ["running": true, "chunks": info["chunks"] ?? NSNull(),
                "islands": ["mounted": counts.mounted, "adopted": counts.adopted, "unmounted": counts.unmounted]]
    }

    /// Islands mounted fresh, adopted by a re-render, unmounted (agent tree).
    private var counts = (mounted: 0, adopted: 0, unmounted: 0)

    /// The JS handle of the island mounted in `el` (agent tree `islandHandle`).
    func islandHandle(_ el: NNElement, in screen: NNScreenController) -> Any? {
        session(for: screen)?.handle(of: el)
    }

    /// The topmost screen in a window (module presentation, navigation outside events).
    var visibleScreen: NNIslandScreen? {
        NNBridgeThread.expectMain("NNIslandsRuntime.visibleScreen") // (UIKit: the screens' windows)
        return screens.last { $0.controller?.viewIfLoaded?.window != nil } ?? screens.last
    }

    // MARK: - NNIslandHost

    func screen(_ screen: NNScreenController, didMount islands: [NNElement]) {
        guard let s = session(for: screen) else { return }
        let roots = islands.filter(NNIslandScreen.isTopLevel)
        s.beginRender(roots)
        // views the new tree did not take wait for the islands' props: an override passed to an island as a prop is
        // made when its props are described (mountPendingNow), and takes the view it had
        if s.pending.isEmpty { s.overrides.drain() }
        if s.asksSlots { slotsChanged(s) } // other content under the same route: the slot segment hooks ask again
        else if roots.isEmpty, !islands.isEmpty {
            // A retained client layout mounts its nested page synchronously in serverChildrenChangedIn.
            // No top-level mount runs setRoute first. Its first effect must see the destination URL.
            setRoute(s)
        }
        var kept = 0 // islands the launch snapshot filled
        if !s.frameShown, s === screens.first, let bundle, let root = screen.document.root { // the launch's first frame: the islands' kept render
            let shown = MainActor.assumeIsolated { NNLaunchSnapshot.show(in: NNIslandScreen.islands(in: root), document: screen.document, bundle: bundle, route: screen.route) }
            kept = shown.filled
            launch?.set("snapshotIslands", Double(shown.filled))
            launch?.set("snapshotLines", Double(shown.kept)) // bench: the kept islands the file had for this launch (-1: none)
        }
        if engine != nil {
            if islands.isEmpty { bootServerDocument(screen, s) }
            return mountPending(s)
        }
        let runs = !s.pending.isEmpty || NNHeadItem.runsScripts(screen.head)
        if s === screens.first { MainActor.assumeIsolated { NNRootTheme.launchRuns(runs) } }
        guard !s.pending.isEmpty else {
            // the document's inline / beforeInteractive scripts run without islands too (the docs' theme script on a
            // server-only page): JS starts for them, as Chrome runs them on every page load
            // instrumentation-client runs as the entry is evaluated, independently of document scripts.
            if runs || bundle?.manifest.instrumentation == true { launch = nil; bootScripts = runs; startEngine(preload: [], screen: s) }
            return
        }
        if s !== screens.first { launch = nil } // islands-ready is a launch metric of the first screen
        startEngine(preload: Self.clientModules(screen.payload), screen: s)
        if kept < s.pending.count { holdFrame(s) }
    }

    /// A mounted or restored server-only document has no first island. Its installed head
    /// can also be empty, retiring a beforeInteractive load from the previous document.
    private func bootServerDocument(_ screen: NNScreenController, _ s: NNIslandScreen) {
        guard let engine, s.pending.isEmpty,
              MainActor.assumeIsolated({ NNAppShell.router?.pages.last?.screen === screen }) else { return }
        if !passing { setRoute(s) }
        engine.call("__nnBoot", [NNHeadItem.runsScripts(screen.head)])
    }

    /// The engine starts for a page without islands whose scripts run (screen(_:didMount:)): `__nnBoot` once it is up.
    private var bootScripts = false

    /// Client modules a navigation is about to need (a link to their page is pressed): evaluated once the press's
    /// frame is on screen, or with the engine if JS has not started yet.
    func prefetch(_ modules: [String]) {
        let modules = modules.filter { nnGeneratedOverrides[$0] == nil }
        guard !modules.isEmpty else { return }
        guard let engine else {
            if !starting { launch = nil }
            return startEngine(preload: modules)
        }
        MainActor.assumeIsolated { NNFirstFrame.after { [weak engine] in engine?.preload(modules) } }
    }

    func screen(_ screen: NNScreenController, willUnmount islands: [NNElement]) {
        guard let s = session(for: screen) else { return }
        s.overrides.recycle()
        unmountLater(s, s.park())
    }

    /// A re-render calls didMount right away and adopts the parked islands (its mount task is queued first); otherwise
    /// the screen went away. The JS runs as a task (NNEventLoop), after that mount. Only the islands this park parked:
    /// a second render right after (a modal's refresh: the slot's answer and the page under's) parks its own, which
    /// its mount task, queued after this one, adopts.
    private func unmountLater(_ s: NNIslandScreen, _ generation: Int) {
        DispatchQueue.main.async { [weak self, weak s] in
            NNEventLoop.afterEvent { if let s { self?.unmountParked(s, by: generation) } }
        }
    }

    /// Only the islands and override views under `root` are handed to the next render; the rest of the screen (the
    /// layouts around a swapped route segment, parked pages) keeps its own.
    func screen(_ screen: NNScreenController, willReplace root: NNElement) {
        // a focused field there that the new tree takes over (an island's: its elements are kept) keeps its focus
        if let f = screen.document.focusedElement, f.closest({ $0 === root }) != nil {
            MainActor.assumeIsolated { NNTextControl.holdFocus(f, in: screen.document) }
        }
        guard let s = session(for: screen) else { return }
        // a shown fallback whose boundary goes with `root` stays mounted for the re-rendered boundary (syncSuspense)
        var taken: [ObjectIdentifier: Int] = [:]
        for at in s.suspended {
            guard let b = s.element(at).flatMap(NNSuspense.boundary), b.closest({ $0 === root }) != nil else { continue }
            if let i = taken[ObjectIdentifier(b)] { s.stashedFallbacks[i].ids.insert(at); continue }
            guard let holder = screen.takeFallback(of: b) else { continue }
            taken[ObjectIdentifier(b)] = s.stashedFallbacks.count
            s.stashedFallbacks.append((ids: [at], holder: holder))
        }
        let views = Self.overrideViews(under: root, in: screen.document)
        s.overrides.recycle { views.contains(ObjectIdentifier($0)) }
        unmountLater(s, s.park(under: root))
    }

    /// A parked page keeps its islands mounted (React state survives going back) and sees the route it had, not the
    /// screen's next one (`__nnFreezeRoute`): top-level islands by handle, islands nested in a client layout
    /// component's children (`"n<id>"`), which stay in that component's children while parked. Their effects clean up and
    /// run again when it is shown (`__nnParkIslands`, undone by `didRestore`): Next's hidden <Activity>.
    func screen(_ screen: NNScreenController, didPark root: NNElement, route: String) {
        guard let s = session(for: screen) else { return }
        let keys = s.parking(root)
        guard let engine, !keys.isEmpty, let state = NNModuleRegistry.json(routeState(for: route, screen: s)) else { return }
        engine.call("__nnFreezeRoute", [keys, state])
        engine.call("__nnParkIslands", [keys])
    }

    /// The named `<ViewTransition>`s mounted in the islands (`__nnViewTransitionBoundaries`): Render/NNViewTransition
    /// pairs them with a navigation's server boundaries.
    func viewTransitionBoundaries() -> [[String: Any]] {
        guard let engine, let json = engine.query("__nnViewTransitionBoundaries", [], as: .string),
              let list = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]] else { return [] }
        return list
    }

    /// The islands under `root` see `route` (nil: the screen's again) while the element stays in the document: the page
    /// under a presented route (NNRouter.syncPresentedFreeze), as a parked page's islands keep theirs (their effects stay:
    /// the page is seen).
    func freezeRoute(_ screen: NNScreenController, under root: NNElement, route: String?) {
        guard let s = session(for: screen), let engine else { return }
        let keys = s.freezeKeys(under: root)
        guard !keys.isEmpty else { return }
        if let route {
            guard let state = NNModuleRegistry.json(routeState(for: route, screen: s)) else { return }
            engine.call("__nnFreezeRoute", [keys, state])
        } else {
            follow(s, keys)
        }
    }

    /// The islands of `keys` follow the screen's route again, sent first (their effects and their render see the page's
    /// own, not the one left); and again when the navigation's end tells (`routeChanged`): slots it restores meanwhile
    /// may change it.
    private func follow(_ s: NNIslandScreen, _ keys: [Any]) {
        if !passing { // (a page passed over is never the route; the page shown is, when the passing ends)
            setRoute(s)
            routeSent = nil
        }
        engine?.call("__nnFreezeRoute", [keys, NSNull()])
    }

    func screen(_ screen: NNScreenController, didRestore root: NNElement) {
        guard let s = session(for: screen) else { return }
        let keys = s.unparking(root).keys
        if keys.isEmpty { bootServerDocument(screen, s) }
        else if engine != nil { follow(s, keys) }
    }

    func screen(_ screen: NNScreenController, willFree root: NNElement) {
        guard let s = session(for: screen) else { return }
        let views = Self.overrideViews(under: root, in: screen.document)
        s.overrides.discard { views.contains(ObjectIdentifier($0)) }
        let owner = s.unparking(root).owner
        for h in s.unmount(under: root) {
            engine?.call("__nnUnmountIsland", [h])
            counts.unmounted += 1
        }
        // islands of it nested in a client layout component's children: that component renders without them now
        if let owner { self.screen(screen, serverChildrenChangedIn: owner, replaced: nil) }
    }

    func screen(_ screen: NNScreenController, serverChildrenChangedIn island: NNElement, replaced: NNElement?) {
        guard let engine, let s = session(for: screen), let owner = s.owningIsland(of: island) else { return }
        s.reuseRoot = replaced
        let refreshed = s.refreshedProps(owner)
        s.reuseRoot = nil
        guard let (handle, props) = refreshed else { return }
        let json = NNPropsJSON.serialize(props)
        let previous = updatingChildrenOf
        updatingChildrenOf = handle
        engine.call("__nnUpdateIsland", [handle, json])
        updatingChildrenOf = previous
        screen.document.flush()
    }

    private static func overrideViews(under root: NNElement, in document: NNDocument) -> Set<ObjectIdentifier> {
        var out: Set<ObjectIdentifier> = []
        var stack = [root]
        while let el = stack.popLast() {
            if el.tag == "nn-override", let v = document.hostedView(for: el) { out.insert(ObjectIdentifier(v)) }
            stack.append(contentsOf: el.children)
        }
        return out
    }

    /// The screen's route changed (a navigation): JS sees the new one, so the layouts' islands follow it (usePathname
    /// moves a tab bar's active tab), as the web's do.
    func routeChanged(_ screen: NNScreenController) {
        guard let s = session(for: screen) else { return }
        setRoute(s)
    }

    /// An interactive back swipe began (true: the route below shows as the finger moves) or ended (false, after a
    /// cancelled one put the page back): what reports each route shown waits for the outcome (route.js __nnHoldRoute), and
    /// so do the effects of the pages it parked and showed (islands.js `applyParks`). Pages passed over on the way to
    /// another one (`history.go(-2)`, a pop to the root, `router.replace()`) run none: `passOver`.
    func holdRoute(_ on: Bool) {
        engine?.call("__nnHoldRoute", [on])
    }

    /// NNRouter goes over pages to another one (true), and is there (false): `holdRoute`, and the pages on the way are not
    /// sent as the route.
    func passOver(_ on: Bool) {
        passing = on
        holdRoute(on)
    }
    private var passing = false

    /// The screen of islands that asked next/navigation's slot segment hooks shows other content (a modal route's
    /// loading shell, then the server's; a slot's content that replaced a loading state; any segment or slot swap),
    /// maybe under the same route: the route state goes to JS again, so the hooks ask again (JS keeps their answers per
    /// route state). Screens whose islands never asked pay nothing.
    private func slotsChanged(_ s: NNIslandScreen) {
        if routeScreen === s { routeSent = nil }
        setRoute(s)
    }

    /// The native events the document / window has listeners for (`__nn.formOp("documentEvents")`, dom-element.js
    /// syncDocumentEvents): a bubbling one that reaches the root of its document unstopped is also sent to JS's
    /// document (id 0) as the walk's last call; none costs JS while nothing listens. Android: NNIslands.documentEvents.
    var documentEvents: Set<String> = [] { didSet { NNDocument.endListenersChanged(documentEvents) } }

    func actionNotFound(_ id: String, form: NNElement, in screen: NNScreenController) {
        guard let slot = form.closest({ $0.tag == "nn-slot" && $0.id > 0 }),
              screen.document.element(slot.id) === slot else { return }
        _ = dispatchJS(screen, "actionNotFound", "$actionNotFound", slot, slot.id, ["id": id])
    }

    func screen(_ screen: NNScreenController, dispatch event: String, to element: NNElement, payload: [String: Any]) -> NNEventResult {
        let name = "on" + event.prefix(1).uppercased() + event.dropFirst() // click → onClick
        let listens = element.id > 0 && element.props["$events"]?.array?.contains(.string(name)) == true
        guard listens || (element.parent == nil && !documentEvents.isEmpty) else { return [] }
        // a document listener: the target's ancestors go along, so JS finds the island element holding a server one
        // (dom-element.js nativeTarget); the root of the walk then hands the event to the document
        guard documentEvents.contains(name), payload["$nnEvent"] != nil else { return listens ? dispatchJS(screen, event, name, element, element.id, payload) : [] }
        var shared = payload
        if let id = payload["$nnTarget"] as? Int, var e = screen.document.element(id) {
            var path = [id]
            while let p = e.parent { path.append(p.id); e = p }
            shared["$nnPath"] = path
        }
        var result: NNEventResult = listens ? dispatchJS(screen, event, name, element, element.id, shared) : []
        if element.parent == nil, !result.contains(.stopPropagation) {
            if result.contains(.preventDefault) { shared["$nnPrevented"] = true }
            result.formUnion(dispatchJS(screen, event, name, element, 0, shared))
        }
        return result
    }

    #if NN_EXPERIMENTAL_JS_WORKER
    // A listener can stop the walk to an ancestor or the document even
    // after UIKit owns the pan. Only the last recipient needs no reply.
    private func isLastListener(_ element: NNElement, _ id: Int, _ name: String) -> Bool {
        if id == 0 { return true }
        guard !documentEvents.contains(name) else { return false }
        var ancestor = element.parent
        while let node = ancestor {
            if node.id > 0 && node.props["$events"]?.array?.contains(.string(name)) == true { return false }
            ancestor = node.parent
        }
        return true
    }
    #endif

    private func withOrigin<T>(_ screen: NNIslandScreen?, _ element: NNElement?, _ work: () -> T) -> T {
        let previous = (activeScreen, activeElement)
        activeScreen = screen
        activeElement = element
        defer { (activeScreen, activeElement) = previous }
        return work()
    }

    private func dispatchJS(_ screen: NNScreenController, _ event: String, _ name: String, _ element: NNElement, _ id: Int, _ payload: [String: Any]) -> NNEventResult {
        guard let engine, let s = session(for: screen) else { return [] }
        #if DEBUG
        // a dialog opened by this handler could not take a tap (DOM/NNEventLoop.swift): the UIKit callback should hand
        // the event to NNEventLoop.afterEvent
        if MainActor.assumeIsolated({ NNApplication.eventDepth > 0 && !NNDocumentView.asking }), Self.reportedUnsafe.insert(event).inserted {
            log(2, "next-native (dev): '\(event)' was dispatched to JS from inside UIKit's event delivery; an alert() in its handler could not block there (NNEventLoop)")
        }
        #endif
        func send(_ args: NNJSArguments, post: Bool = false) -> NNEventResult {
            setRoute(s)
            if event == "click" || event == "pointerUp" || event == "keyDown" { NNMedia.activationTime = CACurrentMediaTime() } // a user gesture (DOM/NNMedia)
            // Hold the event during a dialog. Its native default cannot run now.
            if engine.isModal {
                engine.call("__nnDispatch", args)
                return [.preventDefault]
            }
            if post {
                engine.call("__nnDispatch", args)
                return []
            }
            let result = engine.call("__nnDispatch", args, as: .int32)
            return NNEventResult(rawValue: Int(result ?? 0))
        }
        let values: [Any] = [id, name, NNModuleRegistry.json(payload) ?? "{}"]
        #if NN_EXPERIMENTAL_JS_WORKER
        if engine.worker != nil {
            // A timer may finish while main waits for a click. A posted scroll
            // may finish after dispatch returns. Bind the origin to the UI
            // work requested by this event, for exactly as long as it runs.
            // NNDocument.pointer marks pan moves as uncancelable. Keep
            // the first move and every move that can claim a drag synchronous.
            let pan = engine.postPanMoves && event == "touchMove" &&
                payload["cancelable"] as? Bool == false && payload["$nnEvent"] != nil &&
                isLastListener(element, id, name)
            let post = s === visibleScreen && (pan || (event == "scroll" && !documentEvents.contains(name)))
            let args = NNJSArguments.event(values, post: post) { [weak self, weak s, weak element] work in
                guard let self else { return work() }
                self.withOrigin(s, element, work)
            }
            return send(args, post: post)
        }
        #endif
        // Keep the event result synchronous and finish before the next listener.
        // Reads inside the handler still force layout. The worker above already
        // batches its writes through NNJSChannel.
        return withOrigin(s, element) { batched { send(.values(values)) } }
    }

    #if DEBUG
    private static var reportedUnsafe: Set<String> = []
    #endif

    // MARK: - NNModuleContext

    var presentingViewController: UIViewController? {
        var vc: UIViewController? = (activeScreen ?? visibleScreen)?.controller
        while let presented = vc?.presentedViewController, !presented.isBeingDismissed { vc = presented }
        return vc
    }

    // MARK: - Mounting

    #if DEBUG
    /// Dev: mounts the screens a missing client module held, once a patch added modules to the registry (NNDevClient).
    /// Android: NNIslands.mountHeld.
    func mountHeld() {
        for s in screens where !s.pending.isEmpty { mountPending(s) }
    }

    /// Dev: whether one of `modules` is one the loaded islands lack (islands.js __nnHolds asks the companion for it), or
    /// the islands' engine is starting (NNRouter.retryHeld once it runs). False without islands yet.
    func lacksModules(_ modules: [String]) -> Bool {
        guard onMissingModule != nil, !modules.isEmpty else { return false }
        if starting { return true }
        guard let engine, !engine.isHeld, let refs = try? JSONSerialization.data(withJSONObject: modules) else { return false }
        return engine.call("__nnHolds", [String(decoding: refs, as: UTF8.self)], as: .bool) == true
    }
    #endif

    /// Mounts a screen's pending islands as a task (NNEventLoop): mounting runs effects, and an alert() in one must be
    /// able to block. Render callers (navigation responses, main-actor tasks) are often inside a main-queue block.
    private func mountPending(_ s: NNIslandScreen) {
        NNEventLoop.asTask { [weak self, weak s] in if let s { self?.mountPendingNow(s) } }
    }

    private func mountPendingNow(_ s: NNIslandScreen) {
        guard let engine, s.frameShown else { return }
        // JS is paused in an alert(): mount once it may run (each mount call needs the previous one's result)
        guard !engine.isHeld else { return engine.whenRunnable { [weak self, weak s] in if let s { self?.mountPendingNow(s) } } }
        let t0 = NNJSEngine.now()
        if s === screens.first { launch?.mark("mountStart") }
        let islands = s.pending
        // dev: a module the loaded islands lack holds the whole screen (it stays pending) until the islands reload
        // brings it, so the screen mounts once (islands.js __nnHolds; NNDevClient.ensure). Android: NNIslands.mountPending.
        if onMissingModule != nil, !islands.isEmpty,
           let refs = try? JSONSerialization.data(withJSONObject: islands.map(NNIslandScreen.moduleRef)),
           engine.call("__nnHolds", [String(decoding: refs, as: UTF8.self)], as: .bool) == true { return }
        s.pending = []
        // (new islands: the payload that brought them may change what the route state reports under the same route, a
        // parallel slot's params after a navigation whose answer came later: useParams() in the slot)
        // (apps with parallel slots only: elsewhere the state follows the route alone, and a list mounting rows while it
        // scrolls walks no tree)
        if !islands.isEmpty { setRoute(s, recheck: MainActor.assumeIsolated { NNAppShell.router?.bundle?.routeTable?.hasSlots == true }) }
        batch = []
        mounting = true
        let mounted = islands.isEmpty ? [] : s.mountedIds
        for el in islands {
            let mark = s.mark
            if let document = s.document { document.animationClock = MainActor.assumeIsolated { NNLaunchSnapshot.take(el, in: document) } }
            defer { s.document?.animationClock = nil }
            // The patch kept the mounted placeholder. Its JS rows are not server children to put in a slot.
            if mounted.contains(el.id), let (handle, props) = s.refreshedProps(el, dataUpdate: true) {
                engine.call("__nnUpdateIsland", [handle, NNPropsJSON.serialize(props)])
                continue
            }
            s.reusesNested = s.willAdopt(el)
            let props = NNPropsJSON.serialize(s.islandProps(el))
            s.reusesNested = false
            if let m = s.adopt(into: el) {
                engine.call("__nnUpdateIsland", [m.handle, props])
                counts.adopted += 1
            } else if let handle = engine.call("__nnMountIsland", [el.id, NNIslandScreen.moduleRef(el),
                                                                   el.island?.client.exportName ?? "default", props, s.id], as: .int32),
                      handle > 0 {
                s.record(handle: Int(handle), placeholder: el)
                lastHandle = max(lastHandle, Int(handle))
                counts.mounted += 1
            } else {
                s.restore(from: mark)
            }
        }
        s.overrides.drain()
        unmountParked(s)
        mounting = false
        syncSuspense(s, flush: false)
        let dirty = batch ?? []
        batch = nil
        for d in dirty where d !== s { d.document?.flush() }
        if !islands.isEmpty, s === screens.first { MainActor.assumeIsolated { NNRootTheme.settle() } } // its scripts ran
        if !islands.isEmpty || dirty.contains(where: { $0 === s }) { s.document?.flush() }
        if coveredLaunch === s, s.pending.isEmpty { // (in the mount's commit: finishLaunch flushes it)
            coveredLaunch = nil
            launch?.mark("frameCoverEnd")
            MainActor.assumeIsolated { NNSplash.launchIslandsMounted() }
        }
        if let launch, s === screens.first { finishLaunch(launch, mountMs: NNJSEngine.now() - t0) }
        if !islands.isEmpty, let controller = s.controller {
            MainActor.assumeIsolated { controller.prefetchVisibleLinks() } // (the scan waited for this mount)
            MainActor.assumeIsolated { if NNScreenMarks.isEnabled { NNScreenMarks.islandsMounted(controller) } }
        }
    }

    private func unmountParked(_ s: NNIslandScreen, by generation: Int? = nil) {
        for m in s.takeParked(by: generation) {
            MainActor.assumeIsolated { NNTextControl.releaseHeld(under: m.parkedChildren) } // not adopted: its field's blur
            engine?.call("__nnUnmountIsland", [m.handle])
            counts.unmounted += 1
        }
    }

    /// Screens whose controller is gone: drop their JS root.
    private func prune() {
        for s in screens where s.controller == nil { engine?.call("__nnUnmountScreen", [s.id]) }
        screens.removeAll { $0.controller == nil }
    }

    private func setRoute(_ s: NNIslandScreen, recheck: Bool = false) {
        guard let engine, let route = s.controller?.route else { return }
        let sent = route + "\u{0}" + (routeTab?() ?? "")
        let same = routeScreen === s && routeSent == sent
        guard !same || recheck else { return }
        let state = NNModuleRegistry.json(routeState(for: route, screen: s)) ?? "{}"
        if same, state == routeStateSent { return }
        routeScreen = s
        routeSent = sent
        routeStateSent = state
        engine.call("__nnSetRoute", [state, s.id])
    }

    private func routeState(for route: String, screen s: NNIslandScreen) -> [String: Any] {
        let parts = route.split(separator: "?", maxSplits: 1).map(String.init)
        var state = routeState?(route) ?? ["pathname": parts.first ?? "/", "search": parts.count > 1 ? "?" + parts[1] : "", "params": [String: String]()]
        state["screen"] = s.id // web history is per screen (src/runtime/web/location.js)
        // useParams() also reports the params of what the screen's other parallel slots show (Next's getSelectedParams)
        if let tree = s.controller?.payload?.tree, case let slot = NNSegments.slotParams(in: tree), !slot.isEmpty {
            state["params"] = (state["params"] as? [String: Any] ?? [:]).merging(slot) { $1 }
        }
        return state
    }

    // MARK: - Engine

    /// Capture the URL on the owner thread. The engine can evaluate instrumentation on another thread.
    private func startupRoute(_ screen: NNIslandScreen?) -> String? {
        guard let screen, let route = screen.controller?.route else { return nil }
        return NNModuleRegistry.json(routeState(for: route, screen: screen))
    }

    /// For the first screen with islands (or a pressed link to one): create the engine and evaluate the bundle and
    /// `modules` in the background; the screens mount when it is ready (and on screen).
    /// A thread of its own rather than a GCD worker: JavaScriptCore's per-thread allocation caches are released when
    /// it exits, which keeps ~0.5 MiB off the footprint after launch. The VM made here keeps JavaScriptCore's timers on
    /// this thread's run loop, which ends with it: no idle collection, no FinalizationRegistry callbacks. A VM made on
    /// the main thread runs them, but cost +0.5 MiB of libpas at launch and freed nothing.
    private func startEngine(preload modules: [String], screen: NNIslandScreen? = nil) {
        guard !starting, let bundle, bundle.manifest.islands != nil else { return }
        starting = true
        launch?.mark("jsStart")
        if Thread.isMainThread { NNWebPlatformIOS.snapshotEnvironment() } // what the launch thread's modules read (JS-16)
        let generation = generation
        let route = bundle.manifest.instrumentation == true ? startupRoute(screen ?? visibleScreen) : nil
        let made = NNStartedEngine()
        engineStart = made
        let thread = Thread {
            made.engine = self.makeEngine(bundle, startupRoute: route)
            made.engine?.preload(modules)
            made.ready.signal()
            DispatchQueue.main.async { self.engineStarted(made, generation) }
        }
        thread.name = "next-native js"
        thread.qualityOfService = .userInitiated
        thread.start()
    }

    /// The engine `startEngine` made is ready (main thread): JS runs and the screens mount. Once: the launch hold may
    /// have taken it before this block ran (`holdFrame`).
    private func engineStarted(_ made: NNStartedEngine, _ generation: Int) {
        guard engineStart === made else { return }
        engineStart = nil
        guard generation == self.generation else { return }
        starting = false
        guard let engine = made.engine else { return }
        self.engine = engine // before start(): the calls it runs (held while the bundle evaluated) may reach the runtime
        startCalls(engine)
        // The visible page may have changed during evaluation. A server-only page has no mount to set it.
        if !passing, let shown = visibleScreen { setRoute(shown) }
        if bootScripts { bootScripts = false; engine.call("__nnBoot", []); MainActor.assumeIsolated { NNRootTheme.settle() } }
        launch?.engineReady(engine)
        screens.forEach(mountPending)
        #if DEBUG
        MainActor.assumeIsolated { NNAppShell.router?.retryHeld() } // (a push held on the islands: NNRouter.retryHeld)
        #endif
    }

    private func startCalls(_ engine: NNJSEngine) {
        engine.start()
        #if NN_EXPERIMENTAL_JS_WORKER
        // Test binaries can compare both paths. Hand the context over before
        // boot and mount, at the same point during a reload.
        if ProcessInfo.processInfo.arguments.contains("-NNJSWorker") {
            let reserve = ProcessInfo.processInfo.arguments.contains("-NNMotionReserve") ? 64 : 0
            engine.enableWorker(NNJSChannel(motionReserve: reserve, batch: { [weak self] writes in self?.batched(writes) }))
        }
        #endif
    }

    /// The engine being made on the JS launch thread (nil once taken).
    private var engineStart: NNStartedEngine?

    /// How long a screen's first frame may wait for its client components while JS starts (ms; `-NNClientFirstFrameMs`,
    /// 0 = no wait): Chrome's first paint has their server-rendered HTML, so the launch (or the first page with client
    /// components after a launch without) shows them in its first frame, not a moment later with the layout jumping
    /// (client-first-frame). Past it the frame shows what is there and they mount once JS is ready, as before.
    static let launchHoldMs: Int = UserDefaults.standard.object(forKey: "NNClientFirstFrameMs") == nil ? 200 : UserDefaults.standard.integer(forKey: "NNClientFirstFrameMs")

    /// `s` has client components and JS is starting: once the main thread's current work is done (the rest of this
    /// render: a run-loop block, which runs before the run loop's next source, UIKit's update cycle among them, commits
    /// the frame), the main thread waits for the engine at most `launchHoldMs`, then mounts them, so the next frame has
    /// them (a route the server answers at launch: the splash stays meanwhile; the launch's own first frame is covered
    /// instead, `coverLaunchFrame`). Not a before-waiting observer: UIKit (iOS 26) also
    /// commits from its update cycle's source before the run loop waits (Vela's landing, mounted when the server answered,
    /// showed its card without them). The JS launch thread never waits on the main thread (calls made while the bundle evaluates are held
    /// until `start()`), so the wait cannot deadlock. Not when the launch snapshot filled them all (`screen(_:didMount:)`):
    /// its first frame has their content already. Android: NNIslands.holdsLaunchFrame + MainActivity's first-draw hold.
    private func holdFrame(_ s: NNIslandScreen) {
        guard Self.launchHoldMs > 0, let made = engineStart, !s.pending.isEmpty, heldFrame == nil else { return }
        if s === screens.first { launch?.mark("frameHoldArmed") }
        let generation = generation
        let main = CFRunLoopGetMain()
        heldFrame = (s, made, generation)
        CFRunLoopPerformBlock(main, CFRunLoopMode.commonModes.rawValue) { [weak self] in self?.releaseHeldFrame() }
        CFRunLoopWakeUp(main)
    }

    /// The screen whose next frame waits for its islands (`holdFrame`), until `releaseHeldFrame` ran.
    private var heldFrame: (screen: NNIslandScreen, made: NNStartedEngine, generation: Int)?

    /// The launch screen the splash overlay covers until its islands mounted (`coverLaunchFrame`).
    private var coveredLaunch: NNIslandScreen?

    /// The scene's connection (App/NNSplash.install, after the window became visible), where UIKit commits the launch's
    /// first frame: when that frame would wait for the launch screen's client components (`holdFrame`), the splash
    /// overlay (the launch screen's picture: nothing changes on screen) covers it until they mounted, `launchHoldMs` at
    /// most, and leaves in the mount's commit. The main thread does not wait there: holding it serialized the launch's
    /// work after the connection (~140 ms in the lab, the first frame's) behind the bundle's evaluation, so a module
    /// with 120 ms of top-level work showed the complete page ~115 ms later than with no hold at all
    ///. The engine starts and mounts as without a hold. True when it covers.
    func coverLaunchFrame() -> Bool {
        guard let held = heldFrame, held.screen === screens.first else { return false }
        heldFrame = nil // (its run-loop block finds nothing to release)
        coveredLaunch = held.screen
        launch?.mark("frameCover")
        return true
    }

    /// A frame after the launch's (the launch's own is covered: `coverLaunchFrame`) comes after the main thread's current
    /// work (`holdFrame`'s run-loop block, which calls this). Waits for the engine (`launchHoldMs` at most), then mounts.
    private func releaseHeldFrame() {
        guard let (s, made, generation) = heldFrame else { return }
        heldFrame = nil
        let first = s === screens.first
        if first { launch?.mark("frameHoldStart") }
        guard !s.pending.isEmpty, made.ready.wait(timeout: .now() + .milliseconds(Self.launchHoldMs)) == .success else {
            if first { launch?.mark("frameHoldTimeout") }
            return
        }
        if first { launch?.mark("frameHoldEnd") }
        // what the launch thread sent to main while the bundle evaluated (NNBridgeThread.onMain: documentEvents,
        // <html>'s attributes) runs first, as when engineStarted runs from its own main-queue block behind those hops:
        // after the mount they would undo what its effects set (client-first-frame-fix)
        NNBridgeThread.runQueued()
        engineStarted(made, generation)
        guard let engine, engine === made.engine else { return }
        s.frameShown = true
        NNEventLoop.runAsTask { mountPendingNow(s) }
    }

    private func makeEngine(_ bundle: NNBundle, startupRoute: String?) -> NNJSEngine? {
        guard let file = bundle.manifest.islands else { return nil }
        guard let url = bundle.file(file), let source = try? String(contentsOf: url, encoding: .utf8) else {
            log(3, "next-native: cannot read \(file)")
            return nil
        }
        let engine = NNJSEngine(scripts: { [bundle] in bundle.file($0) }) { [weak self] level, message in self?.log(level, message) }
        installBridge(engine)
        NNDeployments.install(on: engine, bundle: bundle, modules: nnGeneratedModules.map { $0.moduleName }, startupRoute: startupRoute)
        NNWebHost.install(on: engine) // web APIs (JS/Web)
        return engine.evaluate(source, url: URL(string: "next-native://islands.js")!) ? engine : nil
    }

    /// `__nn` (views, router) and the module half of `__nnHost` (SPEC §4.4). (Internal: the DOM suite installs it on a
    /// "next-native js" thread, bridge-thread-audit.)
    func installBridge(_ engine: NNJSEngine) {
        engine.timerBatch = { [weak self] body in
            guard let self else { return body() }
            self.batched(body)
        }
        let commit: @convention(block) (String, Int) -> Void = { [weak self, weak engine] ops, root in
            NNBridgeThread.onMain { [weak self, weak engine] in
                guard let self, let engine, engine === self.engine else { return }
                self.commit(ops, root: root)
            }
        }
        // module code on the JS launch thread may navigate at import (`location.href = …`, window.next.router.*): the
        // router natives run on main, in order (NNBridgeThread)
        let onMain = NNBridgeThread.onMain
        let navigate: @convention(block) (String, String) -> Void = { [weak self] url, options in onMain {
            let o = (try? JSONSerialization.jsonObject(with: Data(options.utf8))) as? [String: Any]
            let island = o?["island"] as? Int ?? 0
            let nested = island > 0 && self?.updatingChildrenOf == island
            let navigate: () -> Void = { [weak self] in
                MainActor.assumeIsolated { NNViewTransition.pendingTypes = o?["transitionTypes"] as? [String] }
                if island > 0 { self?.onNavigationFrom?(island, nested) }
                MainActor.assumeIsolated { NNRouter.pendingGesture = o?["gesture"] as? Bool ?? false }
                defer { MainActor.assumeIsolated { NNRouter.pendingGesture = false } }
                self?.navigate(url, replace: o?["replace"] as? Bool ?? false, scroll: o?["scroll"] as? Bool ?? true)
                self?.navigationStarted(o?["nav"] as? Int ?? 0)
            }
            // Let the router park the previous page and finish publishing the new one before a mount
            // effect in a client layout can push or replace it.
            if nested {
                MainActor.assumeIsolated {
                    if let page = NNAppShell.router?.top, page.afterMount != nil {
                        page.afterMount?.append(navigate)
                    } else {
                        NNEventLoop.afterEvent(navigate)
                    }
                }
            } else {
                navigate()
            }
        } }
        let openURL: @convention(block) (String) -> Void = { url in
            guard let url = URL(string: url) else { return }
            onMain { MainActor.assumeIsolated { if let router = NNAppShell.router { router.openExternal(url) } else { NNOpenOutside.open(url) } } }
        }
        let back: @convention(block) (Int) -> Void = { [weak self] nav in onMain {
            if let screen = self?.currentScreen {
                if let onBack = self?.onBack { onBack(screen) } else { screen.navigationController?.popViewController(animated: true) }
            }
            self?.navigationStarted(nav)
        } }
        let refresh: @convention(block) () -> Void = { [weak self] in onMain {
            if let screen = self?.currentScreen { self?.onRefresh?(screen, nil) }
        } }
        let forward: @convention(block) (Int) -> Void = { [weak self] nav in onMain { self?.onForward?(); self?.navigationStarted(nav) } }
        // an island's first render waits outside every Suspense boundary (`waits`), or no longer does (islands.js)
        // An island under a kept server boundary (Render/NNSuspense) does not hold its page: the boundary shows its
        // fallback while it waits, as React's does on the web.
        let islandHeld: @convention(block) (Int, Bool, Int) -> Void = { [weak self] at, waits, root in onMain { [weak self] in
            guard let self else { return }
            if let s = screens.first(where: { $0.id == root }), s.suspended.contains(at) || waits && suspendsToBoundary(s, at) {
                if waits { s.suspended.insert(at) } else { s.suspended.remove(at) }
                if !mounting { NNEventLoop.afterEvent { [weak self, weak s] in if let s { self?.syncSuspense(s, flush: true) } } }
                return
            }
            let key = "\(root):\(at)"
            if waits { holdCount += 1; holds[key] = holdCount } else if holds.removeValue(forKey: key) == nil { return }
            MainActor.assumeIsolated { self.onHoldsChanged?() }
        } }
        // (`link`: a web island's next/link in view, webview/next-link.js: a link as any other)
        let prefetch: @convention(block) (String, String, Bool) -> Void = { [weak self] url, kind, link in onMain {
            if let screen = self?.currentScreen { self?.onPrefetch?(screen, url, NNLinkPrefetch(kind: kind), link) }
        } }
        // error.tsx `reset()`: render the screen's payload again (after the event that called it)
        // error.tsx's / global-error.js's reset(): what the page showed renders again. A page's payload that is only its
        // segment (a navigation's answer below the layouts it shares with the page before) renders in place of that
        // segment, the layouts above it (their islands) as they are; rendered whole it lost them (a dynamic page's
        // reset after a server form's thrown action: next-conformance-5). Without a place for it (the boundary is above
        // its segment): the page loads again. Android keeps the tree it showed (NNScreen.beforeError).
        let reset: @convention(block) () -> Void = { [weak self] in onMain { [weak self] in
            guard let self, let screen = currentScreen else { return }
            DispatchQueue.main.async { [weak self] in self?.renderAgain(screen) }
        } }
        // a client component threw while rendering or in an effect (its island's boundary, islands.js): the error.tsx
        // (or for notFound() / forbidden() / unauthorized() the HTTP fallback) above it shows after this commit; the answer (is there one?) tells the dev shell it was handled. Islands
        // render on the main thread (commit). `root` is the island's screen (its React root, as `commit`'s): view ids
        // are per document, and the error can commit after its event, when the screen in front is another one. `at`
        // is the island's id in JS: an island a re-render adopted (a navigation in place, the same module) keeps its
        // first placeholder's id, an alias of the new one (NNIslandScreen.element). `global`: without an error.tsx above
        // it, global-error.js shows (not for native's own gaps: islands.js segmentError).
        let reportError = { [weak self] (at: Int, message: String, digest: String, root: Int, global: Bool) -> Bool in
            guard let self, let s = screens.first(where: { $0.id == root }) ?? activeScreen ?? visibleScreen,
                  let screen = s.controller else { return false }
            let handled = MainActor.assumeIsolated { screen.errorSegment(above: s.element(at), digest: digest.isEmpty ? nil : digest) != nil }
            screen.showClientErrorAfterCommit { [weak s] screen in
                guard let island = s?.element(at) else { return }
                screen.showClientError(above: island, message: message, digest: digest.isEmpty ? nil : digest, global: global)
            }
            return handled
        }
        // During bundle evaluation the launch thread cannot wait for the UI to answer.
        let islandError: @convention(block) (Int, String, String, Int, Bool) -> Bool = { at, message, digest, root, global in
            if let handled = NNBridgeThread.read({ reportError(at, message, digest, root, global) }) { return handled }
            onMain { _ = reportError(at, message, digest, root, global) }
            return false
        }
        // what the segments between island `at` and island `above` (an app's own error boundary renders in it) take
        // from it (islands.js boundaryFor: "error", HTTP fallback statuses), asked while the island first renders
        let boundariesBetween: @convention(block) (Int, Int, Int) -> String = { [weak self] at, above, root in
            NNBridgeThread.read { [weak self] in
                guard let self, let s = screens.first(where: { $0.id == root }) ?? activeScreen ?? visibleScreen,
                      let screen = s.controller else { return "" }
                return MainActor.assumeIsolated { screen.boundariesBetween(s.element(at), s.element(above)) }
            } ?? ""
        }
        // island `at` caught a redirect (islands.js `redirected`): its segment renders anew, as Next's RedirectBoundary's
        let remountSegment: @convention(block) (Int, Int) -> Void = { [weak self] at, root in onMain { [weak self] in
            guard let self, let s = screens.first(where: { $0.id == root }), let screen = s.controller, let el = s.element(at) else { return }
            MainActor.assumeIsolated { self.remountSegment(above: el, in: screen, except: at) }
        } }
        let missingModule: @convention(block) (String) -> String? = { [weak self] ref in self?.onMissingModule?(ref) }
        engine.install("__nn", ["commit": commit, "navigate": navigate, "openURL": openURL, "back": back, "refresh": refresh,
                                "forward": forward, "reset": reset, "prefetch": prefetch, "islandError": islandError, "boundariesBetween": boundariesBetween,
                                "missingModule": missingModule, "islandHeld": islandHeld, "remountSegment": remountSegment])

        // NNModule methods run on the main thread (SPEC §4.9); module code evaluated on the JS launch thread reaches
        // these too: async calls hop to main, sync ones throw there.
        let callModule: @convention(block) (String, String, String, Int) -> Void = { [weak self, weak engine] module, method, args, callback in
            // settled from a run-loop block, never inside a drain of the main dispatch queue (an alert() in the
            // promise callback must be able to close: NNEventLoop)
            let call: () -> Void = { self?.modules.call(module, method, argsJSON: args) { ok, result in
                NNEventLoop.afterEvent { engine?.call("__nnResolve", [callback, ok, result]) }
            } }
            NNBridgeThread.onMain(call)
        }
        let callModuleSync: @convention(block) (String, String, String) -> String = { [weak self] module, method, args in
            do {
                #if NN_EXPERIMENTAL_JS_WORKER
                if let worker = NNJSChannel.current {
                    let result: Result<String, NNModuleError>? = worker.read { [weak self] in
                        do { return .success(try self?.modules.callSync(module, method, argsJSON: args) ?? "null") }
                        catch let error as NNModuleError { return .failure(error) }
                        catch { return .failure(NNModuleError(code: "E_MODULE", message: "\(error)")) }
                    }
                    return try result?.get() ?? "null"
                }
                #endif
                guard Thread.isMainThread else {
                    throw NNModuleError(code: "E_THREAD", message: "synchronous native calls are not available while modules evaluate; call it from a component or an effect")
                }
                return try self?.modules.callSync(module, method, argsJSON: args) ?? "null"
            } catch {
                let e = error as? NNModuleError ?? NNModuleError(code: "E_MODULE", message: "\(error)")
                if let context = JSContext.current(), let exception = JSValue(newErrorFromMessage: "\(module).\(method): \(e.message)", in: context) {
                    exception.setValue(e.code, forProperty: "code")
                    context.exception = exception // thrown in JS when this returns
                }
                return ""
            }
        }
        engine.install("__nnHost", ["callModule": callModule, "callModuleSync": callModuleSync])
        NNFormsBridge.install(engine) // forms and Server Actions: Forms/NNFormsBridge.swift
        // web islands (WebIslands/): the result of a function prop the web side called
        let webReply: @convention(block) (Int, Int, Bool, String) -> Void = { [weak self] viewId, callId, ok, json in NNBridgeThread.onMain {
            let view = self?.screens.lazy.compactMap { s in s.document?.element(viewId).flatMap { s.document?.hostedView(for: $0) } }.first
            (view as? NNWebIslandView)?.reply(callId: callId, ok: ok, json: json)
        } }
        engine.install("__nn", ["webReply": webReply])
    }

    /// The client modules a payload's islands use (registry keys, or raw Flight ids); overrides use none.
    static func clientModules(_ payload: NNRoutePayload?) -> [String] {
        (payload?.clientModules ?? []).compactMap { ref in
            ref.builtin == nil && ref.modulePath.flatMap({ nnGeneratedOverrides[$0] }) == nil ? ref.modulePath ?? ref.id : nil
        }
    }

    /// `body`'s commits are laid out once at its end, as a browser lays out once per frame after its rAF callbacks (a
    /// geometry read lays out before: NNDocument.flushForRead). A frame of base-ui-docs' /menu ran ~170 callbacks that
    /// each committed and each laid out the whole page. Android:
    /// NNIslands.batched (lockstep). Main.
    func batched<T>(_ body: () -> T) -> T {
        if batch != nil { return body() }
        batch = []
        defer {
            let dirty = batch ?? []
            batch = nil
            for d in dirty { d.document?.finishFrame() }
        }
        return body()
    }

    // An imperative operation can change native state without another React commit.
    func afterFormOp(_ op: String) {
        guard let batch, !batch.isEmpty else { return }
        switch op {
        case "rect", "rects", "sizes", "style", "customProperty": break
        default: for screen in batch { screen.document?.invalidateMeasuredFrame() }
        }
    }

    /// Inside mountPendingNow's mount calls: islandHeld leaves the kept boundaries to its end (syncSuspense).
    private var mounting = false

    /// Whether island `at`'s first-render wait goes to its kept boundary (Render/NNSuspense): one new in the navigation
    /// that rendered it; else (none, or one in a layout shared with the page navigated from) it holds the page.
    private func suspendsToBoundary(_ s: NNIslandScreen, _ at: Int) -> Bool {
        guard let b = s.element(at).flatMap(NNSuspense.boundary) else { return false }
        return MainActor.assumeIsolated { NNSuspense.isNew(b, from: s.controller?.suspenseFrom) }
    }

    /// The kept server boundaries of `s` whose islands wait show their fallback, the others their content
    /// (Render/NNSuspense): after a mount pass (a re-render's new placeholders adopted the waiting islands), and after
    /// the event in which an island stopped waiting (its content committed) or began outside a mount.
    /// After a mount pass (`flush` false) the fallbacks a re-render took out (`willReplace`) show for the re-rendered
    /// boundaries of their islands, or go.
    private func syncSuspense(_ s: NNIslandScreen, flush: Bool) {
        guard let controller = s.controller, let document = s.document else { return }
        let boundaries = s.suspended.compactMap { s.element($0).flatMap(NNSuspense.boundary) }.filter { document.element($0.id) === $0 }
        let stashed = flush ? [] : s.stashedFallbacks
        if !flush { s.stashedFallbacks = [] }
        let changed = MainActor.assumeIsolated { () -> Bool in
            for (ids, holder) in stashed {
                if let b = boundaries.first(where: { b in ids.contains { s.element($0).flatMap(NNSuspense.boundary) === b } }) {
                    controller.adoptFallback(holder, for: b)
                } else {
                    controller.freeFallback(holder)
                }
            }
            return controller.showFallbacks(boundaries)
        }
        guard changed, flush else { return }
        if batch == nil { s.document?.flush() } else if batch?.contains(where: { $0 === s }) == false { s.document?.commitPending = true; batch?.append(s) }
    }

    private func commit(_ json: String, root: Int) {
        guard let s = screens.first(where: { $0.id == root }) else { return }
        guard let ops = (try? FlightJSONReader.foundationValue(ArraySlice(json.utf8), ordered: true)) as? [Any] else {
            let message = "[uncaught] Malformed React commit for screen \(root) (\(json.utf8.count) bytes). Check the JS and shell versions."
            NSLog("%@", message)
            log(3, message)
            return
        }
        // Mounts and documents with pending writes still need layout.
        if !s.apply(ops), !mounting, batch?.isEmpty != false, s.document?.canSkipEmptyCommit == true { return }
        if batch == nil { s.document?.flush(); return }
        s.document?.commitPending = true // laid out at the batch's end, or by a geometry read before it (flushForRead)
        if batch?.contains(where: { $0 === s }) == false { batch?.append(s) }
    }

    private var currentScreen: NNScreenController? {
        NNBridgeThread.expectMain("the islands' current screen (a router native)")
        return (activeScreen ?? visibleScreen)?.controller
    }

    /// error.tsx's / global-error.js's reset() (above), and dev's Fast Refresh while one shows (`resetIslandError`).
    @MainActor private func renderAgain(_ screen: NNScreenController) {
        guard let payload = screen.payload else { return }
        guard let depth = NNSegments.topDepth(payload.tree) else { screen.render(payload); return }
        if screen.canSwap(depth: depth, payload: payload) { screen.swapSegment(depth: depth, payload: payload, disposal: .replace) }
        else { onRefresh?(screen, nil) }
    }

    /// Dev: a Fast Refresh applied while the screen in front shows an island's error (error.tsx, global-error.js): it
    /// renders again, as on the web React's refresh remounts the failed boundary (Chrome shows the fixed page; native
    /// kept error.tsx until a navigation: vela-dev-loop). True when it did.
    @discardableResult
    @MainActor func resetIslandError() -> Bool {
        guard let screen = currentScreen, screen.showsIslandError else { return false }
        renderAgain(screen)
        return true
    }

    /// After a navigation JS asked for (`nav`: its id inside a transition, else 0) was taken by the router.
    private func navigationStarted(_ nav: Int) {
        guard nav > 0 else { return }
        if let onNavigationStarted { onNavigationStarted(nav) } else { navigationDone(nav) }
    }

    private func navigate(_ url: String, replace: Bool, scroll: Bool) {
        guard let screen = currentScreen else { return }
        let origin = activeScreen?.controller === screen ? activeElement : nil
        if let onNavigate { onNavigate(screen, url, replace, scroll, origin) } else { log(2, "next-native: no navigator for \(url)") }
    }

    func log(_ level: Int, _ message: String) {
        #if DEBUG
        if Thread.isMainThread { NNTestScript.recordLog(level: level, message: message) }
        else { DispatchQueue.main.async { NNTestScript.recordLog(level: level, message: message) } }
        #endif
        guard let onLog else { return }
        if Thread.isMainThread { onLog(level, message) } else { DispatchQueue.main.async { self.onLog?(level, message) } }
    }

    private static let flushesLaunchCommit = !(NNLaunch.bench && UserDefaults.standard.object(forKey: "NNLaunchCommitFlush") != nil
                                                  && !UserDefaults.standard.bool(forKey: "NNLaunchCommitFlush"))

    private func finishLaunch(_ launch: NNIslandsLaunch, mountMs: Double) {
        self.launch = nil
        launch.set("mountMs", mountMs)
        launch.mark("mounted")
        launch.watchCommit(frameAfterWait: !Self.flushesLaunchCommit) // bench: when Core Animation commits what the mount changed
        // the mount's layers go to the render server now: UIKit commits the transaction only when the main thread is done
        // with what follows the mount (Halo: presenting its persistent sheet, ~15 ms on an iPhone 17 Pro), which held
        // the content back (launch-numbers-first-frame §2); bench A/B: -NNLaunchCommitFlush NO
        if Self.flushesLaunchCommit {
            CATransaction.flush()
            launch.mark("committed")
            launch.watchFrame()
        }
        MainActor.assumeIsolated {
            NNFirstFrame.after {
                launch.mark("islandsReady")
                launch.write()
                NNWebIslands.shared.warmAfterLaunch() // off the launch path: after the first screen's islands are on screen
                self.keepLaunchRender()
            }
        }
    }
}

extension NNIslandsRuntime {
    /// `launchSnapshot`: the launch screen's islands as rendered 5 s after they first mounted and whenever the app stops
    /// being active (the app switcher, from where a swipe ends the app without a background transition; Control Center, a
    /// system alert) or goes to the background, for the next cold launch's first frame (JS/NNLaunchSnapshot). When the
    /// screen shows another route by then (a tab, a pushed or presented page: one screen, NNRouter) the file goes: the
    /// launch page is parked under it and JS does not render a parked page, so its render may be older than the app's
    /// state (halo-launch-snapshot-default: a holding added on another tab, a source changed from Settings).
    @MainActor fileprivate func keepLaunchRender() {
        guard bundle?.manifest.launchSnapshot == true else { return }
        let keep = { [weak self] in
            guard let self, let bundle = self.bundle else { return }
            if let screen = self.screens.first?.controller, screen.route == bundle.manifest.initialRoute, let root = screen.document.root {
                NNLaunchSnapshot.keep(NNIslandScreen.islands(in: root), bundle: bundle)
            } else {
                NNLaunchSnapshot.forget()
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: keep)
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in MainActor.assumeIsolated { keep() } }
        }
    }
}

/// Runs `action` after the display-link callbacks of the first frame in which `screen` is in a window and laid
/// out: on launch that is the frame whose tick marks content-ready. Laid out = the root has a box, whatever its
/// height: a whole-page `'use client'` page shows nothing before its island mounts, and under a root layout whose
/// body has no margin (`* { margin: 0 }`, a Suspense-streamed document) its document is 0 px tall (a wait for a
/// height kept it blank). Android: MainActivity's first drawn frame (NNIslands.firstFrameShown).
private final class NNFirstFrameWatcher: NSObject {
    private weak var screen: NNScreenController?
    private let action: () -> Void

    private init(_ screen: NNScreenController, _ action: @escaping () -> Void) {
        self.screen = screen
        self.action = action
    }

    static func watch(_ screen: NNScreenController, _ action: @escaping () -> Void) {
        CADisplayLink(target: NNFirstFrameWatcher(screen, action), selector: #selector(tick(_:))).add(to: .main, forMode: .common)
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard let screen else { return link.invalidate() }
        guard screen.viewIfLoaded?.window != nil, screen.document.root?.box != nil else { return }
        link.invalidate()
        DispatchQueue.main.async(execute: action)
    }
}

/// A display link's first tick on the thread whose run loop it runs in (NNIslandsLaunch.watchFrame).
private final class NNBenchTick: NSObject {
    private let action: (Double) -> Void
    init(_ action: @escaping (Double) -> Void) { self.action = action }
    @objc func tick(_ link: CADisplayLink) {
        link.invalidate()
        action(NNBenchMarker.msSinceProcessStart())
        CFRunLoopStop(CFRunLoopGetCurrent())
    }
}

/// Islands launch milestones (ms since process start) and JS timings, written to Documents/nn-islands.json when the
/// first screen's islands are on screen, on bench launches only (NNLaunch.bench: `-NNBench YES`, DEBUG / NN_TEST_HOOKS). `processStartToContentMs` repeats `contentFrame` (else `islandsReady`), so
/// `--file nn-islands.json` measures islands-ready the way it measures content.
private final class NNIslandsLaunch {
    private var values: [String: Double] = [:]
    private var notes: [String: String] = [:]

    func mark(_ name: String) { values[name] = NNBenchMarker.msSinceProcessStart() }
    private static let writes = DispatchQueue(label: "next-native.islands-launch", qos: .utility)

    /// Bench launches: the main run loop's first wait after the mount, when Core Animation commits the transaction the
    /// mount changed (its layer tree, the views' layout and drawing): `commitStart` before UIKit's commit observer,
    /// `commitEnd` after every one. islands-ready's frame may come before it (a display-link source already signalled
    /// skips the wait), and then the content shows a frame after that mark.
    func watchCommit(frameAfterWait: Bool) {
        guard NNLaunch.bench else { return }
        let main = CFRunLoopGetMain()
        var calls: [String: (n: Int, ms: Double)] = [:] // the JS that ran meanwhile, by function (and event)
        NNJSEngine.callTimer = { name, ms in calls[name, default: (0, 0)].n += 1; calls[name, default: (0, 0)].ms += ms }
        let before = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, Int.min) { [self] observer, _ in
            values["commitStart"] = NNBenchMarker.msSinceProcessStart()
            CFRunLoopRemoveObserver(main, observer, .commonModes)
            NNJSEngine.callTimer = nil
            values["jsAfterMountMs"] = calls.values.reduce(0) { $0 + $1.ms }
            notes["jsAfterMount"] = calls.sorted { $0.value.ms > $1.value.ms }.map { "\($0.key) ×\($0.value.n) \(($0.value.ms * 10).rounded() / 10)" }.joined(separator: ", ")
            if frameAfterWait { watchFrame() } // without the flush: the mount's content is committed by now
        }
        let after = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, Int.max) { [self] observer, _ in
            values["commitEnd"] = NNBenchMarker.msSinceProcessStart()
            CFRunLoopRemoveObserver(main, observer, .commonModes)
            if values["islandsReady"] != nil { write() } // after islands-ready: the file again, with it
        }
        CFRunLoopAddObserver(main, before, .commonModes)
        CFRunLoopAddObserver(main, after, .commonModes)
    }
    func set(_ name: String, _ ms: Double) { values[name] = ms }

    /// Bench launches: the first display refresh after the mount's content was committed (`contentFrame`), from a
    /// display link on a thread of its own. islands-ready's display link runs on the main thread, after whatever follows
    /// the mount there (Halo's persistent sheet presenting), so it can be late by that much; or early, when its tick was
    /// already signalled before the commit. The file's `processStartToContentMs` takes `contentFrame` when it came.
    func watchFrame() {
        guard NNLaunch.bench else { return }
        let thread = Thread {
            let tick = NNBenchTick { ms in
                DispatchQueue.main.async { [self] in
                    values["contentFrame"] = ms
                    if values["islandsReady"] != nil { write() }
                }
            }
            CADisplayLink(target: tick, selector: #selector(NNBenchTick.tick(_:))).add(to: .current, forMode: .default)
            CFRunLoopRunInMode(.defaultMode, 1, false)
        }
        thread.name = "next-native bench frame"
        thread.start()
    }

    func engineReady(_ engine: NNJSEngine) {
        mark("jsReady")
        set("contextMs", engine.contextMs)
        set("evalMs", engine.evalMs)
        set("preloadMs", engine.preloadMs)
    }

    func write() {
        guard NNLaunch.bench else { return } // bench launches only: a shipped app writes nothing into Documents
        var json: [String: Any] = values.mapValues { ($0 * 10).rounded() / 10 }
        json["processStartToContentMs"] = json["contentFrame"] ?? json["islandsReady"]
        for (k, v) in notes { json[k] = v }
        json["label"] = "islands"
        json["pid"] = Int(getpid()) // measure-launch-device.mjs tells runs apart by pid
        Self.writes.async { // (in order: watchCommit may write it again)
            guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
                  let data = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]) else { return }
            try? data.write(to: dir.appendingPathComponent("nn-islands.json"), options: .atomic)
        }
    }
}

/// The engine the JS launch thread makes (`engine`, written before `ready` is signalled) for the main thread to take.
private final class NNStartedEngine: @unchecked Sendable {
    var engine: NNJSEngine?
    let ready = DispatchSemaphore(value: 0)
}

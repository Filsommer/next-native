// Launch path: read + parse the bundle on a background thread while UIKit starts (main.swift), hand the first
// screen to the app shell when the scene connects, and mark content-ready on the first display-link tick after its
// tree is mounted and laid out (SPEC §4.11). No JavaScript and no network on this path.

import UIKit

enum NNLaunch {
    private struct Loaded {
        let bundle: NNBundle
        let route: String
        /// nil when the route has no payload on disk (dynamic route, first dev run): the page loads it.
        let initial: Initial?
    }

    private static var loading: DispatchWorkItem?
    private static var loaded: Result<Loaded?, Error>?
    /// Launch milestones in ms since process start (written to Documents/nn-launch.json with `-NNLaunchTimings`).
    private static var marks: [(String, Double)] = []
    #if NN_STRIP_DIAGNOSTICS
    private static var recordTimings: Bool { false } // plain release builds (build-direct.sh): no launch timings
    #else
    private static let recordTimings = ProcessInfo.processInfo.arguments.contains("-NNLaunchTimings")
    #endif
    /// Bench launches only (`-NNBench YES`, or `NNBench=1` in the launch environment: `SIMCTL_CHILD_NNBench=1` through
    /// `next-native run ios --release`; DEBUG and NN_TEST_HOOKS builds always; both
    /// reach a shipped app only from Xcode / simctl / devicectl): NNBenchMarker's nn-bench.json, its
    /// os_log line and 2 s memory sample, the per-screen marks (NNScreenMarks) and the islands' nn-islands.json
    /// (NNIslandsLaunch.write). A shipped app's launch writes none of these into the user's files (lean-audit #3);
    /// Android's twin: NNLaunch.bench (`--ez NNBench true`, debuggable).
    static let bench: Bool = {
        #if DEBUG || NN_TEST_HOOKS
        true
        #else
        UserDefaults.standard.bool(forKey: "NNBench") || ProcessInfo.processInfo.environment["NNBench"] == "1"
        #endif
    }()

    static func preload() {
        let work = DispatchWorkItem(qos: .userInteractive) { loaded = Result { try load() } }
        loading = work
        DispatchQueue.global(qos: .userInteractive).async(execute: work)
    }

    /// The first screen: the initial route, or the route a deep link of this launch opens (`links`).
    @MainActor
    static func rootController(opening links: [URL]) -> UIViewController {
        if loading == nil { preload() }
        loading?.wait()
        // SPEC §15: the crash guard, armed before the first render (a full disk: the embedded deployment, unguarded)
        if !NNDeployments.sceneConnected(), let embedded = NNDeployments.runEmbedded() { loaded = Result { try load(embedded) } }
        mark("bundleReady")
        let link = NNAppLinks.takePending() ?? NNAppShell.launchRoute(opening: links) // a module's NNAppLinks.open first
        let linked = link.map(NNRouter.withoutHash), fragment = link.flatMap(NNRouter.hash) // (`#a`: opened scrolled to it)
        switch loaded {
        case .success(let l?):
            var route = linked ?? l.route
            // a deep link to a route presented `overInitial` (SPEC §10.6a): the initial route, the link presented over it
            var presentAfter: String?
            if let linked, linked != l.route,
               NNRoutePresentation.configured(linked, rules: l.bundle.manifest.routePresentations)?.overInitial == true {
                presentAfter = link
                route = l.route
            }
            let initial = route == l.route ? l.initial : NNAppShell.instantPayload(route: route, bundle: l.bundle).flatMap { i in
                (try? Flight.parse(i.bytes, moduleMap: i.map)).map { (payload: $0, bytes: i.bytes, source: i.source) }
            }
            let root = NNAppShell.rootController(route: route, bundle: l.bundle, initial: initial, fragment: presentAfter == nil ? fragment : nil)
            mark("rendered")
            NNAppShell.afterFirstContentLayout {
                mark("laidOut")
                if let presentAfter { NNAppShell.router?.navigate(presentAfter) }
                if recordTimings { markAfterCommit() }
                NNFirstFrame.after {
                    let contentMs = bench ? NNBenchMarker.markContentReady(label: contentLabel()) : NNBenchMarker.msSinceProcessStart()
                    NNScreenMarks.launched(route, contentMs: contentMs)
                    mark("contentReady")
                    NNSplash.contentShown(NNAppShell.router?.top)
                    writeTimings()
                    NNAppShell.didShowFirstFrame()
                    NNGridEngine.afterLaunch()
                    NNLayoutBench.afterLaunch()
                    NNTreeDump.scheduleIfRequested()
                }
            }
            return root
        case .failure(let error):
            return NNAppShell.rootControllerWithoutBundle(route: linked) // dev: a broken cache is replaced on connect
                ?? NNMessageController(message: "Could not load the app bundle:\n\(error)")
        case .success(nil), nil:
            return NNAppShell.rootControllerWithoutBundle(route: linked) ?? NNMessageController(message: noBundleMessage)
        }
    }

    // Embedded pages need no patch, so they may have no "render" log. Only attest to the
    // expected smoke path when it is on screen. Never log an unexpected destination or query.
    @MainActor
    private static func contentLabel() -> String {
        guard UserDefaults.standard.bool(forKey: "NNRouteSmoke"),
              let request = UserDefaults.standard.string(forKey: "NNInitialRoute"),
              let path = NNAppShell.router?.top?.route,
              path == (UserDefaults.standard.string(forKey: "NNExpectedRoute") ?? request),
              !path.contains(where: { $0 == "?" || $0 == "#" || $0.isWhitespace }) else { return "home" }
        return "route:" + path
    }

    /// A dev shell `next-native dev` never launched (it remembers the servers of one that did: NNDevConfig), or a
    /// release build without a bundle.
    #if DEBUG
    static let noBundleMessage = "This dev shell is not connected to a dev server yet.\n\nRun `npx next-native dev ios`: it opens this app connected, and later launches reconnect to it."
    #else
    static let noBundleMessage = "This shell has no embedded bundle."
    #endif

    private static func load(_ given: NNBundle? = nil) throws -> Loaded? {
        mark("loadStart")
        guard let root = NNAppShell.launchBundleRoot else { return nil }
        let bundle = try given ?? NNDeployments.launchBundle(root: root) // the embedded deployment, or the one adopted over the air
        let route = NNAppShell.initialRoute(bundle)
        let initial: Initial?
        do {
            initial = try firstFrame(bundle, route: route, mark: mark)
        } catch where bundle.store != nil && route == bundle.manifest.initialRoute && NNDeployments.discardShell(of: bundle) {
            return try load() // a stored shell that does not parse never fails the launch: the deployment falls back
        }
        return Loaded(bundle: bundle, route: route, initial: initial)
    }

    typealias Initial = (payload: NNRoutePayload, bytes: FlightPayloadBytes, source: NNPage.Source)

    /// What a launch runs on its bundle before the crash guard is armed (the scene connects after the preload): the
    /// first frame's payload parsed (an adopted deployment's stored shell with its module map), the system tab bar's
    /// symbols and the fonts warmed. A deployment's prepare runs the same on its bundle before it can become pending
    /// (`NNDeployments.ready`, the dry run), so files of a deployment that make any of it throw or crash never reach an
    /// unguarded launch: that prepare fails (or dies) instead, and the deployment is never pending (SPEC §15.3).
    nonisolated static func firstFrame(_ bundle: NNBundle, route: String, mark: (String) -> Void = { _ in }) throws -> Initial? {
        let instant = NNAppShell.instantPayload(route: route, bundle: bundle)
        mark("bundleRead")
        let initial = try instant.map { (payload: try Flight.parse($0.bytes, moduleMap: $0.map), bytes: $0.bytes, source: $0.source) }
        if let initial, initial.source == .cache, NNDeploymentPolicy.blankShell(initial.payload) {
            throw NNOTAStore.Failure(message: "empty OTA initial shell")
        }
        mark("parsed")
        if let tree = initial?.payload.tree { NNSystemTabBar.prewarmSymbols(in: tree) } // the system tab bar's icons, off the main thread
        bundle.fonts.warmUp(preloaded: initial?.payload.resources.fonts ?? [])
        mark("fontsWarm")
        return initial
    }

    /// `-NNLaunchTimings`: the launch's main-thread work after the first content layout is marked too (the system tab
    /// bar's `tabBar*` marks, NNRouter), so the layout → commit → frame phases can be told apart.
    static var isRecording: Bool { recordTimings }

    /// `committed`: the end of the run loop turn that laid out the first content (the main queue runs again once Core
    /// Animation's commit, which ends the turn, is done).
    private static func markAfterCommit() {
        DispatchQueue.main.async { mark("committed") } // runs once this run loop turn's commit is done
    }

    static func mark(_ name: String) {
        guard recordTimings else { return }
        let ms = NNBenchMarker.msSinceProcessStart()
        DispatchQueue.main.async { marks.append((name, ms)) }
    }

    private static func writeTimings() {
        guard recordTimings else { return }
        DispatchQueue.main.async {
            let json = Dictionary(marks, uniquingKeysWith: { a, _ in a }).mapValues { ($0 * 10).rounded() / 10 }
            guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
                  let data = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]) else { return }
            try? data.write(to: dir.appendingPathComponent("nn-launch.json"), options: .atomic)
        }
    }
}

/// Runs a closure on the next display-link tick (the frame after the current CA commit).
@MainActor
final class NNFirstFrame: NSObject {
    private let action: () -> Void

    private init(_ action: @escaping () -> Void) { self.action = action }

    /// The display link retains its target until invalidated.
    static func after(_ action: @escaping () -> Void) {
        CADisplayLink(target: NNFirstFrame(action), selector: #selector(tick(_:))).add(to: .main, forMode: .common)
    }

    @objc private func tick(_ link: CADisplayLink) {
        link.invalidate()
        action()
    }
}

/// Plain full-screen message (no bundle, load errors).
final class NNMessageController: UIViewController {
    private let message: String
    init(message: String) { self.message = message; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let label = UILabel()
        label.text = message
        label.numberOfLines = 0
        label.textAlignment = .center
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true // follows Dynamic Type changed while it shows
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            label.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
        ])
    }
}

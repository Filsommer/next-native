// Programmatic UIApplication/UIScene entry: no storyboard, no launch storyboard (Info.plist `UILaunchScreen`).

import UIKit

// public: NNGenerated.swift extends it in the app's module when the runtime is a module of its own (ios/Link)
public final class NNAppDelegate: UIResponder, UIApplicationDelegate {
    public func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        #if !NN_STRIP_DIAGNOSTICS // bench / trace probes: not in plain release builds (build-direct.sh)
        NNBenchMarker.startSamplerIfRequested() // bench harness only (`-NNSampler YES`)
        NNFrameRateProbe.startIfRequested() // `-NNFrameRateProbe <seconds>`
        #endif
        NNRuntime.device = Self.deviceHints()
        NNScriptCookies.restore() // the cookies as the last change left them (a kill can beat the store's own write)
        NNLastLaunch.observeCookies()
        NNAppHookRegistry.each { $0.didFinishLaunching(options: launchOptions) } // modules' lifecycle hooks (Modules/NNAppHooks)
        return true
    }

    private static func deviceHints() -> [String: String] {
        let process = ProcessInfo.processInfo
        let idiom = UIDevice.current.userInterfaceIdiom
        if process.isMacCatalystApp || process.isiOSAppOnMac || idiom == .mac { return ["kind": "desktop"] }
        #if targetEnvironment(simulator)
        let model = process.environment["SIMULATOR_MODEL_IDENTIFIER"]
        #else
        var system = utsname()
        uname(&system)
        let model = withUnsafeBytes(of: system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        #endif
        if model == "iPhone19,4" { return ["kind": "foldable", "model": "iphone-duo"] }
        return ["kind": idiom == .pad ? "tablet" : idiom == .phone ? "phone" : "unknown"]
    }

    // the remote-notification registration callbacks: NNGenerated.swift's extension, only in apps whose modules have
    // app hooks (src/compiler/native.ts generateRegistration)

    /// The orientations the app allows now: the page shown's screen.orientation lock, else Info.plist's (App/NNOrientation).
    public func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        NNOrientation.supported
    }

    public func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: session.role)
        config.delegateClass = NNSceneDelegate.self
        return config
    }
}

final class NNSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        #if compiler(>=6.4) && !targetEnvironment(macCatalyst)
        if #available(iOS 27.1, *), NNRuntime.device["kind"] != "desktop" {
            window.addInteraction(UIHingeInteraction { _, update in
                guard let hinge = update.hinge else { return } // detached window
                var next = NNRuntime.device
                next["kind"] = "foldable"
                switch hinge.status {
                case .closed: next["posture"] = "closed"
                case .partiallyOpen: next["posture"] = "partially-open"
                case .fullyOpen: next["posture"] = "open"
                default: next["posture"] = nil
                }
                guard next != NNRuntime.device else { return }
                NNRuntime.device = next
                NotificationCenter.default.post(name: NNRuntime.deviceChanged, object: nil)
            })
        }
        #endif
        // a cold launch through a deep link, or a universal link (an https link of the app's domains: NNUniversalLinks)
        var links = NNAppHookRegistry.unhandled(options.urlContexts.map(\.url) + NNUniversalLinks.webpages(options.userActivities))
        #if DEBUG
        NNTestScript.prepareLaunch()
        links += NNTestScript.launchURLs
        links.removeAll { NNGo.link($0) } // Next Native Go: launched by a session's QR code (its home opens it)
        #endif
        window.rootViewController = NNLaunch.rootController(opening: links)
        window.makeKeyAndVisible()
        // the splash overlay of an app that has one (App/NNSplash), in the first frame; and any app's while the launch
        // screen's client components load (NNIslandsRuntime.coverLaunchFrame)
        NNSplash.install(in: window)
        self.window = window
        // a link of the app's domains it does not open (`links.exclude`, not in `links.paths`): Safari, over the first screen
        for url in links where NNUniversalLinks.match(url) == .outside { UIApplication.shared.open(url) }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        NNAppHookRegistry.unhandled(contexts.map(\.url)).forEach { NNAppShell.open($0) }
    }

    /// A universal link while the app runs (or was in the background): its route, else Safari (NNUniversalLinks).
    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        NNAppHookRegistry.unhandled(NNUniversalLinks.webpages([userActivity])).forEach { NNUniversalLinks.open($0) }
    }

    // a turn of the interface, a half turn too (no size changes then): screen.orientation's angle (App/NNOrientation)
    func windowScene(_ windowScene: UIWindowScene, didUpdate previousCoordinateSpace: any UICoordinateSpace,
                     interfaceOrientation previousInterfaceOrientation: UIInterfaceOrientation, traitCollection previousTraitCollection: UITraitCollection) {
        NotificationCenter.default.post(name: NNOrientation.didTurn, object: nil)
    }

    func sceneWillEnterForeground(_ scene: UIScene) { NNAppHookRegistry.each { $0.willEnterForeground() } }
    func sceneDidEnterBackground(_ scene: UIScene) { NNAppHookRegistry.each { $0.didEnterBackground() } }
}

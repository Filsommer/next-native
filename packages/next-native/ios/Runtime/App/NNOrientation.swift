// Per-page screen orientation (SPEC §4.12 "Orientation", web/window.js screen.orientation): the orientations the app
// allows right now, which the app delegate answers (application(_:supportedInterfaceOrientationsFor:), which replaces
// Info.plist's list once implemented: Info.plist keeps the Web App Manifest's for the launch, so a phone held on its side
// still launches portrait). Default: Info.plist's (the manifest's, portrait without one). A page's lock
// (screen.orientation.lock: NNPage.orientationLock) applies while that page is the one shown: NNRouter.didShow calls
// update() for every page shown (a push, back, a tab), so leaving it gives the next page's lock or the default and coming
// back applies it again. A fullscreen video (NNMedia: AVPlayerViewController) turns freely, as in Safari, until it ends.
// iPads turn freely: a lock is "ignored" (iPadOS 26 ignores an app's orientations in resizable windows, and Safari on an
// iPad has no lock). An app that never locks and plays no fullscreen video changes nothing (`touched`).
import UIKit

@MainActor enum NNOrientation {
    /// Info.plist's UISupportedInterfaceOrientations (the iPhone's: the manifest's orientations).
    static let manifest: UIInterfaceOrientationMask = {
        var m: UIInterfaceOrientationMask = []
        for name in Bundle.main.object(forInfoDictionaryKey: "UISupportedInterfaceOrientations") as? [String] ?? [] {
            switch name {
            case "UIInterfaceOrientationPortrait": m.insert(.portrait)
            case "UIInterfaceOrientationPortraitUpsideDown": m.insert(.portraitUpsideDown)
            case "UIInterfaceOrientationLandscapeLeft": m.insert(.landscapeLeft)
            case "UIInterfaceOrientationLandscapeRight": m.insert(.landscapeRight)
            default: break
            }
        }
        return m.isEmpty ? .portrait : m
    }()

    static let isPad = UIDevice.current.userInterfaceIdiom == .pad

    /// What the app allows now (the app delegate's answer).
    private(set) static var supported: UIInterfaceOrientationMask = isPad ? .all : manifest

    /// A fullscreen video is shown (NNMedia): it turns freely.
    static var videoFullscreen = false { didSet { if videoFullscreen != oldValue { touched = true; update() } } }
    private static var touched = false

    /// A web orientation lock type as the iPhone's orientations (nil: none the iPhone can take: portrait-secondary,
    /// which iPhones without a home button do not have). "portrait-primary" is UIKit's portrait; "landscape-primary"
    /// is the device turned counter-clockwise (landscapeRight, angle 90), as Safari's screen.orientation reports it.
    static func mask(_ type: String) -> UIInterfaceOrientationMask? {
        switch type {
        case "portrait", "portrait-primary", "natural": return .portrait
        case "landscape": return .landscape
        case "landscape-primary": return .landscapeRight
        case "landscape-secondary": return .landscapeLeft
        case "any": return .allButUpsideDown
        default: return nil
        }
    }

    /// screen.orientation.lock(type) / unlock() ("") for the page shown: nil when done ("ignored" on an iPad), else the
    /// DOMException name.
    static func lock(_ type: String) -> (error: String?, value: String) {
        if !type.isEmpty, mask(type) == nil { return ("NotSupportedError", "screen.orientation.lock('\(type)') is not available on this device.") }
        guard let page = NNAppShell.router?.pages.last else { return (nil, "ignored") }
        page.orientationLock = type.isEmpty ? nil : type
        touched = true
        update()
        return (nil, isPad ? "ignored" : "ok")
    }

    /// The page shown changed, or its lock, or a fullscreen video came or went: the orientations follow.
    static func update() {
        guard touched, !isPad else { return }
        let next = videoFullscreen ? .allButUpsideDown : NNAppShell.router?.pages.last?.orientationLock.flatMap(mask) ?? manifest
        guard next != supported else { return }
        supported = next
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        for window in scene.windows {
            var vc = window.rootViewController
            while let c = vc { c.setNeedsUpdateOfSupportedInterfaceOrientations(); vc = c.presentedViewController }
        }
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: next)) { error in NSLog("[next-native] orientation: %@", error.localizedDescription) }
    }

    /// The interface's rotation from portrait (screen.orientation.angle): 90 turned counter-clockwise (landscapeRight).
    static func angle(_ scene: UIWindowScene?) -> Double {
        guard let scene else { return 0 }
        let o: UIInterfaceOrientation
        if #available(iOS 26, *) { o = scene.effectiveGeometry.interfaceOrientation } else { o = scene.interfaceOrientation }
        switch o {
        case .landscapeRight: return 90
        case .portraitUpsideDown: return 180
        case .landscapeLeft: return 270
        default: return 0
        }
    }

    /// The scene's interface orientation changed (NNSceneDelegate): also a half turn, which changes no size (env).
    nonisolated static let didTurn = Notification.Name("NNOrientationDidTurn")
}

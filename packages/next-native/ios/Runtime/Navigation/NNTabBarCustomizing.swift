// The app's own code on the system tab bar (SPEC §4.9.4, README "The tab bar from native code"; the Android twin is
// modules/NNTabBarCustomizing.kt): a class in the app's native/ios conforming to NNTabBarCustomizing gets the
// UITabBarController next-native shows the bar with (NNTabBarHost) after next-native applied the app's markup and CSS
// (items, badges, tint, `--native-tabbar-minimize`, `--native-tabbar: sidebar`), and again after next-native wrote to the
// bar again or the traits changed, so what it sets wins. The selection, the tabs and the stacks stay the router's
// (NNTabBarHost.guardOwnership puts them back). The build registers the class (src/compiler/native.ts): one per app.

import UIKit

@MainActor
public protocol NNTabBarCustomizing: AnyObject {
    init()
    /// Main thread, right after next-native's own writes (`context.reason`): appearance, Liquid Glass options, fonts, badges,
    /// item images, `tabBarMinimizeBehavior`, `bottomAccessory`, gestures. Idempotent: it runs again on every reason.
    func configure(_ controller: UITabBarController, context: NNTabBarContext)
    /// The selected tab changed (a touch, a link, back, a deep link), and once after the first configure.
    func didSelect(_ tab: NNTabBarContext.Tab, in controller: UITabBarController)
}

public extension NNTabBarCustomizing {
    func didSelect(_ tab: NNTabBarContext.Tab, in controller: UITabBarController) {}
}

/// What next-native set on the bar, as the app's markup and CSS have it.
public struct NNTabBarContext {
    public enum Reason: String {
        /// the bar was just made
        case setup
        /// an item's label, icon or badge changed, or the list of tabs
        case tabs
        /// the CSS behind the bar changed (the current tab's color, the minimize or sidebar property)
        case style
        /// dark mode, the size classes, Dynamic Type or increased contrast changed
        case traits
        /// the system put the bar elsewhere (`placement`)
        case placement
    }

    public struct Tab: Equatable {
        /// The tab's first page (`/search`), nil for a TabBar.Action.
        public let href: String?
        public let label: String
        public let badge: String?
        /// Its place among the items, the controller's `tabs` in order.
        public let index: Int
        public var isAction: Bool { href == nil }
    }

    public let reason: Reason
    public let tabs: [Tab]
    /// The selected tab (the router's current one).
    public let selected: Tab?
    /// The tint next-native set: the current tab's CSS color.
    public let tint: UIColor?
    /// `bottom`, `top` (the iPad's floating bar), `side` (the iPhone Duo's vertical bar), `sidebar` or `hidden`.
    public let placement: String
}

/// The app's hook class. The default is none; NNGenerated.swift's extension of NNTabBarHook replaces it at compile time in
/// an app that has one, so other apps run no hook code.
protocol NNTabBarHookDefault {}
extension NNTabBarHookDefault {
    static var type: NNTabBarCustomizing.Type? { nil }
}
enum NNTabBarHook: NNTabBarHookDefault {
    #if DEBUG
    /// ios/Tests/DOM: a hook without a generated registration.
    @MainActor static var testType: NNTabBarCustomizing.Type?
    #endif

    @MainActor static var current: NNTabBarCustomizing.Type? {
        #if DEBUG
        if let testType { return testType }
        #endif
        return type
    }
}

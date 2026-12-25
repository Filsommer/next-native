// The app's lifecycle for native modules (SPEC §4.9.1), the twin of android/…/modules/NNAppHooks.kt: a module type that
// also conforms to NNAppHooks gets these callbacks as static methods (its instances are made on first use from JS, too
// late for launch). Found among nnGeneratedModules through NNModule.nnAppHooks (a default the compiler picks for such
// types: no dynamic cast at launch), so an app without them runs no hook code beyond an empty loop per callback. Main thread. NNModuleEvents.emit fires a DOM event on the page's `window` (JS: a
// CustomEvent, `detail` the JSON value) through the web runtime's __nnWebEvent channel.

import UIKit

public protocol NNAppHooks {
    /// application(_:didFinishLaunchingWithOptions:), before the first screen (set a UNUserNotificationCenter
    /// delegate here, for instance).
    static func didFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?)
    /// A URL opened into the app (a cold launch's too); true when the module handled it (the router then ignores it).
    static func open(_ url: URL) -> Bool
    /// application(_:didRegisterForRemoteNotificationsWithDeviceToken:), forwarded as is.
    static func didRegisterForRemoteNotifications(deviceToken: Data)
    /// application(_:didFailToRegisterForRemoteNotificationsWithError:), forwarded as is.
    static func didFailToRegisterForRemoteNotifications(error: Error)
    /// The app's scene enters the foreground (also at launch).
    static func willEnterForeground()
    /// The app's scene entered the background.
    static func didEnterBackground()
}

public extension NNModule where Self: NNAppHooks {
    static var nnAppHooks: NNAppHooks.Type? { self }
}

public extension NNAppHooks {
    static func didFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) {}
    static func open(_ url: URL) -> Bool { false }
    static func didRegisterForRemoteNotifications(deviceToken: Data) {}
    static func didFailToRegisterForRemoteNotifications(error: Error) {}
    static func willEnterForeground() {}
    static func didEnterBackground() {}
}

enum NNAppHookRegistry {
    static let types: [NNAppHooks.Type] = nnGeneratedModules.compactMap { $0.nnAppHooks }
    static func each(_ body: (NNAppHooks.Type) -> Void) { types.forEach(body) }
    /// The URLs no module handled.
    static func unhandled(_ urls: [URL]) -> [URL] { types.isEmpty ? urls : urls.filter { url in !types.contains { $0.open(url) } } }
}

/// Native → page JS for modules.
public enum NNModuleEvents {
    /// Fires `type` as a CustomEvent on the page's `window` with `detail` (a JSON value: nil, strings, numbers, booleans,
    /// arrays, dictionaries). Any thread. Dropped when no page JS runs yet (keep state in the module for JS to read); a
    /// detail that is not JSON is dropped with a log line, as on Android (a module result's rule: E_RESULT).
    public static func emit(_ type: String, detail: Any? = nil) {
        guard let detailJSON = NNModuleRegistry.json(detail), let typeJSON = NNModuleRegistry.json(type) else {
            return NSLog("next-native: NNModuleEvents.emit(%@): its detail is not a JSON value; not sent", type)
        }
        let json = "{\"detail\":\(detailJSON),\"type\":\(typeJSON)}"
        let send: () -> Void = { NNWebHost.current?.call("__nnWebEvent", ["module", json]) }
        if Thread.isMainThread { send() } else { DispatchQueue.main.async(execute: send) }
    }
}

/// Module → app navigation: the route a notification's tap opens, for instance (Android NNAppLinks).
public enum NNAppLinks {
    /// A route opened before the first screen existed: NNLaunch shows it first (or NNAppShell opens it once its router
    /// is in place).
    @MainActor private static var pending: String?

    /// Opens `href` in the app: a route path (`/orders/42?x`) or a URL of the app's scheme (`nn-<bundle id>://orders/42`).
    /// Before the first screen (a hook's didFinishLaunching, a cold launch's notification response) it becomes the first
    /// screen's route, as a cold launch's deep link; later it opens as a deep link does (in the tab it belongs to).
    /// False for any other URL (a module opens those itself). Main thread (checked).
    @discardableResult public static func open(_ href: String) -> Bool {
        MainActor.assumeIsolated {
            // a route path as a link's (not through `nn-<id>://`: its first segment would be the URL's authority, `/@a/b` → /a/b)
            let path = href.hasPrefix("/") && !href.hasPrefix("//") && !href.hasPrefix("/\\")
            guard let route = path ? NNRouter.route(NNBasePath.routeIfBelow(href, base: NNBasePath.app.path), from: "/")
                    : URL(string: href).flatMap(NNDeepLink.route) else { return false }
            if let router = NNAppShell.router { router.openDeepLink(route) } else { pending = route }
            return true
        }
    }

    /// The pending route, once.
    @MainActor static func takePending() -> String? { defer { pending = nil }; return pending }
}

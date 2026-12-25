// @next-native/push on iOS: permission, the APNs token, foreground presentation, a tap → the payload's `navigate`
// route, the app badge. Built only on the framework's public package mechanism (SPEC §4.9.1): an NNModule that is also
// NNAppHooks (launch, the remote-notification callbacks), NNModuleEvents (→ CustomEvents on `window`) and
// NNAppLinks.open (a route, the first screen's at a cold launch). The JS contract is src/client.native.js.
//
// Payload (the sender's src/server/payload.js): `aps.alert` {title, subtitle, body}, `aps.badge`, `aps.sound`, and at the
// top level `navigate` (the URL a tap opens: a path, a URL of the app's server or of its scheme) and `data` (any JSON).

import UIKit
import UserNotifications

final class PushModule: NSObject, NNModule, NNAppHooks {
    static let moduleName = "Push"

    init(context: NNModuleContext) {}

    // MARK: - Hooks

    static func didFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) {
        // Apple: assign the delegate before launch ends, or a cold launch's tap is missed
        UNUserNotificationCenter.current().delegate = PushCenter.shared
        PushCenter.shared.refreshPermission()
        // Apple: register "each time your app launches" (an app that subscribed before; the token is not cached on disk)
        if PushCenter.subscribed { UIApplication.shared.registerForRemoteNotifications() }
    }

    static func willEnterForeground() { PushCenter.shared.refreshPermission() } // a change in Settings

    static func didRegisterForRemoteNotifications(deviceToken: Data) { PushCenter.shared.registered(deviceToken) }

    static func didFailToRegisterForRemoteNotifications(error: Error) { PushCenter.shared.failed(error) }

    // MARK: - JS calls

    func callSync(_ method: String, args: [Any]) throws -> Any? {
        switch method {
        case "permission": return PushCenter.shared.permission // Notification.permission is synchronous on the web
        default: throw NNModuleError(code: "E_NO_SYNC", message: "Push.\(method) has no synchronous variant")
        }
    }

    func call(_ method: String, args: [Any], promise: NNPromise) {
        let center = PushCenter.shared
        let options = args.first as? [String: Any] ?? [:]
        switch method {
        case "requestPermission": center.requestPermission(provisional: options["provisional"] as? Bool ?? false) { promise.resolve($0) }
        case "queryPermission": center.refreshPermission { promise.resolve($0) } // no prompt
        case "subscribe": center.subscribe(origin: options["origin"] as? String, promise: promise)
        case "getSubscription": center.subscription(promise: promise)
        case "unsubscribe":
            UIApplication.shared.unregisterForRemoteNotifications()
            PushCenter.subscribed = false
            center.token = nil
            promise.resolve(true)
        case "setForeground": // "show" (default: banner, list, sound, badge) or "hide"
            center.showInForeground = (args.first as? String) != "hide"
            promise.resolve(true)
        case "setBadge":
            let count = (args.first as? NSNumber)?.intValue ?? 0
            UNUserNotificationCenter.current().setBadgeCount(max(0, count)) { error in
                if let error { promise.reject("E_BADGE", error.localizedDescription) } else { promise.resolve(true) }
            }
        case "last": promise.resolve(["received": center.lastReceived as Any, "clicked": center.lastClicked as Any])
        case "takeClick": promise.resolve(center.takeUnseenClick() as Any) // a click no listener saw (a cold launch's)
        default: promise.reject("E_NO_METHOD", "Push.\(method) does not exist")
        }
    }
}

/// The notification center's delegate and the module's state (main thread).
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushCenter()

    /// The app asked for a subscription (kept across launches so the token is fetched again at each launch).
    static var subscribed: Bool {
        get { UserDefaults.standard.bool(forKey: "NNPushSubscribed") }
        set { UserDefaults.standard.set(newValue, forKey: "NNPushSubscribed") }
    }

    /// The page's origin (location.origin at subscribe): a tap's absolute `navigate` URL of this origin opens as a route.
    private static var origin: String? {
        get { UserDefaults.standard.string(forKey: "NNPushOrigin") }
        set { UserDefaults.standard.set(newValue, forKey: "NNPushOrigin") }
    }

    var token: Data?
    var permission = "default"
    var showInForeground = true
    var lastReceived: [String: Any]?
    var lastClicked: [String: Any]?
    private var clickSeen = true
    private var waiting: [NNPromise] = []

    // MARK: Permission

    func refreshPermission(_ done: ((String) -> Void)? = nil) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let state: String
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: state = "granted"
            case .denied: state = "denied"
            default: state = "default"
            }
            DispatchQueue.main.async {
                if self.permission != state {
                    self.permission = state
                    NNModuleEvents.emit("nn-push:permissionchange", detail: state)
                }
                done?(state)
            }
        }
    }

    func requestPermission(provisional: Bool, done: @escaping (String) -> Void) {
        var options: UNAuthorizationOptions = [.alert, .sound, .badge]
        if provisional { options.insert(.provisional) }
        // "Subsequent authorization requests don't prompt": the answer is the current state then
        UNUserNotificationCenter.current().requestAuthorization(options: options) { _, _ in self.refreshPermission(done) }
    }

    // MARK: Subscription

    func subscribe(origin: String?, promise: NNPromise) {
        if let origin { Self.origin = origin }
        requestPermission(provisional: false) { state in
            // the web's rule: a push subscription needs the notification permission (userVisibleOnly)
            guard state == "granted" else {
                return promise.reject("NotAllowedError", "push: notifications are \(state == "denied" ? "denied (Settings > Notifications)" : "not allowed")")
            }
            Self.subscribed = true
            if self.token != nil { return promise.resolve(self.json()) }
            self.waiting.append(promise)
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    func subscription(promise: NNPromise) {
        guard Self.subscribed else { return promise.resolve(nil) }
        if token != nil { return promise.resolve(json()) }
        waiting.append(promise)
        UIApplication.shared.registerForRemoteNotifications()
    }

    func registered(_ data: Data) {
        let changed = token != nil && token != data
        token = data
        let value = json()
        waiting.forEach { $0.resolve(value) }
        waiting = []
        if changed { NNModuleEvents.emit("nn-push:subscriptionchange", detail: value) }
    }

    func failed(_ error: Error) {
        let message = "push: no APNs token: \(error.localizedDescription)"
        waiting.forEach { $0.reject("E_REGISTER", message) }
        waiting = []
    }

    private func json() -> [String: Any] {
        let hex = (token ?? Data()).map { String(format: "%02x", $0) }.joined()
        let topic = Bundle.main.bundleIdentifier ?? ""
        let env = Self.environment
        return ["platform": "ios", "token": hex, "topic": topic, "environment": env,
                "endpoint": "apns://\(hex)?topic=\(topic)&env=\(env)"]
    }

    /// The APNs environment this build's tokens belong to: sandbox on a simulator and for a development-signed app
    /// (its embedded profile's aps-environment), production for App Store / TestFlight builds (no embedded profile).
    static let environment: String = {
        #if targetEnvironment(simulator)
        return "sandbox"
        #else
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let raw = try? Data(contentsOf: url), let text = String(data: raw, encoding: .isoLatin1),
              let start = text.range(of: "<?xml"), let end = text.range(of: "</plist>"),
              let plist = try? PropertyListSerialization.propertyList(from: Data(text[start.lowerBound..<end.upperBound].utf8), format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any] else { return "production" }
        return entitlements["aps-environment"] as? String == "development" ? "sandbox" : "production"
        #endif
    }()

    // MARK: Delivery

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        guard Thread.isMainThread else { return DispatchQueue.main.async { self.userNotificationCenter(center, willPresent: notification, withCompletionHandler: completionHandler) } }
        let info = describe(notification)
        lastReceived = info
        NNModuleEvents.emit("nn-push:notification", detail: info)
        // without this delegate method iOS shows nothing while the app is open
        completionHandler(showInForeground ? [.banner, .list, .sound, .badge] : [])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        guard Thread.isMainThread else { return DispatchQueue.main.async { self.userNotificationCenter(center, didReceive: response, withCompletionHandler: completionHandler) } }
        var info = describe(response.notification)
        info["action"] = response.actionIdentifier == UNNotificationDefaultActionIdentifier ? "default" : response.actionIdentifier
        var opened = false
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier, let navigate = info["navigate"] as? String {
            opened = open(navigate)
        }
        info["opened"] = opened
        lastClicked = info
        clickSeen = false
        // (the path only: a query or fragment may carry a token, an invite code; the system log keeps it)
        NSLog("next-native push: click %@ opened=%@", (info["navigate"] as? String).map { String($0.prefix { $0 != "?" && $0 != "#" }) } ?? "-", opened ? "true" : "false")
        // a running page's listeners get it now; a cold launch's page asks for it (takeClick) when it adds one
        NNModuleEvents.emit("nn-push:click", detail: info)
        completionHandler()
    }

    func takeUnseenClick() -> [String: Any]? {
        guard !clickSeen else { return nil }
        clickSeen = true
        return lastClicked
    }

    /// A route path, a URL of the page's origin or of the app's scheme → the app (NNAppLinks). Another site's URL opens
    /// nothing by itself (it opened in Safari: whoever sends the app a push chose any page; review-2 #6): the click event
    /// carries it with `opened: false`, for the app to open if it wants. Android: the same.
    private func open(_ navigate: String) -> Bool {
        var href = navigate
        if let url = URL(string: navigate), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
            guard let origin = Self.origin.flatMap(URL.init(string:)), Self.sameOrigin(url, origin) else { return false }
            href = url.path(percentEncoded: true).isEmpty ? "/" : url.path(percentEncoded: true)
            if let query = url.query(percentEncoded: true) { href += "?" + query }
        }
        return NNAppLinks.open(href)
    }

    private static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        let port = { (u: URL) in u.port ?? (u.scheme?.lowercased() == "https" ? 443 : 80) }
        return a.scheme?.lowercased() == b.scheme?.lowercased() && a.host?.lowercased() == b.host?.lowercased() && port(a) == port(b)
    }

    private func describe(_ notification: UNNotification) -> [String: Any] {
        let content = notification.request.content
        let user = content.userInfo
        var info: [String: Any] = ["id": notification.request.identifier, "title": content.title, "body": content.body,
                                   "timestamp": Int(notification.date.timeIntervalSince1970 * 1000)]
        if !content.subtitle.isEmpty { info["subtitle"] = content.subtitle }
        if let badge = content.badge { info["badge"] = badge.intValue }
        if let navigate = user["navigate"] as? String { info["navigate"] = navigate }
        // only JSON values reach JS (userInfo comes from the payload's JSON, so `data` is one)
        if let data = user["data"], JSONSerialization.isValidJSONObject(["d": data]) { info["data"] = data }
        return info
    }
}

// The test package's module (Swift twin of native/android/TestPkgModule.kt): the same JS calls and results, the app
// hooks recorded and sent to the page as DOM events.

import MachO
import UIKit
import UserNotifications

final class TestPkgModule: NSObject, NNModule, NNAppHooks {
    static let moduleName = "TestPkg"
    /// what the hooks saw, in order (main thread)
    private static var log: [String] = []

    init(context: NNModuleContext) {}

    static func didFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) {
        log.append("launch")
        // as a notification's tap at a cold launch would: the route the first screen shows (launch argument -NNTestPkgOpen)
        if let href = UserDefaults.standard.string(forKey: "NNTestPkgOpen") { log.append("open \(href) \(NNAppLinks.open(href))") }
    }
    static func willEnterForeground() { record("foreground") }
    static func didEnterBackground() { record("background") }
    static func open(_ url: URL) -> Bool {
        guard url.host == "nn-test-pkg" else { return false }
        record("url \(url.path)")
        return true
    }
    static func didRegisterForRemoteNotifications(deviceToken: Data) { record("token \(deviceToken.count) bytes") }
    static func didFailToRegisterForRemoteNotifications(error: Error) { record("token error \((error as NSError).code)") }

    private static func record(_ event: String) {
        log.append(event)
        NNModuleEvents.emit("nn-test-pkg:lifecycle", detail: ["event": event, "count": log.count])
    }

    private var greeting: String? { Bundle.main.object(forInfoDictionaryKey: "NNTestPkgGreeting") as? String }

    func callSync(_ method: String, args: [Any]) throws -> Any? {
        guard method == "greeting" else { throw NNModuleError(code: "E_NO_SYNC", message: "TestPkg.\(method) has no synchronous variant") }
        return greeting
    }

    func call(_ method: String, args: [Any], promise: NNPromise) {
        switch method {
        // the same on both platforms
        case "info":
            promise.resolve(["greeting": greeting as Any, "sum": args.compactMap { ($0 as? NSNumber)?.doubleValue }.reduce(0, +), "echo": args])
        case "hooks": promise.resolve(["log": Self.log])
        case "log": // a page row for scripts (os_log)
            NSLog("nph %@", String(describing: args.first ?? ""))
            promise.resolve(true)
        case "ping":
            NNModuleEvents.emit("nn-test-pkg:ping", detail: args.first)
            promise.resolve(true)
        case "open": // NNAppLinks.open while running: a route path or a URL of the app's scheme (else false)
            DispatchQueue.main.async { promise.resolve(NNAppLinks.open(args.first as? String ?? "")) }
        case "permission":
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { granted, _ in promise.resolve(["granted": granted]) }
        // per platform: what proves each part of the field reached the app
        case "parts":
            promise.resolve(["platform": "ios", "infoPlist": greeting ?? "missing", "entitlement": Self.entitlement("aps-environment") ?? "missing"])
        case "openSelf": // a URL of the app's own scheme: through the scene's openURLContexts to open(_:)
            let url = URL(string: "nn-\(Bundle.main.bundleIdentifier ?? "")://nn-test-pkg\(args.first as? String ?? "/")")!
            UIApplication.shared.open(url) { ok in promise.resolve(ok) }
        case "register": // the remote-notification callbacks (iOS 16+ simulators on Apple silicon get a token)
            UIApplication.shared.registerForRemoteNotifications()
            promise.resolve(true)
        default: promise.reject("E_NO_METHOD", "TestPkg.\(method) does not exist")
        }
    }

    /// An entitlement as linked into the executable (__TEXT,__entitlements: simulator builds).
    private static func entitlement(_ key: String) -> String? {
        guard let header = _dyld_get_image_header(0) else { return nil }
        var size: UInt = 0
        let mh = UnsafeRawPointer(header).assumingMemoryBound(to: mach_header_64.self)
        guard let bytes = getsectiondata(mh, "__TEXT", "__entitlements", &size) else { return nil }
        let plist = try? PropertyListSerialization.propertyList(from: Data(bytes: bytes, count: Int(size)), format: nil)
        return (plist as? [String: Any])?[key] as? String
    }
}

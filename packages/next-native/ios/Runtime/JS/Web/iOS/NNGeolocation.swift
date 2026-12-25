// navigator.geolocation's native half on iOS (src/runtime/web/geolocation.js: the request logic lives there): CoreLocation
// when-in-use, as Safari's (WebKit's CoreLocation provider: kCLLocationAccuracyBest for enableHighAccuracy, else
// hundred metres). `__nnWeb.geo(op, highAccuracy)`: "state" → "granted" | "denied" | "prompt"; "start" asks for the
// permission when it was never asked, then reports positions; "stop". Reports `__nnWebEvent("geo", …)`: {permission},
// {position}, {error: 2}. No usage text in Info.plist (next-native.config.json `permissions.location`) = denied, with a
// log line, never the silent no-op CoreLocation makes of the request.
//
// CoreLocation is not linked (an app that never asks for a position does not load it, as NNWebKit does for WebKit): the
// first call dlopens it and talks to CLLocationManager by selector; this object is its delegate. Main thread; a call
// while the bundle evaluates off main answers the last known state and runs on main later.

import Foundation
import JavaScriptCore
import ObjectiveC

final class NNGeolocation: NSObject {
    private weak var host: NNWebHost?
    private var manager: NSObject?
    /// The state JS was last told: written on main, also read by a call from the launch thread (`stateLock`).
    private var lastState: String {
        get { stateLock.withLock { state } }
        set { stateLock.withLock { state = newValue } }
    }
    private var state = "prompt"
    private let stateLock = NSLock()
    private var starting: Bool? // a start waiting for the prompt's answer (its accuracy)
    private var running = false
    private static var key = 0
    private static let usageText = Bundle.main.object(forInfoDictionaryKey: "NSLocationWhenInUseUsageDescription") as? String
    private static let loaded: Bool = {
        let ok = dlopen("/System/Library/Frameworks/CoreLocation.framework/CoreLocation", RTLD_NOW) != nil
        if ok, let p = objc_getProtocol("CLLocationManagerDelegate") { class_addProtocol(NNGeolocation.self, p) }
        return ok
    }()

    /// Adds `geo` to the context's `__nnWeb` (NNWebPlatformIOS.install).
    static func install(host: NNWebHost, context: JSContext) {
        let geo = NNGeolocation()
        geo.host = host
        objc_setAssociatedObject(context, &key, geo, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ [weak geo] (op: String, high: Bool) -> String in
            guard let geo else { return "denied" }
            guard Thread.isMainThread else {
                // (the answer is the state JS was last told: a different one learned on main is sent as an event, or a
                // request waiting for the permission would wait forever: bridge-thread-audit)
                if op != "state" { NNBridgeThread.onMain { _ = geo.run(op, high, tell: true) } }
                return geo.lastState
            }
            return geo.run(op, high)
        } as @convention(block) (String, Bool) -> String, forKeyedSubscript: "geo" as NSString)
    }

    /// `tell`: the caller does not get the answer (a call from the launch thread, run later on main): a state that
    /// changed is sent as a permission event.
    private func run(_ op: String, _ high: Bool, tell: Bool = false) -> String {
        guard Self.usageText != nil, Self.loaded else {
            if op == "start" { NSLog("next-native: navigator.geolocation needs a location usage text: add \"permissions\": {\"location\": \"<why the app needs it>\"} to next-native.config.json and rebuild (no NSLocationWhenInUseUsageDescription: requests fail with PERMISSION_DENIED)") }
            return "denied"
        }
        let m = manager ?? {
            let m = (NSClassFromString("CLLocationManager") as! NSObject.Type).init()
            m.setValue(self, forKey: "delegate")
            manager = m
            return m
        }()
        let status = Self.status(m)
        if Self.state(status) != lastState {
            lastState = Self.state(status)
            if tell { emit(["permission": lastState]) }
        }
        switch op {
        case "start":
            m.setValue(high ? -1.0 : 100.0, forKey: "desiredAccuracy") // kCLLocationAccuracyBest, …HundredMeters
            if status == 0 { // notDetermined
                starting = high
                m.perform(NSSelectorFromString("requestWhenInUseAuthorization"))
            } else if lastState == "granted", !running {
                running = true
                m.perform(NSSelectorFromString("startUpdatingLocation"))
            }
        case "stop":
            starting = nil
            stop(m)
        default: break
        }
        return lastState
    }

    private func stop(_ m: NSObject) {
        guard running else { return }
        running = false
        m.perform(NSSelectorFromString("stopUpdatingLocation"))
    }

    /// CLAuthorizationStatus: 0 notDetermined, 1 restricted, 2 denied, 3 authorizedAlways, 4 authorizedWhenInUse.
    private static func status(_ m: NSObject) -> Int { (m.value(forKey: "authorizationStatus") as? NSNumber)?.intValue ?? 2 }
    private static func state(_ s: Int) -> String { s == 0 ? "prompt" : s >= 3 ? "granted" : "denied" }

    private func emit(_ value: [String: Any]) {
        host?.call("__nnWebEvent", ["geo", NNWebHost.json(value)])
    }

    // MARK: CLLocationManagerDelegate

    @objc func locationManagerDidChangeAuthorization(_ m: NSObject) {
        let s = Self.state(Self.status(m))
        // A foreground state read may beat this callback. It must not swallow a pending start or stop.
        if s != lastState {
            lastState = s
            emit(["permission": s])
        }
        if s == "granted", let high = starting { starting = nil; _ = run("start", high) }
        if s == "denied" { starting = nil; stop(m) }
    }

    @objc(locationManager:didUpdateLocations:) func locationManager(_ m: NSObject, didUpdateLocations locations: [NSObject]) {
        guard let l = locations.last else { return }
        func number(_ key: String) -> Double { (l.value(forKey: key) as? NSNumber)?.doubleValue ?? -1 }
        let accuracy = number("horizontalAccuracy"), vertical = number("verticalAccuracy")
        guard accuracy >= 0, let value = l.value(forKey: "coordinate") as? NSValue else { return }
        var coordinate = (0.0, 0.0) // CLLocationCoordinate2D: latitude, longitude
        value.getValue(&coordinate, size: MemoryLayout<(Double, Double)>.size)
        let date = l.value(forKey: "timestamp") as? Date ?? Date()
        let null = NSNull()
        // altitude above the WGS 84 ellipsoid, as the spec and Chrome have it (CLLocation.altitude is above sea level)
        emit(["position": [
            "latitude": coordinate.0, "longitude": coordinate.1, "accuracy": accuracy,
            "altitude": vertical > 0 ? number("ellipsoidalAltitude") as Any : null,
            "altitudeAccuracy": vertical > 0 ? vertical as Any : null,
            "heading": number("course") >= 0 && number("courseAccuracy") >= 0 ? number("course") as Any : null,
            "speed": number("speed") >= 0 && number("speedAccuracy") >= 0 ? number("speed") as Any : null,
            "timestamp": (date.timeIntervalSince1970 * 1000).rounded(.down),
        ] as [String: Any]])
    }

    @objc(locationManager:didFailWithError:) func locationManager(_ m: NSObject, didFailWithError error: NSError) {
        guard error.domain == "kCLErrorDomain" else { return emit(["error": 2]) }
        if error.code == 0 { return } // kCLErrorLocationUnknown: CoreLocation keeps trying (Apple: wait for the next)
        if error.code == 1 { // kCLErrorDenied: the user said no, or Location Services are off
            stop(m)
            return emit(["permission": "denied"])
        }
        emit(["error": 2])
    }
}

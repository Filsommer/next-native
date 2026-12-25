// devicemotion / deviceorientation's native half on iOS (src/runtime/web/motion.js: events, Euler angles, rounding and
// the permission flow live there; Android's twin is js/NNMotion.kt). `__nnWeb.motion(op, kinds)`: "info" → JSON {gate:
// true (Safari's requestPermission), declared: NSMotionUsageDescription is in Info.plist, sensors: "agrq", interval};
// "start" with kinds ⊆ "moO"; "stop". While started, every 1/60 s: `__nnWebEvent("motion", {a, g, r, q})` as WebKit
// reports Core Motion (WebCoreMotionManager): acceleration = userAcceleration × 9.80665 m/s², accelerationIncludingGravity
// = (userAcceleration + gravity) × 9.80665, rotationRate x / y / z in deg/s (alpha / beta / gamma), the attitude's
// quaternion in the xArbitraryZVertical frame (relative: no compass; Safari has no deviceorientationabsolute).
//
// Core Motion is not linked by the runtime: the first use dlopens it and drives CMMotionManager by selector, pulling
// `deviceMotion` from a 60 Hz timer. That saves no load time or memory: dyld loads CoreMotion at launch in every app
// anyway, as a dependency of the system frameworks (DYLD_PRINT_LIBRARIES; it only spares a link flag). Paused
// while the app is in the background. Main thread. DEBUG builds launched with `-NNTestMotion 1` read a synthetic
// source instead (the simulator has no motion data): a slow tilt with fixed rates, through the same conversion.

import Foundation
import JavaScriptCore
import ObjectiveC
import UIKit

final class NNMotion: NSObject {
    private weak var host: NNWebHost?
    private var manager: NSObject?
    private var timer: Timer?
    private var kinds = ""
    private var background = false
    private var observers: [NSObjectProtocol] = []
    private static var key = 0
    private static let gravity = 9.80665
    private static let declared = Bundle.main.object(forInfoDictionaryKey: "NSMotionUsageDescription") != nil
    private static let loaded: Bool = dlopen("/System/Library/Frameworks/CoreMotion.framework/CoreMotion", RTLD_NOW) != nil
    #if DEBUG
    private static let fake = UserDefaults.standard.string(forKey: "NNTestMotion") != nil
    private var fakeStart = 0.0
    #else
    private static let fake = false
    #endif

    /// Adds `motion` to the context's `__nnWeb` (NNWebPlatformIOS.install).
    static func install(host: NNWebHost, context: JSContext) {
        let m = NNMotion()
        m.host = host
        objc_setAssociatedObject(context, &key, m, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ [weak m] (op: String, kinds: JSValue) -> String in
            guard let m else { return "" }
            if op == "info" { return m.info() }
            let k = kinds.isString ? kinds.toString() ?? "" : ""
            NNBridgeThread.onMain { m.set(op == "start" ? k : "") }
            return ""
        } as @convention(block) (String, JSValue) -> String, forKeyedSubscript: "motion" as NSString)
    }

    private func info() -> String {
        let available = Self.fake || (Self.loaded && (motionManager()?.value(forKey: "deviceMotionAvailable") as? Bool ?? false))
        return NNWebHost.json(["gate": true, "declared": Self.declared, "sensors": available ? "agrq" : "", "interval": 1000.0 / 60])
    }

    private func motionManager() -> NSObject? {
        if let manager { return manager }
        guard Self.loaded, let cls = NSClassFromString("CMMotionManager") as? NSObject.Type else { return nil }
        let m = cls.init()
        m.setValue(1.0 / 60, forKey: "deviceMotionUpdateInterval")
        manager = m
        return m
    }

    private func set(_ k: String) {
        kinds = k
        if observers.isEmpty, !k.isEmpty {
            let nc = NotificationCenter.default
            observers = [
                nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.background = true; self?.apply() },
                nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in self?.background = false; self?.apply() },
            ]
            background = UIApplication.shared.applicationState == .background
        }
        apply()
    }

    /// Runs Core Motion and the timer while JS wants samples and the app is in the foreground.
    private func apply() {
        let run = !kinds.isEmpty && !background
        if run == (timer != nil) { return }
        if run {
            if Self.fake {
                #if DEBUG
                fakeStart = CACurrentMediaTime()
                #endif
            } else if let m = motionManager() {
                // startDeviceMotionUpdatesUsingReferenceFrame: (CMAttitudeReferenceFrameXArbitraryZVertical = 1), pull mode
                let sel = NSSelectorFromString("startDeviceMotionUpdatesUsingReferenceFrame:")
                typealias Start = @convention(c) (NSObject, Selector, UInt) -> Void
                unsafeBitCast(m.method(for: sel), to: Start.self)(m, sel, 1)
            } else { return }
            let t = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.tick() }
            RunLoop.main.add(t, forMode: .common)
            timer = t
        } else {
            timer?.invalidate()
            timer = nil
            if !Self.fake { manager?.perform(NSSelectorFromString("stopDeviceMotionUpdates")) }
        }
    }

    private typealias Vector = (Double, Double, Double)

    private func tick() {
        var user: Vector = (0, 0, 0), grav: Vector = (0, 0, 0), rate: Vector = (0, 0, 0)
        var q: (Double, Double, Double, Double) = (0, 0, 0, 1) // x, y, z, w
        if Self.fake {
            #if DEBUG
            // a phone tilting slowly about its x axis while it turns about z: fixed, recognisable values
            let t = CACurrentMediaTime() - fakeStart
            let pitch = 0.3 * sin(t), yaw = 0.2 * t
            user = (0.1, -0.2, 0.05)
            grav = (0, -sin(pitch), -cos(pitch))
            rate = (0.3 * cos(t), 0, 0.2)
            let cp = cos(pitch / 2), sp = sin(pitch / 2), cy = cos(yaw / 2), sy = sin(yaw / 2) // q = yaw(z) · pitch(x)
            q = (cy * sp, sy * sp, sy * cp, cy * cp)
            #endif
        } else {
            guard let motion = manager?.value(forKey: "deviceMotion") as? NSObject else { return }
            func vector(_ v: Any?) -> Vector {
                var out: Vector = (0, 0, 0)
                (v as? NSValue)?.getValue(&out, size: MemoryLayout<Vector>.size)
                return out
            }
            user = vector(motion.value(forKey: "userAcceleration"))
            grav = vector(motion.value(forKey: "gravity"))
            rate = vector(motion.value(forKey: "rotationRate"))
            if let attitude = motion.value(forKey: "attitude") as? NSObject {
                (attitude.value(forKey: "quaternion") as? NSValue)?.getValue(&q, size: MemoryLayout<(Double, Double, Double, Double)>.size)
            }
        }
        let g = Self.gravity, deg = 180 / Double.pi
        var sample: [String: Any] = [:]
        if kinds.contains("m") {
            sample["a"] = [user.0 * g, user.1 * g, user.2 * g]
            sample["g"] = [(user.0 + grav.0) * g, (user.1 + grav.1) * g, (user.2 + grav.2) * g]
            sample["r"] = [rate.0 * deg, rate.1 * deg, rate.2 * deg]
        }
        if kinds.contains("o") { sample["q"] = [q.0, q.1, q.2, q.3] }
        host?.call("__nnWebEvent", ["motion", NNWebHost.json(sample)])
    }
}

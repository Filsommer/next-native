// navigator.wakeLock's native half on iOS (src/runtime/web/wake-lock.js keeps the sentinels and releases them when the
// page is hidden): `__nnWeb.wakeLock(on)` when an islands context takes its first screen lock / lets its last go. The
// idle timer is off while any context holds one (a dev reload's new context and the old one going away overlap: each
// counts once, the old one's hold ends when its context is freed). iOS ignores the flag while the app is in the
// background, so a lock never keeps a locked phone awake.

import JavaScriptCore
import ObjectiveC
import UIKit

final class NNWakeLock {
    private static var key = 0
    private static var holders = 0 // main
    private var held = false // main

    /// Adds `wakeLock` to the context's `__nnWeb` (NNWebPlatformIOS.install).
    static func install(context: JSContext) {
        let lock = NNWakeLock()
        objc_setAssociatedObject(context, &key, lock, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ [weak lock] (on: Bool) in
            DispatchQueue.main.async { lock?.hold(on) }
        } as @convention(block) (Bool) -> Void, forKeyedSubscript: "wakeLock" as NSString)
    }

    private func hold(_ on: Bool) {
        guard held != on else { return }
        held = on
        Self.holders += on ? 1 : -1
        Self.apply()
    }

    private static let trace = UserDefaults.standard.bool(forKey: "NNWakeLockTrace") // a probe's launch argument
    private static func apply() {
        UIApplication.shared.isIdleTimerDisabled = holders > 0
        if trace { NSLog("next-native: wake lock: isIdleTimerDisabled=%@ holders=%d", UIApplication.shared.isIdleTimerDisabled ? "true" : "false", holders) }
    }

    deinit {
        guard held else { return }
        DispatchQueue.main.async {
            Self.holders -= 1
            Self.apply()
        }
    }
}

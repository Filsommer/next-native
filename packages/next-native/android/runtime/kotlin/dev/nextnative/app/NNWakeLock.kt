// navigator.wakeLock's native half on Android, the twin of ios/Runtime/JS/Web/iOS/NNWakeLock.swift
// (src/runtime/web/wake-lock.js keeps the sentinels and releases them when the page is hidden): FLAG_KEEP_SCREEN_ON on
// the activity's window while the islands runtime holds a screen lock (js/NNWebBridge "wakeLock": its first lock taken,
// its last let go). An activity made again (a configuration change) gets the flag in onCreate; a JS restart
// (NNWebBridge.dispose) lets it go. The flag only acts while the window shows: a stopped app never keeps the screen on.
// `adb shell dumpsys window` lists it (KEEP_SCREEN_ON in the window's flags). Main thread.

package dev.nextnative.app

import android.app.Activity
import android.view.WindowManager

object NNWakeLock {
    private var held = false

    fun hold(on: Boolean) {
        held = on
        apply(NNNavigator.activity)
    }

    fun apply(activity: Activity?) {
        val window = activity?.window ?: return
        if (held) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
}

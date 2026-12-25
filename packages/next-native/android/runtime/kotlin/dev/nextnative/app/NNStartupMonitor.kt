package dev.nextnative.app

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import dev.nextnative.ota.NNStartupFailure
import java.io.File

internal object NNStartupMonitor {
    // Match the exact arming, including a switch within the same process. Exit history
    // can be missing or throttled. Never infer a crash from elapsed time or a missing exit.
    private var manager: ActivityManager? = null

    fun init(context: Context) {
        if (Build.VERSION.SDK_INT >= 30) manager = context.getSystemService(ActivityManager::class.java)
    }

    fun failedAttempt(dir: File, id: String?): String? {
        if (id == null) return null
        if (NNStartupFailure.read(dir) == id) return id
        if (Build.VERSION.SDK_INT >= 30) try {
            val exits = manager?.getHistoricalProcessExitReasons(null, 0, 8)
            if (exits?.any {
                (it.reason == ApplicationExitInfo.REASON_CRASH_NATIVE || it.reason == ApplicationExitInfo.REASON_CRASH) &&
                    it.processStateSummary?.decodeToString() == id
            } == true) return id
        } catch (_: RuntimeException) {}
        return null
    }

    fun watch(dir: File, id: String) {
        NNStartupFailure.arm(dir, id)
        if (Build.VERSION.SDK_INT >= 30) try {
            manager?.setProcessStateSummary(id.toByteArray())
        } catch (_: RuntimeException) {}
    }
}

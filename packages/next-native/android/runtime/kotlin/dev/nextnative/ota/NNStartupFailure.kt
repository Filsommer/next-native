package dev.nextnative.ota

import java.io.File

/** An uncaught exception during a guarded start. Always delegate to the app/system handler.
 *  Native faults use ApplicationExitInfo on API 30+ (NNDeployments). */
object NNStartupFailure {
    private var installed: Thread.UncaughtExceptionHandler? = null
    private var previous: Thread.UncaughtExceptionHandler? = null

    fun read(dir: File): String? = try { File(dir, "startup.crash").readText() } catch (_: Exception) { null }

    @Synchronized fun arm(dir: File, attempt: String) {
        disarm()
        val next = Thread.getDefaultUncaughtExceptionHandler() ?: return
        val marker = File(dir, "startup.crash")
        val handler = object : Thread.UncaughtExceptionHandler {
            // A process-killing handler never returns. Keep the provisional marker only
            // while at least one exception from this arming is still being dispatched.
            private var inFlight = 0

            override fun uncaughtException(thread: Thread, error: Throwable) {
                try {
                    synchronized(NNStartupFailure) {
                        if (installed === this && ++inFlight == 1) marker.writeText(attempt)
                    }
                } finally {
                    try {
                        next.uncaughtException(thread, error)
                    } finally {
                        synchronized(NNStartupFailure) {
                            if (installed === this && --inFlight == 0) marker.delete()
                        }
                    }
                }
            }
        }
        installed = handler
        previous = next
        Thread.setDefaultUncaughtExceptionHandler(handler)
    }

    @Synchronized fun disarm() {
        if (installed != null && Thread.getDefaultUncaughtExceptionHandler() === installed)
            Thread.setDefaultUncaughtExceptionHandler(previous)
        installed = null
        previous = null
    }
}

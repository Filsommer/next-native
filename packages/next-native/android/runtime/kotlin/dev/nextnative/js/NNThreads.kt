// The bridge's thread contract (bridge-thread-audit; twin of
// ios/Runtime/JS/Web/NNBridgeThread.swift): Hermes and every host function run on nn-core, from module import (the first
// screen's preload) on. Work for Views and the Activity hops to main (Handler(main).post); anything that calls into the
// engine from another thread (a network reader, a sensor, a WebView message, the main thread) posts to nn-core first,
// as Hermes is not thread-safe. `expectCore` / `expectMain` state it where it matters and fail loudly in debuggable
// builds (`checking`, set by NNIslands) instead of corrupting the engine or racing a View in a release app.

package dev.nextnative.js

import android.os.Looper
import dev.nextnative.app.NNCore

object NNThreads {
    /** Debuggable apps (NNIslands.startEngine); off in release builds. */
    @Volatile @JvmField var checking = false

    /** The engine's thread: every call into Hermes. */
    fun expectCore(what: String) {
        if (checking && !NNCore.isCurrent) fail(what, "nn-core")
    }

    /** Views, the Activity, the navigator's pages. */
    fun expectMain(what: String) {
        if (checking && Looper.myLooper() !== Looper.getMainLooper()) fail(what, "main")
    }

    private fun fail(what: String, want: String): Nothing =
        throw IllegalStateException("next-native: $what ran on thread '${Thread.currentThread().name}', not $want: post it there")
}

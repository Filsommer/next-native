// Activity results for native modules and web APIs (the camera, the photo picker, the share sheet), without AndroidX's
// result API: `start` launches an intent from the current activity with a fresh request code and keeps the callback;
// MainActivity.onActivityResult hands the result back. Main thread.

package dev.nextnative.app

import android.content.Intent
import android.util.Log
import android.util.SparseArray

object NNActivityResults {
    private val callbacks = SparseArray<(Int, Intent?) -> Unit>()
    private var nextCode = 0x4E00 // request codes are 16 bits

    /** False when there is no activity or nothing handles `intent`. */
    fun start(intent: Intent, done: (Int, Intent?) -> Unit): Boolean = launch(intent, done) >= 0

    /** `start`, answering the request code (-1: not started): a caller that must outlive its process keeps it (`adopt`). */
    fun launch(intent: Intent, done: (Int, Intent?) -> Unit): Int {
        val a = NNNavigator.activity ?: return -1
        val code = nextCode
        nextCode = if (nextCode >= 0x4EFF) 0x4E00 else nextCode + 1
        callbacks.put(code, done)
        return try {
            @Suppress("DEPRECATION")
            a.startActivityForResult(intent, code)
            code
        } catch (e: Exception) {
            Log.w("next-native", "cannot start ${intent.action}: $e")
            callbacks.remove(code)
            -1
        }
    }

    /** An activity made again in a new process (the old one ended while another app was in front): the result of the
     *  request `code` comes to it, and `done` takes it (NNSystemSignIn.restore). */
    fun adopt(code: Int, done: (Int, Intent?) -> Unit) { callbacks.put(code, done) }

    /** From MainActivity.onActivityResult; false when the code is not one of ours. */
    fun deliver(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        val cb = callbacks.get(requestCode) ?: return false
        callbacks.remove(requestCode)
        cb(resultCode, data)
        return true
    }
}

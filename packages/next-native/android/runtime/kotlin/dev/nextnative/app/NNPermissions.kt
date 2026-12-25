// Runtime permission prompts for web APIs and native modules (navigator.geolocation first), without AndroidX:
// `request` asks from the current activity with a fresh request code and keeps the callback;
// MainActivity.onRequestPermissionsResult hands the answer back (the twin of NNActivityResults for activity results).
// Main thread.

package dev.nextnative.app

import android.content.pm.PackageManager
import android.util.SparseArray

object NNPermissions {
    private val callbacks = SparseArray<(Map<String, Boolean>) -> Unit>()
    private var nextCode = 0x4F00 // request codes are 16 bits; NNActivityResults uses 0x4E00…

    /** Shows the system prompt for `permissions`; `done` gets each one's answer (empty when it could not ask or the
     *  prompt was interrupted). */
    fun request(permissions: Array<String>, done: (Map<String, Boolean>) -> Unit) {
        val a = NNNavigator.activity ?: return done(emptyMap())
        val code = nextCode
        nextCode = if (nextCode >= 0x4FFF) 0x4F00 else nextCode + 1
        callbacks.put(code, done)
        a.requestPermissions(permissions, code)
    }

    /** From MainActivity.onRequestPermissionsResult; false when the code is not one of ours. */
    fun deliver(requestCode: Int, permissions: Array<out String>, results: IntArray): Boolean {
        val cb = callbacks.get(requestCode) ?: return false
        callbacks.remove(requestCode)
        // an interrupted request answers with empty arrays
        cb(permissions.withIndex().associate { (i, p) -> p to (results.getOrNull(i) == PackageManager.PERMISSION_GRANTED) })
        return true
    }
}

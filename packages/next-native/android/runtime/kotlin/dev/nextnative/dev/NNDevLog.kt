// Dev log, the twin of ios/Runtime/Dev/NNDevLog.swift: JS console output (NNIslands.onLog), the dev client's own
// messages, and the process's warnings and errors from logcat (native and ART warnings, crashes on other threads: what
// stderr capture gives iOS). Kept in a ring buffer for the agent `logs` method and forwarded to the companion. Any
// thread. Debug builds only.

package dev.nextnative.dev

import android.util.Log
import java.io.BufferedReader
import java.io.InputStreamReader

object NNDevLog {
    class Entry(val t: Double, val level: String, val msg: String) {
        val json: Map<String, Any?> get() = mapOf("t" to t, "level" to level, "msg" to msg)
    }

    private const val CAPACITY = 500
    private val JS_LEVELS = arrayOf("log", "info", "warn", "error", "debug")
    private val entries = ArrayDeque<Entry>()
    /** Entries ever added (the ring buffer keeps the last CAPACITY). */
    @Volatile var total = 0
        private set
    /** Delivers each new entry (the dev client sends it to the companion); any thread. */
    @Volatile var forward: ((Entry) -> Unit)? = null
    private var capturing = false

    fun add(level: String, msg: String) {
        val e = Entry(System.currentTimeMillis().toDouble(), level, msg)
        synchronized(entries) {
            entries.addLast(e)
            total++
            while (entries.size > CAPACITY) entries.removeFirst()
        }
        forward?.invoke(e)
    }

    /** JS console levels: 0 log, 1 info, 2 warn, 3 error, 4 debug. */
    fun addJS(level: Int, msg: String) = add(JS_LEVELS.getOrElse(level) { "log" }, msg)

    /** The entries after `since` (ms since 1970), as JSON values. */
    fun entries(since: Double?): List<Map<String, Any?>> = synchronized(entries) { entries.filter { it.t > (since ?: 0.0) }.map { it.json } }

    /** The last `n` entries added (the dev client forwards those the companion has not seen). */
    fun last(n: Int): List<Entry> = synchronized(entries) { entries.toList().takeLast(n) }

    /** Follows this process's logcat (the runtime's `next-native` lines from info up, errors of every other tag: crashes,
     *  native and ART errors), except the lines that reach this log directly (JS console, the dev client). */
    fun captureLogcat() {
        synchronized(this) { if (capturing) return; capturing = true }
        Thread({
            try {
                val p = ProcessBuilder("logcat", "-v", "tag", "-T", "1", "--pid=${android.os.Process.myPid()}",
                    "next-native:I", "NNJS:I", "*:E").redirectErrorStream(true).start()
                BufferedReader(InputStreamReader(p.inputStream)).use { r ->
                    while (true) {
                        val line = r.readLine() ?: break
                        // "W/next-native: message"
                        val slash = line.indexOf('/')
                        val colon = line.indexOf(": ")
                        if (slash != 1 || colon < 0) continue
                        val tag = line.substring(2, colon).trim()
                        if (tag == "next-native-js" || tag == TAG) continue
                        val level = when (line[0]) { 'E', 'F', 'A' -> "error"; 'W' -> "warn"; else -> "native" }
                        add(level, "[$tag] ${line.substring(colon + 2)}")
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "logcat capture: $e")
            }
        }, "nn-dev-logcat").apply { isDaemon = true }.start()
    }

    const val TAG = "NNDev"
}

// Test hooks only (build-direct.mjs NN_TEST_HOOKS=1 on a debuggable build; booted with NNTestScript), the twin of
// iOS's NNKeyboardTrace: `--es NNKeyboardTrace "composer,list"` (element ids or
// data-testids) logs one line per frame (Choreographer) to logcat tag next-native-kb, what is drawn that frame (window
// px, translations included):
//   f <ms> ime=<the IME's height this frame (WindowInsetsAnimation progress, else the last insets)> c=<composer's bottom>
//   n=<newest element's bottom in the list> lt=<list's top> busy=<main looper busy ms since the previous frame>
//   cpu=<main thread CPU ms since the previous frame>
// and an `m <ms> <what>` line where the runtime marks a keyboard step. ms = SystemClock.uptimeMillis (frames: their
// vsync time). chat-keyboard-polish: per-frame keyboard tracking without a screen recording.

package dev.nextnative.testing

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.View
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNDevHooks
import dev.nextnative.app.NNNavigator
import dev.nextnative.dom.NNElement
import java.lang.ref.WeakReference

object NNKeyboardTrace {
    @Volatile var on = false
        private set
    private var ids: List<String> = emptyList()
    /** The IME's height (px) as drawn this frame: set by MainActivity's insets callbacks. */
    private var ime = 0
    private var busy = 0L
    private var busySince = 0L
    private var composer: WeakReference<View>? = null
    private var newest: WeakReference<View>? = null
    private var list: WeakReference<View>? = null
    private var resolved = 0L
    private var cpuAt = 0L
    /** NNTestScript.boot: MainActivity's `NNKeyboardTrace` extra starts the trace, its insets callbacks mark the steps. */
    fun boot() {
        NNDevHooks.keyboardTraceStart = { spec -> start(spec) }
        NNDevHooks.keyboardTrace = { what, px -> if (on) { if (px >= 0) ime = px; mark(what) } }
    }

    /** Main: the views of the traced elements (nn-core reads the document): the composer, the list, the list's newest
     *  element (its last element child, descending while there is one). */
    private fun resolve(ids: List<String>, done: (List<View?>) -> Unit) {
        val screen = NNNavigator.top ?: return
        val main = Handler(Looper.getMainLooper())
        NNCore.post {
            fun find(id: String): NNElement? {
                val stack = ArrayList<NNElement>(listOfNotNull(screen.document.root))
                while (stack.isNotEmpty()) {
                    val el = stack.removeAt(stack.size - 1)
                    if (el.props["id"]?.string == id || el.props["data-testid"]?.string == id) return el
                    stack.addAll(el.children.asReversed())
                }
                return null
            }
            val found = ids.map(::find)
            var newest: View? = null
            var el = found.getOrNull(1)
            while (el != null) {
                val last = el.children.lastOrNull { !it.isText } ?: break
                last.box?.view?.takeIf { it.height > 0 }?.let { newest = it }
                el = last
            }
            val views = listOf(found.getOrNull(0)?.box?.view, found.getOrNull(1)?.box?.view, newest)
            main.post { done(views) }
        }
    }

    fun start(spec: String) {
        if (on) return
        on = true
        ids = spec.split(',').map { it.trim() }
        Looper.getMainLooper().setMessageLogging { s ->
            val now = SystemClock.uptimeNanos()
            if (s.startsWith(">")) busySince = now else if (busySince > 0) { busy += now - busySince; busySince = 0 }
        }
        Choreographer.getInstance().postFrameCallback(object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                frame(frameTimeNanos)
                Choreographer.getInstance().postFrameCallback(this)
            }
        })
    }

    private fun mark(what: String) { if (on) Log.i("next-native-kb", "m ${SystemClock.uptimeMillis()} $what") }

    private fun frame(vsync: Long) {
        val now = SystemClock.uptimeNanos()
        var b = busy
        if (busySince > 0) { b += now - busySince; busySince = now }
        busy = 0
        val cpu = android.os.Debug.threadCpuTimeNanos() // main's CPU time since the previous frame (load-proof, unlike busy)
        val cpuMs = if (cpuAt == 0L) 0.0 else (cpu - cpuAt) / 1e6
        cpuAt = cpu
        if (now - resolved > 300_000_000L) { // the views again (a re-render replaces the newest message's)
            resolved = now
            resolve(ids) { v ->
                composer = v.getOrNull(0)?.let(::WeakReference); list = v.getOrNull(1)?.let(::WeakReference); newest = v.getOrNull(2)?.let(::WeakReference)
            }
        }
        fun y(r: WeakReference<View>?, bottom: Boolean): String = r?.get()?.takeIf { it.isAttachedToWindow }?.let { "%.0f".format(drawnY(it, if (bottom) it.height.toFloat() else 0f)) } ?: "-"
        Log.i("next-native-kb", "f ${vsync / 1_000_000} ime=$ime c=${y(composer, true)} n=${y(newest, true)} lt=${y(list, false)} busy=${"%.2f".format(b / 1e6)} cpu=${"%.2f".format(cpuMs)}")
    }

    /** A y of `v` (its own px) in the window as drawn: each ancestor's offset, scroll, translation and matrices. */
    private fun drawnY(v: View, y0: Float): Float {
        val pts = floatArrayOf(0f, y0)
        var cur: View = v
        while (true) {
            if (!cur.matrix.isIdentity) cur.matrix.mapPoints(pts)
            cur.animationMatrix?.let { if (!it.isIdentity) it.mapPoints(pts) }
            val parent = cur.parent as? View
            pts[1] += cur.top - (parent?.scrollY ?: 0)
            cur = parent ?: break
        }
        return pts[1]
    }
}

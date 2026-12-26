package dev.nextnative.dev

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNVirtualList
import dev.nextnative.js.NNIslands
import java.util.concurrent.ForkJoinPool
import kotlin.math.roundToInt

/** Count intervals, including stalls, over at least half a second. Same as NNDevFrameSample in Swift. */
internal class NNDevFrameSample {
    private var start = -1L
    private var intervals = 0
    private var previous = -1L
    var longestGap = 0L
        private set

    fun record(timeNanos: Long): Int? {
        if (previous != -1L) longestGap = maxOf(longestGap, timeNanos - previous)
        previous = timeNanos
        if (start == -1L) { start = timeNanos; return null }
        intervals++
        val elapsed = timeNanos - start
        if (elapsed < 500_000_000L) return null
        val fps = (intervals * 1e9 / elapsed).roundToInt()
        start = timeNanos
        intervals = 0
        return fps
    }
}

/** A single repeating task on the JS looper. Never wait for JS on the UI thread.
 *  Only count the time on nn-core, even when main is late collecting the sample. */
internal class NNDevJSLag : Runnable {
    private var due = 0L
    private var delay: Int? = null
    private var available = false
    @Volatile private var active = true

    fun schedule() {
        due = SystemClock.uptimeMillis() + 100
        NNCore.postDelayed(this, 100)
    }

    override fun run() {
        if (!active) return
        val answered = NNIslands.callJS("__nnDevPing") == true
        val now = SystemClock.uptimeMillis()
        synchronized(this) {
            if (!active) return
            available = answered
            if (answered) delay = maxOf(delay ?: 0, (now - due).toInt())
            schedule()
        }
    }

    @Synchronized fun take(): Int? {
        val ms = delay
        delay = null
        // Keep showing a growing delay if the JS queue has stopped answering.
        return if (available) maxOf(ms ?: 0, (SystemClock.uptimeMillis() - due).toInt()) else ms
    }

    @Synchronized fun cancel() {
        active = false
        NNCore.removeCallbacks(this)
    }
}

internal data class NNDevRows(val built: Int, val total: Int) {
    companion object {
        fun read(lists: List<NNVirtualList>): NNDevRows? = if (lists.isEmpty()) null
            else NNDevRows(lists.sumOf { it.builtCount }, lists.sumOf { it.rowCount })
    }
}

internal data class NNDevResources(val memoryMiB: Int?, val nativeViews: Int?, val rows: NNDevRows?) {
    companion object {
        /** Walk only the active screen's View hierarchy, excluding the dev overlay. Main thread. */
        fun countViews(root: View): Int {
            val stack = ArrayDeque<View>()
            stack.add(root)
            var count = 0
            while (stack.isNotEmpty()) {
                val view = stack.removeLast()
                count++
                if (view is ViewGroup) for (i in 0 until view.childCount) stack.add(view.getChildAt(i))
            }
            return count
        }
    }
}

/** Draw the compact readings only when they change, without relaying out the app. */
class NNDevFPS(context: Context) : View(context), Choreographer.FrameCallback {
    companion object {
        // Four 44 dp columns, 68 dp for the row fraction, and 10 dp inside each end cap.
        const val WIDTH_DP = 264f
        private val labels = arrayOf("UI FPS", "JS ms", "RAM MiB", "Views", "Rows")
    }
    private val d = resources.displayMetrics.density
    private val main = Handler(Looper.getMainLooper())
    private val paint by lazy { Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER; typeface = Typeface.DEFAULT_BOLD } }
    private var sample = NNDevFrameSample()
    private var running = false
    @Volatile private var probe: NNDevJSLag? = null
    internal var screen: () -> NNScreen? = { null }
    private var nextRead = 0L
    internal var readings: NNDevResources? = null
        private set
    var value: Int? = null
        private set
    var maxGapMs = 0
        private set
    var jsDelayMs: Int? = null
        private set
    var maxDelayMs: Int? = null
        private set
    fun clearPeak() { maxGapMs = 0; maxDelayMs = null }
    var onChange: ((String?) -> Unit)? = null
    var ink = 0
        set(v) { if (field != v) { field = v; invalidate() } }

    init { visibility = INVISIBLE; importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (!isVisible) stop()
        else if (!running) {
            running = true
            probe = NNDevJSLag().also { it.schedule() }
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    override fun onDetachedFromWindow() {
        stop()
        super.onDetachedFromWindow()
    }

    private fun stop() {
        if (!running) return
        running = false
        Choreographer.getInstance().removeFrameCallback(this)
        probe?.cancel()
        sample = NNDevFrameSample()
        nextRead = 0L
        readings = null
        // The menu can open before the next half-second sample. Drain the last
        // result after cancellation so it counts toward the peak on the menu.
        show(null)
        probe = null
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!running) return
        sample.record(frameTimeNanos)?.let {
            show(it)
            if (frameTimeNanos >= nextRead) probe?.let { session -> readResources(session, frameTimeNanos) }
        }
        maxGapMs = maxOf(maxGapMs, ((sample.longestGap + 500_000L) / 1_000_000L).toInt())
        Choreographer.getInstance().postFrameCallback(this)
    }

    // At most one sample in flight. PSS can be slow, so keep it off both the UI and JS threads.
    // Only nn-core reads the list counters. A new probe invalidates callbacks from the previous session.
    private fun readResources(session: NNDevJSLag, frameTimeNanos: Long) {
        nextRead = Long.MAX_VALUE
        ForkJoinPool.commonPool().execute {
            if (session !== probe) return@execute
            val kib = runCatching { Debug.getPss() }.getOrNull()
            val memory = kib?.takeIf { it > 0 }?.let { (it / 1024.0).roundToInt() }
            NNCore.post {
                if (session !== probe) return@post
                val current = screen()
                val rows = current?.let { NNDevRows.read(it.document.virtualLists) }
                main.post apply@{
                    if (session !== probe) return@apply
                    nextRead = frameTimeNanos + 1_000_000_000L
                    val views = current?.view?.let { NNDevResources.countViews(it) }
                    val reading = NNDevResources(memory, views, rows)
                    if (reading != readings) {
                        readings = reading
                        changed()
                    }
                }
            }
        }
    }

    private fun show(fps: Int?) {
        val measured = probe?.take()
        if (measured != null) maxDelayMs = maxOf(maxDelayMs ?: 0, measured)
        val delay = if (fps == null) null else measured
        if (value == fps && jsDelayMs == delay) return
        value = fps
        jsDelayMs = delay
        changed()
    }

    private fun changed() {
        onChange?.invoke(value?.let { rate ->
            buildString {
                append("$rate frames per second")
                jsDelayMs?.let { append(", JS delay $it milliseconds") }
                readings?.memoryMiB?.let { append(", $it mebibytes") }
                readings?.nativeViews?.let { append(", $it native views") }
                readings?.rows?.let { append(", ${it.built} of ${it.total} rows built") }
            }
        })
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        paint.color = ink
        val scale = width / WIDTH_DP
        val values = arrayOf<Any?>(value, jsDelayMs, readings?.memoryMiB, readings?.nativeViews,
            readings?.rows?.let { "${it.built}/${it.total}" })
        for (i in labels.indices) {
            val w = if (i == labels.lastIndex) 64f else 40f
            val x = (12 + i * 44 + w / 2) * scale
            drawText(canvas, values[i]?.toString() ?: "–", x, height / 2f - d, 15 * d, w * scale)
            drawText(canvas, labels[i], x, height / 2f + 11 * d, 9 * d, w * scale)
        }
    }

    private fun drawText(canvas: Canvas, text: String, x: Float, y: Float, size: Float, available: Float) {
        paint.textSize = size
        val measured = paint.measureText(text)
        if (measured > available) paint.textSize = size * available / measured
        canvas.drawText(text, x, y, paint)
    }
}

// Main-thread frames for phase B acceptance 5 (`--es NNJSBench animmount`): does a CSS animation keep running without
// late frames on main while nn-core mounts the 5,000-row list? Records every Choreographer frame (its vsync time and
// when its callback ran) and every FrameMetrics record (the UI thread's part of the frame: input, animation, layout,
// draw; on this emulator the GPU part is SwiftShader and says nothing), plus marks from nn-core ("mountStart",
// "mountEnd"). `report` compares the mount window with the second after it. Main thread, except `mark`.

package dev.nextnative.js

import android.app.Activity
import android.os.Handler
import android.os.HandlerThread
import android.view.Choreographer
import android.view.FrameMetrics
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

object NNFrameLog : Choreographer.FrameCallback {
    @Volatile private var running = false
    private var periodNs = 16_666_667L
    /** vsync ns → callback start ns (main). */
    private val vsyncs = ArrayList<LongArray>()
    /** vsync ns → UI-thread ns (input + animation + layout/measure + draw + sync), from FrameMetrics. */
    private val ui = ConcurrentHashMap<Long, Long>()
    /** vsync ns → the render thread's part (command issue + swap + GPU wait) and the frame's total, from FrameMetrics. */
    private val render = ConcurrentHashMap<Long, Long>()
    private val total = ConcurrentHashMap<Long, Long>()
    private val marks = ConcurrentHashMap<String, Long>()
    private val worker: Handler by lazy { Handler(HandlerThread("nn-framelog").apply { start() }.looper) }

    fun start(activity: Activity) {
        if (running) return
        running = true
        @Suppress("DEPRECATION")
        val rate = activity.windowManager?.defaultDisplay?.refreshRate ?: 60f
        periodNs = (1e9 / (if (rate > 0) rate else 60f)).toLong()
        activity.window.addOnFrameMetricsAvailableListener({ _, m, _ ->
            val t = m.getMetric(FrameMetrics.INPUT_HANDLING_DURATION) + m.getMetric(FrameMetrics.ANIMATION_DURATION) +
                m.getMetric(FrameMetrics.LAYOUT_MEASURE_DURATION) + m.getMetric(FrameMetrics.DRAW_DURATION) + m.getMetric(FrameMetrics.SYNC_DURATION)
            val vsync = m.getMetric(FrameMetrics.VSYNC_TIMESTAMP)
            ui[vsync] = t
            render[vsync] = m.getMetric(FrameMetrics.COMMAND_ISSUE_DURATION) + m.getMetric(FrameMetrics.SWAP_BUFFERS_DURATION) +
                m.getMetric(FrameMetrics.GPU_DURATION)
            total[vsync] = m.getMetric(FrameMetrics.TOTAL_DURATION)
        }, worker)
        Choreographer.getInstance().postFrameCallback(this)
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!running) return
        synchronized(vsyncs) { vsyncs.add(longArrayOf(frameTimeNanos, System.nanoTime())) }
        Choreographer.getInstance().postFrameCallback(this)
    }

    /** Any thread: a named moment (System.nanoTime). */
    fun mark(name: String) { marks[name] = System.nanoTime() }

    /** Frame statistics of the mount window and of the second after it (any thread, after the window). */
    fun report(): JSONObject {
        val out = JSONObject()
        val start = marks["mountStart"] ?: return out.put("error", "no mount window")
        val end = marks["mountEnd"] ?: return out.put("error", "no mount window")
        val frames = synchronized(vsyncs) { vsyncs.map { it.copyOf() } }
        out.put("periodMs", periodNs / 1e6)
        out.put("mount", window(frames, start, end))
        out.put("after", window(frames, end, end + 1_000_000_000L))
        out.put("animatorFrames", dev.nextnative.render.NNAnimator.frames)
        return out
    }

    private fun window(frames: List<LongArray>, from: Long, to: Long): JSONObject {
        val inside = frames.filter { it[0] in from..to }
        val gaps = inside.zipWithNext { a, b -> b[0] - a[0] }
        val late = gaps.count { it > periodNs * 3 / 2 }
        val skipped = gaps.sumOf { Math.max(0L, Math.round(it.toDouble() / periodNs) - 1) }
        val callbackDelays = inside.map { it[1] - it[0] }
        val uiTimes = inside.mapNotNull { ui[it[0]] }
        val renderTimes = inside.mapNotNull { render[it[0]] }
        val totals = inside.mapNotNull { total[it[0]] }
        // the frame before each skipped vsync: what took its time
        val beforeLate = inside.zipWithNext().filter { (a, b) -> b[0] - a[0] > periodNs * 3 / 2 }.map { (a, _) ->
            JSONObject().put("uiMs", (ui[a[0]] ?: -1L) / 1e6).put("renderMs", (render[a[0]] ?: -1L) / 1e6)
                .put("totalMs", (total[a[0]] ?: -1L) / 1e6).put("callbackDelayMs", (a[1] - a[0]) / 1e6)
        }
        return JSONObject()
            .put("ms", (to - from) / 1e6)
            .put("frames", inside.size)
            .put("expectedFrames", Math.round((to - from).toDouble() / periodNs))
            .put("lateFrames", late)
            .put("skippedVsyncs", skipped)
            .put("maxGapMs", (gaps.maxOrNull() ?: 0L) / 1e6)
            .put("maxCallbackDelayMs", (callbackDelays.maxOrNull() ?: 0L) / 1e6)
            .put("uiThreadMaxMs", (uiTimes.maxOrNull() ?: 0L) / 1e6)
            .put("uiThreadOverPeriod", uiTimes.count { it > periodNs })
            .put("renderThreadMedianMs", (renderTimes.sorted().getOrNull(renderTimes.size / 2) ?: 0L) / 1e6)
            .put("renderThreadMaxMs", (renderTimes.maxOrNull() ?: 0L) / 1e6)
            .put("totalMedianMs", (totals.sorted().getOrNull(totals.size / 2) ?: 0L) / 1e6)
            .put("framesBeforeLate", org.json.JSONArray(beforeLate))
    }
}

// The main-thread half of the tap → pixels probe (`--ez NNTapProbe true`; phase B acceptance 4, "measured with the
// FrameMetrics sampler"). For each click NNInput reports: the touch-up (MotionEvent time), nn-core's click (dispatch
// into JS, its commit and the flush), the moment main applied the resulting transaction, the vsync of the first frame
// after that (a Choreographer callback posted when it was applied: that frame's traversal draws the change) and that
// frame's FrameMetrics (Window.addOnFrameMetricsAvailableListener: total duration, so its end). One logcat line per tap:
//   NNTap {"upToCoreStartMs", "coreMs", "upToAppliedMs", "upToFrameVsyncMs", "frames", "upToFrameEndMs", "frameTotalMs"}
// and, for a link that pushes a screen, `NNNav {"route", "source", "upToShownMs", "upToFrameVsyncMs"}` once it is shown,
// and `NNReq {"route", "upToSentMs", "upToAnsweredMs"}` when its page's request is answered.
// `frames` counts display refreshes from the touch-up to the vsync of the frame that draws the change (1: the next
// frame). On the emulator (SwiftShader) frame durations mean little; the frame count is the number that matters.

package dev.nextnative.app

import android.app.Activity
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.FrameMetrics
import org.json.JSONObject

object NNTapFrames {
    private class Tap(val upMs: Long, val coreStartNs: Long, val coreEndNs: Long) {
        var appliedNs = 0L
        var vsyncNs = 0L
    }

    private var periodNs = 16_666_667L
    private val worker: Handler by lazy { Handler(HandlerThread("nn-tap").apply { start() }.looper) }
    private val frames = java.util.concurrent.ConcurrentHashMap<Long, Long>() // vsync → total duration, recent frames

    /** Main (onCreate): FrameMetrics for every frame of the window. */
    fun install(activity: Activity) {
        NNTapProbe.enabled = true
        @Suppress("DEPRECATION")
        val rate = activity.windowManager?.defaultDisplay?.refreshRate ?: 60f
        periodNs = (1e9 / (if (rate > 0) rate else 60f)).toLong()
        activity.window.addOnFrameMetricsAvailableListener({ _, m, _ ->
            val vsync = m.getMetric(FrameMetrics.VSYNC_TIMESTAMP)
            frames[vsync] = m.getMetric(FrameMetrics.TOTAL_DURATION)
            if (frames.size > 600) frames.keys.sorted().take(300).forEach { frames.remove(it) }
        }, worker)
    }

    /** nn-core: a click finished; its transaction is queued for main ahead of `screen.afterApplied`. */
    fun expect(screen: NNScreen, upMs: Long, coreStartNs: Long, coreEndNs: Long) {
        val tap = Tap(upMs, coreStartNs, coreEndNs)
        screen.afterApplied(Runnable {
            tap.appliedNs = System.nanoTime()
            Choreographer.getInstance().postFrameCallback { vsync ->
                tap.vsyncNs = vsync
                // FrameMetrics arrive after the frame is drawn
                worker.postDelayed({ report(tap) }, 500)
            }
        })
    }

    /** Main: the screen a click pushed is shown (NNNavigator, its first transaction with content applied). Logs
     *  `NNNav {"route", "source": "prefetch" | "bundle" | "loading" | "server" | "error" | "modal", "upToShownMs",
     *  "upToFrameVsyncMs"}`, from the click's touch-up. */
    fun pushShown(route: String, source: String) = log(route, source, false)

    /** Main: the content that replaced the loading state a pushed screen showed first is applied: the same line with
     *  `"content": true` (its source: "prefetch", "server" or "error"). */
    fun contentShown(route: String, source: String) = log(route, source, true)

    /** Any thread: a page's request (`sentNs`, System.nanoTime) was answered now. Logs `NNReq {"route", "upToSentMs",
     *  "upToAnsweredMs"}` from the click's touch-up: the time before the request went out, and the round trip. */
    fun requestAnswered(route: String, sentNs: Long) {
        if (!NNTapProbe.enabled) return
        val upNs = NNTapProbe.upUptimeMs * 1_000_000L
        if (upNs <= 0 || sentNs < upNs) return
        Log.i("NNReq", JSONObject().put("route", route).put("upToSentMs", ms(sentNs - upNs)).put("upToAnsweredMs", ms(System.nanoTime() - upNs)).toString())
    }

    private fun log(route: String, source: String, content: Boolean) {
        if (!NNTapProbe.enabled) return
        val upMs = NNTapProbe.upUptimeMs
        if (upMs <= 0) return // no tap yet (the launch screen's shell completed by the server)
        val shownNs = System.nanoTime()
        Choreographer.getInstance().postFrameCallback { vsync ->
            val out = JSONObject().put("route", route).put("source", source)
                .put("upToShownMs", ms(shownNs - upMs * 1_000_000L)).put("upToFrameVsyncMs", ms(vsync - upMs * 1_000_000L))
            if (content) out.put("content", true)
            Log.i("NNNav", out.toString())
        }
    }

    private fun report(t: Tap) {
        val upNs = t.upMs * 1_000_000L
        // the elapsedRealtime clock of nn-core's marks → monotonic (uptime): both tick together while awake
        val offset = System.nanoTime() - SystemClock.elapsedRealtimeNanos()
        val total = frames[t.vsyncNs]
        val out = JSONObject()
        out.put("upToCoreStartMs", ms(t.coreStartNs + offset - upNs))
        out.put("coreMs", ms(t.coreEndNs - t.coreStartNs))
        out.put("upToAppliedMs", ms(t.appliedNs - upNs))
        out.put("upToFrameVsyncMs", ms(t.vsyncNs - upNs))
        out.put("frames", Math.max(1L, Math.ceil((t.vsyncNs - upNs).toDouble() / periodNs).toLong()))
        if (total != null) {
            out.put("frameTotalMs", ms(total))
            out.put("upToFrameEndMs", ms(t.vsyncNs + total - upNs))
        }
        Log.i("NNTap", out.toString())
    }

    private fun ms(ns: Long) = Math.round(ns / 1e4) / 100.0
}

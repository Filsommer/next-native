// NNBenchMarker.kt
//
// Shared launch probe for the next-native Android benchmarks, the twin of NNBenchMarker.swift. The SAME file is in:
//   packages/next-native/android/runtime/kotlin/dev/nextnative/bench/NNBenchMarker.kt   (canonical: the runtime, and
//                                                                                        the floor app builds it too)
//
//
// so "time to content" numbers are directly comparable. Self-contained: android.* and org.json only (no AndroidX,
// Expo or React Native imports).
//
// markContentReady(activity, label): call on the first frame after the first screen's real content is laid out (one
// Choreographer frame after its layout; do not wait for image decode or JS). Only the first call per process counts.
//   * Activity.reportFullyDrawn(): ActivityTaskManager logs "Fully drawn <pkg>/<activity>: +NNNms", measured from the
//     launch intent on the clock of `am start -W` TotalTime and "Displayed" (TTFD, the headline).
//   * logcat, tag NNBench: "processStartToContentMs=<ms> requestedToContentMs=<ms> label=<label> pid=<pid>"
//       processStartToContentMs  Process.getStartElapsedRealtime() -> now (the process's bindApplication)
//       requestedToContentMs     Process.getStartRequestedElapsedRealtime() -> now (API 33+: when system_server asked
//                                zygote for the process, the closest to iOS's kernel process start; -1 below 33)
//   * 2 s later, off the main thread: "after2s pssKB=<kB> cpuMs=<ms> label=<label> pid=<pid>" (Debug.getPss, the
//     process's CPU time).
//   * nn-bench.json in the app's external files dir (/sdcard/Android/data/<pkg>/files: `adb shell` can read it on
//     release builds, which `run-as` cannot), else files/: processStartToContentMs, requestedToContentMs,
//     cpuMsAtContent, thermalStatus (PowerManager, 0 none … 6 shutdown), contentReadyEpochMs, label, pid; later
//     pssAfter2sKB and cpuMsAfter2s. Logcat is the transport the bench scripts read; the file is for people.
// markIslandsReady(label): next-native only, the launch screen's client components are on screen:
//   "islandsReadyMs=<ms> label=<label> pid=<pid>" (process start -> now) and processStartToIslandsMs in the file.
// markScreenStart(key, eventUptimeMs) / markScreenReady(key): per-screen marks of the Shop twins (keys: home,
//   category, product, reviews, search, cartSheet, filtersSheet). Start is the touch's MotionEvent time (uptime ms,
//   what React Native passes as event.nativeEvent.timestamp) or now; ready is one frame after the screen's content.
//   "screen=<key> startToReadyMs=<ms>" in logcat and "screens".<key> {startToReadyMs, samples, …} in the file.
//   "home" needs no start: it starts at process start.
// startSamplerIfRequested(activity): with the launch extra NNSampler (`am start --ez NNSampler true`, the twin of
//   iOS's -NNSampler YES; bench harness only) writes nn-samples.tsv beside nn-bench.json: every 100 ms
//   "s <epochMs> <rssMB> <cpuMs> <frames> <janky> <jankMs>" (frames from Window.addOnFrameMetricsAvailableListener:
//   a frame longer than 1.5 refresh intervals is janky and the time beyond one interval its jank time), a line per
//   mark "m <epochMs> <name> <ms|->", and "m <epochMs> touch -" at every touch-up (the MotionEvent's time).
package dev.nextnative.bench

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.Debug
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.system.Os
import android.system.OsConstants
import android.util.Log
import android.view.FrameMetrics
import android.view.MotionEvent
import android.view.Window
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileWriter
import java.util.Locale

object NNBenchMarker {
  const val TAG = "NNBench"
  const val FILE_NAME = "nn-bench.json"

  private val lock = Any()
  @Volatile private var recordedMs = -1.0
  @Volatile private var islandsMs = -1.0
  @Volatile private var dir: File? = null
  private val starts = HashMap<String, Long>() // screen key -> elapsedRealtime ms
  private val screens = JSONObject()

  /** Background thread for file writes, the 2 s reading and the sampler (never the main or JS thread). */
  private val worker: Handler by lazy { Handler(HandlerThread("nn-bench", Process.THREAD_PRIORITY_BACKGROUND).apply { start() }.looper) }

  /** ms from the process's start (bindApplication) to now; does not record anything. */
  @JvmStatic
  fun msSinceProcessStart(): Double = SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime().toDouble()

  /** Record "first content ready" (first call per process wins); returns ms since process start. */
  @JvmStatic
  @JvmOverloads
  fun markContentReady(activity: Activity?, label: String = "home"): Double {
    val nowMs = SystemClock.elapsedRealtimeNanos() / 1e6
    synchronized(lock) {
      if (recordedMs >= 0) return recordedMs
      val ms = tenth(nowMs - Process.getStartElapsedRealtime())
      val requested = if (Build.VERSION.SDK_INT >= 33) Process.getStartRequestedElapsedRealtime() else -1L
      val reqMs = if (requested > 0) tenth(nowMs - requested) else -1.0
      recordedMs = ms
      try { activity?.reportFullyDrawn() } catch (_: Throwable) {}
      Log.i(TAG, "processStartToContentMs=$ms requestedToContentMs=$reqMs label=$label pid=${Process.myPid()}")
      val epoch = System.currentTimeMillis()
      val cpu = Process.getElapsedCpuTime()
      val ctx = activity?.applicationContext
      sample("content", ms)
      worker.post {
        resolveDir(ctx)
        val thermal = try {
          if (ctx != null && Build.VERSION.SDK_INT >= 29) (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).currentThermalStatus else -1
        } catch (_: Throwable) { -1 }
        merge(JSONObject().apply {
          put("label", label)
          put("pid", Process.myPid())
          put("processStartToContentMs", ms)
          put("requestedToContentMs", reqMs)
          put("contentReadyEpochMs", epoch)
          put("cpuMsAtContent", cpu)
          put("thermalStatus", thermal)
          put("sdk", Build.VERSION.SDK_INT)
        })
      }
      worker.postDelayed({
        val pss = try { Debug.getPss() } catch (_: Throwable) { -1L }
        val cpu2 = Process.getElapsedCpuTime()
        Log.i(TAG, "after2s pssKB=$pss cpuMs=$cpu2 label=$label pid=${Process.myPid()}")
        merge(JSONObject().apply { put("pssAfter2sKB", pss); put("cpuMsAfter2s", cpu2) })
      }, 2000)
      return ms
    }
  }

  /** next-native: the launch screen's client components are on screen (first call wins). */
  @JvmStatic
  @JvmOverloads
  fun markIslandsReady(label: String = "home"): Double {
    synchronized(lock) {
      if (islandsMs >= 0) return islandsMs
      val ms = tenth(msSinceProcessStart())
      islandsMs = ms
      Log.i(TAG, "islandsReadyMs=$ms label=$label pid=${Process.myPid()}")
      sample("islands", ms)
      worker.post { merge(JSONObject().put("processStartToIslandsMs", ms)) }
      return ms
    }
  }

  /** The navigation to `key` starts now, or at the touch whose MotionEvent time (uptime ms) is `eventUptimeMs`. */
  @JvmStatic
  @JvmOverloads
  fun markScreenStart(key: String, eventUptimeMs: Double? = null) {
    var start = SystemClock.elapsedRealtime()
    if (eventUptimeMs != null && eventUptimeMs > 0) {
      val age = SystemClock.uptimeMillis() - eventUptimeMs.toLong()
      if (age in 0..9_999) start -= age
    }
    synchronized(lock) { starts[key] = start }
  }

  /** `key` is on screen: returns start -> ready in ms, or -1 without a pending start (a re-render). */
  @JvmStatic
  fun markScreenReady(key: String): Double {
    val now = SystemClock.elapsedRealtime()
    synchronized(lock) {
      val start = starts.remove(key) ?: if (key == "home" && !screens.has("home")) Process.getStartElapsedRealtime() else null
      if (start == null) {
        sample(key, null)
        return -1.0
      }
      val ms = (now - start).toDouble()
      sample(key, ms)
      Log.i(TAG, "screen=$key startToReadyMs=$ms")
      val entry = screens.optJSONObject(key) ?: JSONObject()
      val samples = entry.optJSONArray("samples") ?: JSONArray()
      samples.put(ms)
      val epochNow = System.currentTimeMillis()
      screens.put(key, entry.apply {
        put("startToReadyMs", ms)
        put("samples", samples)
        put("startEpochMs", epochNow - (now - start))
        put("readyEpochMs", epochNow)
        put("processStartToReadyMs", (now - Process.getStartElapsedRealtime()).toDouble())
      })
      val copy = JSONObject(screens.toString())
      worker.post { merge(JSONObject().put("screens", copy)) }
      return ms
    }
  }

  // ---- Sampler (launch extra NNSampler) -----------------------------------------------------------------------

  @Volatile private var samples: FileWriter? = null
  private var frames = 0
  private var janky = 0
  private var jankMs = 0.0

  /** Starts the 100 ms sampler when the activity was launched with the extra NNSampler. Call early (onCreate). */
  @JvmStatic
  fun startSamplerIfRequested(activity: Activity) {
    val extras = activity.intent?.extras ?: return
    @Suppress("DEPRECATION")
    val on = when (val v = extras.get("NNSampler")) { is Boolean -> v; is String -> v.equals("true", true) || v.equals("YES", true) || v == "1"; else -> false }
    if (!on) return
    val ctx = activity.applicationContext
    worker.post {
      if (samples != null) return@post
      val d = resolveDir(ctx) ?: return@post
      samples = try { FileWriter(File(d, "nn-samples.tsv"), false).apply { write("# pid ${Process.myPid()}\n"); flush() } } catch (_: Throwable) { null }
      val page = try { Os.sysconf(OsConstants._SC_PAGESIZE) } catch (_: Throwable) { 4096L }
      val tick = object : Runnable {
        override fun run() {
          val rssMB = try { File("/proc/self/statm").readText().trim().split(' ')[1].toLong() * page / 1048576.0 } catch (_: Throwable) { -1.0 }
          append(String.format(Locale.US, "s %d %.2f %d %d %d %.1f\n", System.currentTimeMillis(), rssMB, Process.getElapsedCpuTime(), frames, janky, jankMs))
          worker.postDelayed(this, 100)
        }
      }
      worker.post(tick)
    }
    activity.runOnUiThread { observe(activity) }
  }

  private fun observe(activity: Activity) {
    val window = activity.window ?: return
    @Suppress("DEPRECATION")
    val refreshNs = 1e9 / (activity.windowManager?.defaultDisplay?.refreshRate?.takeIf { it > 0 } ?: 60f)
    window.addOnFrameMetricsAvailableListener({ _, metrics, _ ->
      val total = metrics.getMetric(FrameMetrics.TOTAL_DURATION).toDouble()
      frames++
      if (total > refreshNs * 1.5) { janky++; jankMs += (total - refreshNs) / 1e6 }
    }, worker)
    val inner = window.callback ?: return
    window.callback = object : Window.Callback by inner {
      override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_UP) {
          val epoch = System.currentTimeMillis() - (SystemClock.uptimeMillis() - event.eventTime)
          worker.post { append("m $epoch touch -\n") }
        }
        return inner.dispatchTouchEvent(event)
      }
    }
  }

  /** A mark in the sampler's file (no-op without the sampler): its name and, if any, its duration. */
  @JvmStatic
  fun sample(mark: String, ms: Double?) {
    if (samples == null) return
    val epoch = System.currentTimeMillis()
    worker.post { append("m $epoch $mark ${ms?.let { String.format(Locale.US, "%.1f", it) } ?: "-"}\n") }
  }

  private fun append(line: String) {
    val w = samples ?: return
    try { w.write(line); w.flush() } catch (_: Throwable) {}
  }

  // ---- File ----------------------------------------------------------------------------------------------------

  private fun resolveDir(ctx: Context?): File? {
    dir?.let { return it }
    if (ctx == null) return null
    val d = try { ctx.getExternalFilesDir(null) } catch (_: Throwable) { null } ?: ctx.filesDir
    dir = d
    return d
  }

  /** Adds keys to nn-bench.json later (any thread). */
  fun mergeLater(keys: JSONObject) { worker.post { merge(keys) } }

  /** Adds keys to nn-bench.json, keeping what other marks wrote (worker thread only). */
  private fun merge(keys: JSONObject) {
    val d = dir ?: return
    try {
      val file = File(d, FILE_NAME)
      val json = if (file.exists()) try { JSONObject(file.readText()) } catch (_: Throwable) { JSONObject() } else JSONObject()
      for (k in keys.keys()) json.put(k, keys.get(k))
      val tmp = File(d, "$FILE_NAME.tmp")
      tmp.writeText(json.toString())
      tmp.renameTo(file)
    } catch (_: Throwable) {}
  }

  private fun tenth(ms: Double): Double = Math.round(ms * 10) / 10.0
}

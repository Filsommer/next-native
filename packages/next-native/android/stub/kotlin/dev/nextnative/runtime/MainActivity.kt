package dev.nextnative.runtime

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.ViewTreeObserver
import android.widget.ScrollView
import android.widget.TextView
import dev.nextnative.bench.NNBenchMarker

/**
 * Phase A pipeline stub (A3): stands in for the renderer until A2's runtime declares
 * dev.nextnative.runtime.MainActivity, and build-direct.mjs only compiles it until then. It runs the launch path the
 * real shell will (§3.4) on the real build output:
 *   1. nn-core (one thread, 16 MB stack) reads assets/nn/manifest.json and the initial route's payload (.rsc, or the
 *      .rscz zlib blocks), loads libnn.so (NDK, Yoga, 16 KB pages) and lays out a small Yoga tree through JNI;
 *   2. onCreate sets a plain view tree; an OnPreDrawListener holds the first frame until nn-core's result is set;
 *   3. on the next Choreographer frame, NNBenchMarker.markContentReady() (reportFullyDrawn, logcat NNBench).
 * It shows the payload as text: its rows, the text of its server elements and the Yoga frames.
 * Extras: --es NNStubRoute /feed (another prerendered route), --ez NNSampler true (the probe's sampler).
 */
class MainActivity : Activity() {
  private var result: StubResult? = null
  private var marked = false

  override fun onCreate(savedInstanceState: Bundle?) {
    val started = SystemClock.elapsedRealtime()
    super.onCreate(savedInstanceState)
    NNBenchMarker.startSamplerIfRequested(this)
    val route = intent?.getStringExtra("NNStubRoute")
    val assets = assets
    val main = Handler(Looper.getMainLooper())

    val dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
      android.content.res.Configuration.UI_MODE_NIGHT_YES
    val text = TextView(this).apply {
      setTextColor(if (dark) Color.rgb(0xed, 0xed, 0xed) else Color.rgb(0x17, 0x17, 0x17))
      textSize = 13f
      typeface = Typeface.MONOSPACE
      setPadding(40, 0, 40, 40)
    }
    val root = ScrollView(this).apply {
      addView(text)
      setOnApplyWindowInsetsListener { v, insets ->
        @Suppress("DEPRECATION")
        v.setPadding(0, insets.systemWindowInsetTop, 0, insets.systemWindowInsetBottom)
        insets
      }
    }
    setContentView(root)

    Thread(null, {
      val r = StubPayload.load(assets, route)
      main.post {
        result = r
        text.text = r.text
        Log.i("NNStub", "route=${r.route} rows=${r.rows} texts=${r.texts} bytes=${r.bytes} parseMs=${r.parseMs} yoga=${r.yoga}")
        root.invalidate()
      }
    }, "nn-core", 16L shl 20).start()

    // Hold the first frame until the content is in the view tree (TTID = TTFD), then mark on the next frame.
    root.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        if (result == null) return false
        root.viewTreeObserver.removeOnPreDrawListener(this)
        if (!marked) {
          marked = true
          Choreographer.getInstance().postFrameCallback {
            val ms = NNBenchMarker.markContentReady(this@MainActivity, "home")
            Log.i("NNStub", "content ${ms} ms since process start, onCreate at ${started - android.os.Process.getStartElapsedRealtime()} ms")
          }
        }
        return true
      }
    })
  }
}

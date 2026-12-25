import android.graphics.Canvas
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.FrameLayout
import dev.nextnative.dev.NNDevFPS
import dev.nextnative.dev.NNDevFrameSample
import dev.nextnative.dev.NNDevResources
import dev.nextnative.dev.NNDevRows

fun main() {
    val sample = NNDevFrameSample()
    check(sample.record(0) == null)
    for (i in 1 until 30) check(sample.record(i * 1_000_000_000L / 60) == null)
    check(sample.record(500_000_000L) == 60)
    for (i in 1 until 60) sample.record(500_000_000L + i * 1_000_000_000L / 120)
    check(sample.record(1_000_000_000L) == 120)
    check(sample.record(2_000_000_000L) == 1)
    check(sample.longestGap == 1_000_000_000L)

    Looper.prepareMainLooper()
    val context = testControlContext()
    val root = FrameLayout(context)
    val nested = FrameLayout(context)
    root.addView(nested)
    nested.addView(View(context))
    check(NNDevResources.countViews(root) == 3)
    root.removeView(nested)
    check(NNDevResources.countViews(root) == 1 && NNDevRows.read(emptyList()) == null)
    val fps = NNDevFPS(context)
    check(fps.visibility == View.INVISIBLE)
    fps.visibility = View.VISIBLE
    fps.onVisibilityAggregated(true)
    fps.doFrame(0)
    fps.doFrame(1_000_000_000L)
    check(fps.value == 1)
    val d = context.resources.displayMetrics.density
    for (width in listOf(NNDevFPS.WIDTH_DP, 220f)) {
        fps.layout(0, 0, (width * d).toInt(), (48 * d).toInt())
        val labels = mutableListOf<String>()
        var right = 0f
        fps.draw(object : Canvas() {
            override fun drawText(text: String, x: Float, y: Float, paint: Paint) {
                if (y <= fps.height / 2f) return
                val half = paint.measureText(text) / 2
                check(x - half >= right && x + half <= fps.width)
                labels.add(text)
                right = x + half
            }
        })
        check(labels == listOf("UI FPS", "JS ms", "RAM MiB", "Views", "Rows"))
    }
    // Simulate a JS result just before the menu opens, between two UI samples.
    // There is no live JS engine in this view test.
    val probe = fps.javaClass.getDeclaredField("probe").apply { isAccessible = true }.get(fps)!!
    probe.javaClass.getDeclaredField("delay").apply { isAccessible = true }.set(probe, 413)
    fps.onVisibilityAggregated(false)
    check(fps.value == null && fps.jsDelayMs == null && fps.readings == null)
    check(fps.maxDelayMs == 413)
    fps.onVisibilityAggregated(true)
    fps.doFrame(90_000_000_000L)
    check(fps.value == null && fps.maxGapMs == 1000) // time in background is excluded
    fps.onVisibilityAggregated(false)
    fps.clearPeak()
    check(fps.maxGapMs == 0 && fps.maxDelayMs == null)
    // Let the real worker and nn-core return their first sample. The previous probe was cancelled.
    fps.onChange = { text ->
        if (fps.readings != null) {
            check((fps.readings?.memoryMiB ?: 0) > 0 && text?.contains("mebibytes") == true)
            check(fps.readings?.nativeViews == null && fps.readings?.rows == null)
            fps.onVisibilityAggregated(false)
            check(fps.readings == null)
            println("DevFPS: frame rate, JS peak, memory, mounted views, compact layout and visibility passed")
            kotlin.system.exitProcess(0)
        }
    }
    Handler(Looper.getMainLooper()).postDelayed({ error("No dev memory reading") }, 5000)
    fps.onVisibilityAggregated(true)
    Looper.loop()
}

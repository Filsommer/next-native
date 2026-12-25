// Real Choreographer callbacks, including those that draw no frame (invisible to gfxinfo).
import android.os.Looper
import android.view.Choreographer
import dev.nextnative.dom.NNAnimationSet
import dev.nextnative.dom.NNTimeline
import dev.nextnative.dom.NNTrack
import dev.nextnative.render.NNAnimator
import dev.nextnative.render.NNBackgroundDraw
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNClipView
import dev.nextnative.render.NNGradientDraw
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val context = testControlContext()
    val root = NNBoxView(context, false, 1f)
    val clip = NNClipView(context, root)
    val box = NNBoxView(context, false, 1f)
    root.addView(clip)
    clip.addView(box)
    attachTestRoot(context, root)
    root.layout(0, 0, 240, 400)
    clip.layout(0, 0, 240, 42)
    box.layout(0, 90, 240, 130)
    fun tile(width: Float, period: Float = -1f): NNBackgroundDraw.Layer {
        val gradient = NNGradientDraw(false, 0f, 0f, width, 0f, intArrayOf(-1, -16777216), floatArrayOf(0f, 1f))
        return NNBackgroundDraw.Layer(gradient, floatArrayOf(0f, 0f, 240f, 40f), 0f, 0f, width, 40f, width, 40f,
            1, 1, slackX = 240f - width, periodX = period)
    }
    fun layers(vararg tiles: NNBackgroundDraw.Layer) = box.applyGeometry(null, NNBackgroundDraw(tiles.toList()))
    val clock = NNTimeline(2000.0, 0.0, Double.POSITIVE_INFINITY, "normal", "none", false, -1)
    fun pan(percent: Float, px: Float) {
        val samples = floatArrayOf(0f, 0f, 0f, 0f, percent, px, 0f, 0f, 0f, 0f, 0f, 0f)
        val track = NNTrack(NNTrack.BACKGROUND_POSITION, samples, 2, clock)
        box.setAnimations(NNAnimationSet("$percent/$px", listOf("pan"), listOf(clock), listOf(track)))
    }

    val cases = ArrayDeque<Triple<String, Boolean, () -> Unit>>()
    fun expect(name: String, moving: Boolean, change: () -> Unit) { cases.add(Triple(name, moving, change)) }
    expect("below overflow clip", false) { layers(tile(480f)); pan(100f, 0f) }
    expect("one pixel exposed", true) { clip.scrollTo(0, 49) }
    expect("clipped again", false) { clip.scrollTo(0, 0) }
    expect("translated into clip", true) { box.translationY = -90f }
    expect("transparent ancestor", false) { root.alpha = 0f }
    expect("ancestor visible", true) { root.alpha = 1f }
    expect("transparent self", false) { box.alpha = 0f }
    expect("self visible", true) { box.alpha = 1f }
    expect("percentage with no slack", false) { layers(tile(240f)) }
    expect("second layer has slack", true) { layers(tile(240f), tile(480f)) }
    expect("space ignores length", false) { layers(tile(50f, 0f)); pan(0f, 240f) }
    expect("whole repeats still interpolate", true) { layers(tile(60f, 60f)) }
    expect("length with no slack", true) { layers(tile(240f)) }

    val choreographer = Choreographer.getInstance()
    fun draws(n: Int, then: () -> Unit) {
        if (n == 0) return then()
        choreographer.postFrameCallback {
            root.viewTreeObserver.dispatchOnPreDraw() // unrelated draws must not restart a hidden track
            draws(n - 1, then)
        }
    }
    var start = -1L
    var failures = 0
    fun next() {
        if (cases.isEmpty()) exitProcess(if (failures == 0) 0 else 1)
        val (name, moving, change) = cases.removeFirst()
        change()
        draws(4) {
            if (start < 0) start = clock.startNanos
            val before = NNAnimator.frames
            draws(5) {
                val count = NNAnimator.frames - before
                val ok = (if (moving) count >= 4 else count == 0L) && start >= 0 && clock.startNanos == start
                if (!ok) failures++
                println("${if (ok) "PASS" else "FAIL"} $name ($count callbacks)")
                next()
            }
        }
    }
    next()
    Looper.loop()
}

// Scroll anchoring while flinging. Exercise both the private ScrollView scroller (actual travel)
// and its public destination callback (the virtual list's predicted landing screen). Run by views.sh.
import android.content.Context
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.widget.ScrollView
import dev.nextnative.app.NNPageScrollView
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNVScroll
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    NNYogaNative.load(1f)
    val failures = mutableListOf<String>()
    for (page in listOf(false, true)) for (sign in listOf(1, -1)) {
        var target = 0
        val view: ScrollView = if (page) NNPageScrollView(context).also { it.onFling = { y -> target = y } }
        else NNVScroll(context, NNBoxView(context, false, 1f).apply {
            onInnerScroll = { _, y -> if (y != null) target = y }
        })
        val label = "${view.javaClass.simpleName} direction $sign"
        view.addView(View(context).apply { minimumHeight = 100000 })
        fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
        view.measure(exact(400), exact(800))
        view.layout(0, 0, 400, 800)
        view.scrollTo(0, 50000)
        view.fling(sign * 3600)
        val initial = sign * (target - view.scrollY)
        check(initial > 0) { "$label no fling" }
        repeat(6) {
            val before = view.scrollY
            if (view is NNPageScrollView) view.shiftBy(18) else (view as NNVScroll).shiftBy(18)
            if (view.scrollY != before + 18) failures.add("$label lost row height correction")
            if (sign * (target - view.scrollY) > initial + 2) failures.add("$label destination grew from $initial to ${sign * (target - view.scrollY)}")
        }
        // Let the real scroller run well into its trajectory. Even after a long scheduling pause
        // a decelerating fling cannot travel farther than its initial destination.
        val base = view.scrollY
        // An amplified fling on the Redmi had not passed its original destination at 80 ms.
        // Check a second time after it has moved well past that point.
        SystemClock.sleep(80)
        view.computeScroll()
        val travel = sign * (view.scrollY - base)
        if (travel !in 1..initial + 2) failures.add("$label moved $travel, expected 1..${initial + 2}")
        SystemClock.sleep(380)
        view.computeScroll()
        val later = sign * (view.scrollY - base)
        if (later !in travel..initial + 2) failures.add("$label moved $later after 460 ms, expected $travel..${initial + 2}")
        // The finger caught a live fling. The old landing hint must disappear even if there is no drag.
        view.fling(sign * 6000)
        check(target != view.scrollY) { "$label no landing hint" }
        val now = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_CANCEL)) {
            val ev = MotionEvent.obtain(now, now, action, 100f, 160f, 0)
            try { view.dispatchTouchEvent(ev) } finally { ev.recycle() }
            if (action == MotionEvent.ACTION_DOWN && target != view.scrollY) failures.add("$label retained $target after down at ${view.scrollY}")
        }
    }
    if (failures.isNotEmpty()) {
        failures.forEach { println("FAILED: $it") }
        exitProcess(1)
    }
    println("scroll-fling-shift: repeated height adjustments preserve velocity on pages and inner boxes in both directions")
}

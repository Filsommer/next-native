// racketshop-locale-switch (C-193): a segment push pictures the page early (NNSegmentSlide.captureOld(show = false)) and
// shows that picture only right before its swap applies. A swap that falls back to a whole render (next-intl's `/en`:
// only the server places it) never shows it; before the fix the early picture still held every box that joined the
// fixed layer (NNBoxView.heldBy: drawn by the slide only), so the new page's fixed navbar and cookie banner drew nothing
// until the next navigation. A slide holds boxes only while it shows. Run by views.sh on a device or emulator.

import android.content.Context
import android.os.Looper
import dev.nextnative.app.NNScreenView
import dev.nextnative.app.NNSegmentSlide
import dev.nextnative.render.NNBoxView
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: String) { checked += 1; if (!ok) failures.add(what) }

    val host = NNScreenView(context)
    host.measure(android.view.View.MeasureSpec.makeMeasureSpec(400, android.view.View.MeasureSpec.EXACTLY),
        android.view.View.MeasureSpec.makeMeasureSpec(800, android.view.View.MeasureSpec.EXACTLY))
    host.layout(0, 0, 400, 800)
    val fixed = NNBoxView(context, false, 1f)
    host.setTree(null, fixed, null, 400, 800)
    val header = NNBoxView(context, false, 1f) // the layouts' fixed chrome, there before the picture
    fixed.addView(header)

    val early = NNSegmentSlide(host, forward = true, background = 0)
    check(early.captureOld(show = false), "the early picture is taken")
    val navbar = NNBoxView(context, false, 1f) // a whole render's new fixed box, while the early picture waits
    fixed.addView(navbar)
    check(navbar.heldBy == null, "a box that joins while the early picture is not shown draws itself (held by the slide: C-193)")
    check(header.heldBy == null, "the fixed chrome from before is never held")

    early.show()
    val pill = NNBoxView(context, false, 1f) // the swap's own fixed box, once the slide shows
    fixed.addView(pill)
    check(pill.heldBy === early, "a box that comes with the swap while the slide shows is held (drawn moving with it)")
    early.finish()
    check(pill.heldBy == null && navbar.heldBy == null, "the slide's end lets go of every box")

    println("segment slide hold: ${checked - failures.size}/$checked")
    failures.forEach { println("FAILED: $it") }
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

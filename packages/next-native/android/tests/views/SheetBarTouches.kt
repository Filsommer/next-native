// A persistent sheet (NNSheetSpec.modal false) over the app's own tab bar (modules/NNTabBarCustomizing.createBar, in the
// screen's app/NNTabBarSlot under the sheets): which of them a finger goes to. Real framework Views, laid out and touched
// without a window; run by views.sh on a device or emulator (app_process), compiled with the host checks (yoga-fixtures).
// Before native-tabbar-hook's fix: the panel at a detent reaches behind the bar (clipped there), and its scroll view took
// the bar's touches; a sheet did not move when an accessory changed the room below it (barBottom).

import android.content.Context
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import dev.nextnative.app.NNSheetLayer
import dev.nextnative.app.NNSheetView
import dev.nextnative.app.NNTabBarSlot
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNSheetSpec
import kotlin.system.exitProcess

private class Pad(context: Context, val name: String, val log: ArrayList<String>) : View(context) {
    override fun onTouchEvent(e: MotionEvent): Boolean {
        log.add(name + " " + MotionEvent.actionToString(e.actionMasked).removePrefix("ACTION_"))
        return true
    }
}

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }

    val w = 1080
    val h = 2400
    val barH = 200
    val unsafe = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
    val box = unsafe.javaClass.getMethod("allocateInstance", Class::class.java).invoke(unsafe, NNBox::class.java) as NNBox // (never read here)
    fun spec(modal: Boolean, barBottom: Int, open: Boolean = true, route: Boolean = false, dismissible: Boolean = false) =
        NNSheetSpec("s", box, route = route, open = open, dismissible = dismissible, width = w, contentHeight = 3000, surface = null,
            dark = false, snapPoints = listOf("0.2", "1"), snapPoint = 0, rem = 16f, clearsBottom = true, haptics = false, order = 1, style = 0, grabber = true,
            cornerRadius = null, z = 0, label = "drawer", modal = modal, barBottom = barBottom)

    for (modal in listOf(false, true)) {
        val log = ArrayList<String>()
        val root = FrameLayout(context)
        root.addView(Pad(context, "page", log))
        val slot = NNTabBarSlot(context)
        slot.bar = Pad(context, "bar", log).apply { layoutParams = android.view.ViewGroup.MarginLayoutParams(-1, barH) }
        root.addView(slot)
        val layer = NNSheetLayer(context)
        val content = Pad(context, "content", log).apply { minimumHeight = 3000 }
        val sheet = NNSheetView(context, layer, spec(modal, barH))
        layer.addView(sheet)
        root.addView(layer)
        fun layout() {
            root.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
            root.layout(0, 0, w, h)
        }
        sheet.update(spec(modal, barH), content)
        layout()
        sheet.showAtRest()
        sheet.requestLayout(); layout()
        fun touch(vararg ys: Float, afterDown: (() -> Unit)? = null): List<String> {
            log.clear()
            val t = SystemClock.uptimeMillis()
            for ((i, y) in ys.withIndex()) {
                val e = MotionEvent.obtain(t, t + i * 16L, if (i == 0) MotionEvent.ACTION_DOWN else MotionEvent.ACTION_MOVE, 400f, y, 0)
                root.dispatchTouchEvent(e); e.recycle()
                if (i == 0) afterDown?.invoke()
            }
            val e = MotionEvent.obtain(t, t + ys.size * 16L, MotionEvent.ACTION_UP, 400f, ys.last(), 0)
            root.dispatchTouchEvent(e); e.recycle()
            return ArrayList(log)
        }
        val m = if (modal) "modal" else "persistent"
        val onBar = touch(h - barH / 2f)
        val edge = touch(h - barH + 2f)
        val above = touch(h - barH - 40f)
        val page = touch(400f)
        if (modal) {
            // The outside tap dismisses only the top sheet. JS unmounts it during exit.
            val initial = spec(true, 0, dismissible = true)
            val top = NNSheetView(context, layer, initial)
            layer.addView(top)
            top.update(initial, View(context))
            layout()
            top.showAtRest()
            val outside = touch(400f, 401f)
            check(outside.isEmpty() && top.state == NNSheetView.State.LEAVING && sheet.isUp) { "closing tap: $outside" }
            top.vanish()
            top.getChildAt(1).translationY += 300f
            val lower = touch(h - barH - 40f)
            check(lower == listOf("content DOWN", "content UP")) { "nested: $lower" }
            check(touch(400f).isEmpty()) { "nested: reached the page" }
            top.finishAnimation()
        }
        // a finger that went down on the panel stays the sheet's over the bar
        val down = touch(h - barH - 40f, h - barH / 2f - 10f, h - barH / 2f)
        if (modal) {
            check(listOf(onBar, edge, above, page, down).all { l -> l.none { it.startsWith("bar") || it.startsWith("page") } }) { "$m: takes every touch: $onBar $edge $above $page $down" }
            for (reason in listOf(null, "escape-key", "outside-press", "swipe")) {
                sheet.update(spec(true, barH), content)
                sheet.showAtRest()
                if (reason != null) sheet.dismissByUser(reason, 0f)
                check(touch(400f).isEmpty()) { "$reason: still open in JS" }
                val held = touch(400f, 420f) { sheet.update(spec(true, barH, open = false), content) }
                check(held.isEmpty()) { "$reason: gesture already on the scrim reached the page: $held" }
                val drag = touch(400f, 450f, 510f)
                val expected = listOf("page DOWN", "page MOVE", "page MOVE", "page UP")
                check(drag == expected && sheet.state == NNSheetView.State.LEAVING) { "$reason: page drag during exit: $drag" }
                check(touch(h - barH - 40f).isEmpty()) { "$reason: leaving panel took a click or passed it through" }
                sheet.finishAnimation()
            }
            sheet.update(spec(true, barH, route = true), content)
            sheet.showAtRest()
            sheet.dismissByUser("swipe", 0f)
            check(touch(400f).isEmpty()) { "route swipe: the navigator owns the exit" }
            sheet.finishAnimation()
        } else {
            check(onBar == listOf("bar DOWN", "bar UP")) { "$m: a tap on the app's own bar: $onBar" }
            check(edge == listOf("bar DOWN", "bar UP")) { "$m: a tap at the bar's top edge: $edge" }
            check(above.none { it.startsWith("bar") || it.startsWith("page") }) { "$m: a tap on the panel right above the bar: $above" }
            check(page == listOf("page DOWN", "page UP")) { "$m: a tap on the page above the sheet: $page" }
            check(down.none { it.startsWith("bar") || it.startsWith("page") }) { "$m: a drag from the panel over the bar: $down" }
            check(sheet.clipBounds?.bottom == h - barH) { "$m: cut at the bar's top: ${sheet.clipBounds}" }
            // an accessory came above the bar: the sheet rests above both
            sheet.update(spec(false, barH + 150), content)
            check(sheet.isLayoutRequested || sheet.clipBounds?.bottom == h - barH - 150) { "$m: a new room below it lays it out again" }
            layout()
            check(sheet.clipBounds?.bottom == h - barH - 150) { "$m: rests above the accessory: ${sheet.clipBounds}" }
            val pill = touch(h - barH - 75f)
            check(pill.firstOrNull()?.startsWith("page") == true) { "$m: a tap where the accessory is, is not the sheet's: $pill" }
        }
    }
    println("views: ${checked - failures.size}/$checked")
    failures.forEach { println("FAILED: $it") }
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

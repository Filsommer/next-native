// An in-flow web island must not receive the same tap as a fixed native button above it.
import android.content.Context
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNInput
import dev.nextnative.app.NNScreen
import dev.nextnative.app.NNScreenView
import dev.nextnative.dom.NNBox
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNPaint
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.web.NNWebOverlayHost
import dev.nextnative.web.NNWebIsland
import dev.nextnative.web.NNWebIslandView
import java.io.File
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    NNYogaNative.load(1f)
    // views.sh owns and cleans this directory on the test device.
    val dir = File(System.getenv("CLASSPATH")!!.substringBefore(':')).parentFile!!
    val styles = File.createTempFile("styles", ".json", dir)
    styles.writeText("""{"v":1,"rem":16,"tags":{},"classes":{}}""")
    val bundle = NNBundle(context.assets, 1f, dir = dir, manifest = mapOf("styles" to styles.name))
    val screen = NNScreen(bundle, "/")
    val host = NNScreenView(context)
    val input = NNInput(screen)
    host.input = input
    val d = screen.document
    val web = d.createElement("nn-web", emptyMap())
    val island = NNWebIslandView(context, NNWebIsland(web, d))
    var downs = 0
    // Stand in for Chromium at the boundary where Android delivers a touch stream.
    val receiver = object : View(context) {
        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_DOWN) downs++
            return true
        }
    }
    island.addView(receiver)
    val box = NNBoxView(context, false, 1f)
    box.tag = NNBox(NNBox.Kind.WEB, web, document = d)
    box.addView(island)
    host.document.addView(box)
    val button = NNBoxView(context, false, 1f)
    button.tag = NNBox(NNBox.Kind.CONTAINER, d.createElement("button", emptyMap()), document = d)
    host.fixed.addView(button)
    val size = View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY)
    host.measure(size, size)
    host.layout(0, 0, 400, 400)
    for (view in listOf(host.document, box, island, receiver, button)) view.layout(0, 0, 400, 400)
    fun tap(native: Boolean) {
        val now = android.os.SystemClock.uptimeMillis()
        for (action in intArrayOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val ev = MotionEvent.obtain(now, now, action, 100f, 100f, 0)
            check(host.dispatchTouchEvent(ev))
            ev.recycle()
            if (action == MotionEvent.ACTION_DOWN) check(input.tracks == native)
        }
    }
    tap(true)
    check(downs == 0) { "A tap on the fixed button reached the web content below it" }
    host.fixed.removeView(button)
    tap(false)
    check(downs == 1) { "The uncovered island received $downs downs" }

    // Promoting a fixed control changes neither the winner of a tap nor which
    // sibling paints on top. At equal z the later source element wins.
    val root = NNBoxView(context, false, 1f)
    host.setTree(box, root, null, 400, 400)
    button.applyPaint(NNPaint.from(NNComputedStyle.initial.apply {
        this[NNProp.position] = NNStyleValue.Keyword("fixed")
        this[NNProp.zIndex] = NNStyleValue.Num(50.0)
    }))
    root.setBoxChildren(arrayOf(button))
    island.removeView(receiver)
    val promoted = NNWebOverlayHost(context, island, host, 30)
    promoted.addView(receiver)
    host.addWebOverlay(promoted)
    host.measure(size, size)
    host.layout(0, 0, 400, 400)
    for (view in listOf(root, button, receiver)) view.layout(0, 0, 400, 400)
    fun rankedTap(z: Int, before: Int, native: Boolean) {
        promoted.fixedZ = z
        host.fixedSourceOrder = mapOf(box.tag as NNBox to before, button.tag as NNBox to 1 - before)
        root.orderChanged()
        val previous = downs
        tap(native)
        check(downs == previous + if (native) 0 else 1) { "Wrong touch owner at z=$z after $before fixed nodes" }
    }
    rankedTap(30, 0, true)
    rankedTap(50, 0, true)
    rankedTap(50, 1, false)
    rankedTap(70, 0, false)
    // Two web controls mounted at equal z in the reverse of their source order.
    val web2 = d.createElement("nn-web", emptyMap())
    val other = NNWebIslandView(context, NNWebIsland(web2, d))
    val otherBox = NNBoxView(context, false, 1f)
    otherBox.tag = NNBox(NNBox.Kind.WEB, web2, document = d)
    otherBox.addView(other)
    val second = NNWebOverlayHost(context, other, host, 70)
    host.addWebOverlay(second)
    val firstBox = box.tag as NNBox
    val secondBox = otherBox.tag as NNBox
    fun front() = root.getChildAt(root.getChildDrawingOrder(root.childCount - 1))
    val order = d.positioning
    order.begin()
    order.addWeb(secondBox)
    order.addWeb(firstBox)
    val previousOrder = order.fixedSourceOrder()
    host.fixedSourceOrder = previousOrder
    check(front() === promoted)
    order.begin()
    order.addWeb(firstBox)
    order.addWeb(secondBox)
    check(previousOrder?.get(secondBox) == 0) { "A later DOM pass modified the mounted order" }
    host.fixedSourceOrder = order.fixedSourceOrder()
    check(front() === second)
    order.begin()
    check(order.fixedSourceOrder() == null)
    host.removeWebOverlay(second)
    root.setBoxChildren(emptyArray())
    check(promoted.parent === root)
    rankedTap(30, 0, false)
    // A promoted control is hit directly. In-flow content keeps the original
    // native scroll chain, including a cancel when the scroll view intercepts.
    promoted.port = android.graphics.Rect(0, 0, 400, 180)
    promoted.rects = listOf(floatArrayOf(0f, 0f, 40f, 40f))
    check(promoted.takes(10f, 10f))
    check(!promoted.takes(300f, 155f))
    check(!promoted.takes(300f, 300f))
    val beforeFlow = downs
    val start = android.os.SystemClock.uptimeMillis()
    for (action in intArrayOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_CANCEL)) {
        val ev = MotionEvent.obtain(start, start, action, 300f, 155f, 0)
        check(promoted.dispatchInFlow(ev))
        ev.recycle()
    }
    check(downs == beforeFlow + 1)
    host.removeWebOverlay(promoted)
    check(promoted.parent == null)
    println("Web island touches: in flow and promoted, native and web, ties and removal")
    exitProcess(0)
}

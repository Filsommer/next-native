// dnd-animate-and-drop fix: a held Reorder row stays under the finger when its
// lift's `z-index: 1` re-hosts it (dom/NNStacking paints it in an ancestor's view, its frame offset by the list's place
// there). NNBoxView.setFrame took that frame jump for a layout move and moved the drag the other way: the lifted row was
// drawn the list's top above the finger (the user's Redmi, Go's Showcase "Drag to reorder"). A re-order under the finger
// (the row's layout moves) still moves the drag's origin. Real Views, a real NNDocument and NNMounter; run by views.sh.

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDragDrawn
import dev.nextnative.dom.NNDragTouches
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNMounter
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checked = 0
private fun check(ok: Boolean, what: String) { checked += 1; if (!ok) failures.add(what) }

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val main = Handler(Looper.getMainLooper())
    val page = FrameLayout(context)
    val density = context.resources.displayMetrics.density // (NNBoxView.setFrame divides by the device's)
    NNYogaNative.load(density)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]]}}""".toByteArray())
    fun n(v: Double) = NNValue.Number(v)
    fun style(vararg kv: Pair<String, Any>) = "style" to NNValue.Obj(kv.associate { (k, v) -> k to (if (v is String) NNValue.Str(v) else n((v as Number).toDouble())) })
    /** The shim's props of a Reorder.Item's motion value y (NNDragTouches.kt's host test's). */
    val drag = mapOf(
        "\$drag" to NNValue.Obj(mapOf("a" to NNValue.Str("y"), "x" to n(1.0), "y" to n(2.0), "vx" to n(0.0), "vy" to n(0.0), "t" to NNValue.Obj(mapOf("m" to n(0.0), "tc" to n(100.0))))),
        "\$mv" to NNValue.Obj(mapOf("y" to NNValue.Arr(listOf(n(0.0), n(2.0), NNValue.Arr(emptyList()))))))
    lateinit var doc: NNDocument
    lateinit var list: NNElement
    val rows = java.util.concurrent.CopyOnWriteArrayList<NNElement>()
    val mounter = NNMounter(context, density)
    NNCore.post {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", density), NNStyleEnv(dark = false, width = 400.0, height = 800.0)).also { doc = it }
        d.schedule = { r -> NNCore.post(r) }
        d.scheduleAfter = { ms, r -> NNCore.postDelayed(r, ms) }
        d.onTransaction = { t -> main.post {
            mounter.apply(t)
            t.root?.let { mounter.viewFor(it) }?.let { if (it.parent == null) page.addView(it) }
        } }
        fun el(props: Map<String, NNValue>, kids: List<NNElement> = emptyList(), tag: String = "div"): NNElement {
            val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
        }
        for (i in 0 until 4) rows.add(el(if (i == 0) drag + style("height" to 60, "position" to "relative") else mapOf(style("height" to 60))))
        list = el(mapOf(style("display" to "flex", "flexDirection" to "column")), rows)
        d.setRoot(el(emptyMap(), listOf(el(emptyMap(), listOf(el(mapOf(style("height" to 280))), list), tag = "body")), tag = "html"))
        d.flush()
    }
    fun done() {
        println("drag rehost: ${checked - failures.size}/$checked")
        failures.forEach { println("FAILED: $it") }
        exitProcess(if (failures.isEmpty()) 0 else 1)
    }
    main.postDelayed({ failures.add("timed out"); done() }, 30_000)
    fun view() = rows.getOrNull(0)?.box?.view as? NNBoxView
    /** The drag's y drawn over the CSS (CSS px). */
    fun drawn(): Float? = view()?.dragDrawn?.let { d -> d.samples[(d.count - 1) * NNDragDrawn.STRIDE + 3] }
    /** Where the row is drawn in the page (CSS px): its view's place in the page's coordinates plus the drag's y. */
    fun drawnTop(): Double {
        var y = 0.0; var v: android.view.View? = view()
        while (v != null && v !== page) { y += v.top; v = v.parent as? android.view.View }
        return y / density + (drawn() ?: 0f)
    }
    fun until(what: () -> Boolean, then: () -> Unit, tries: Int = 300) {
        if (what()) then() else if (tries == 0) { check(false, "the harness: timed out waiting"); done() } else main.postDelayed({ until(what, then, tries - 1) }, 10)
    }
    var t = 1000.0
    fun reorder() { // the group re-renders in a new order under the resting finger: row 0 after row 1 (layout: 60 down)
        val before = drawnTop()
        val top = view()!!.top
        NNCore.post { doc.insert(rows[0], list, rows[2]); doc.flush() }
        until({ view()!!.top != top }, {
            check(abs((drawn() ?: 0f) - 0f) < 0.5f, "re-ordered one row down (layout +60): the drag's y moves the other way, 60 - 60 = ${drawn()}")
            check(abs(drawnTop() - before) < 0.5, "re-ordered: still drawn under the finger (${drawnTop()}, was $before)")
            NNDragTouches.up(40.0, 360.0, t + 2000, true)
            done()
        })
    }
    fun lifted() { // the lift's z-index re-hosts the row in the root's view
        val parent = view()!!.parent
        val before = drawnTop()
        NNCore.post { doc.setProps(rows[0], mapOf(style("height" to 60, "position" to "relative", "zIndex" to 1))); doc.flush() }
        until({ view()!!.parent !== parent }, {
            check(abs((drawn() ?: 0f) - 60f) < 0.5f, "re-hosted by its z-index: the drag's y stays 60, not the list's top less (${drawn()})")
            check(abs(drawnTop() - before) < 0.5, "re-hosted: drawn where it was, under the finger (${drawnTop()}, was $before)")
            reorder()
        })
    }
    until({ view()?.isLaidOut == true && view()?.dragSpec != null }, {
        check(abs(drawnTop() - 280.0) < 0.5, "the harness: row 0 below the 280 header (${drawnTop()})")
        t = 1000.0
        NNDragTouches.down(null, 40.0, 300.0, t)
        NNDragTouches.control(view(), "start")
        for (i in 1..3) NNDragTouches.move(40.0, 300.0 + 20 * i, t + 32 * i)
        check(abs((drawn() ?: 0f) - 60f) < 0.5f, "the harness: dragged 60 down (${drawn()})")
        lifted()
    })
    Looper.loop()
}

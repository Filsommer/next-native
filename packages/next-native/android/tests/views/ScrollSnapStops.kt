// Where a snap container with `scroll-snap-stop: always` rests (render/NNSnapScroller on a real scroll view, a real
// NNDocument and NNMounter): an arrow or page key and scrollBy are held by the next stop, scrollTo and Home / End pass
// over them, as Chrome 158 (a 600 px box, ten 200 px children: Space 200, scrollTo(600) 600). transitions-gaps fix: a key
// went to 600. Main's scroll lands at once here (no frames are drawn). Run by views.sh.

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.dom.NNBox
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNMounter
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val main = Handler(Looper.getMainLooper())
    val page = FrameLayout(context)
    val failures = ArrayList<String>(); var ran = 0
    fun done() {
        println("scroll snap stops: ${ran - failures.size}/$ran")
        failures.forEach { println("FAILED: $it") }
        exitProcess(if (failures.isEmpty() && ran > 0) 0 else 1)
    }
    main.postDelayed({ ran++; failures.add("timed out"); done() }, 60_000)
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [],
     "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]]},
     "classes": {"box": [[1, "", {"height": 600, "overflowY": "auto", "scrollSnapType": "y mandatory"}]],
       "row": [[2, "", {"height": 200, "scrollSnapAlign": "start", "scrollSnapStop": "always"}]]}}""".toByteArray())
    val mounter = NNMounter(context, 1f)
    lateinit var doc: NNDocument
    lateinit var box: NNElement
    NNCore.post {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 800.0)).also { doc = it }
        d.schedule = { r -> NNCore.post(r) }
        d.onTransaction = { t -> main.post { mounter.apply(t); t.root?.let { mounter.viewFor(it) }?.let { if (it.parent == null) page.addView(it) } } }
        d.delegate = object : NNDocumentDelegate { // NNScreen.scroll's, landed at once
            override fun scroll(document: NNDocument, box: NNBox?, x: Float?, y: Float?, smooth: Boolean, by: Boolean) {
                main.post { box?.view?.scrollContentTo(x?.let { Math.round(it) }, y?.let { Math.round(it) }, false, by) }
            }
        }
        fun el(tag: String, cls: String, kids: List<NNElement> = emptyList()): NNElement {
            val e = d.createElement(tag, mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e }
        box = el("div", "box", List(10) { el("div", "row") })
        d.setRoot(el("html", "", listOf(el("body", "", listOf(box)))))
        d.flush()
    }
    class Case(val what: String, val from: Int, val want: Int, val key: String?, val to: Int = 0, val by: Boolean = false)
    val cases = listOf(
        Case("PageDown (Space) from 0", 0, 200, "PageDown"), Case("PageUp (Shift-Space) from 1400", 1400, 1200, "PageUp"),
        Case("End from 0", 0, 1400, "End"), Case("Home from 1400", 1400, 0, "Home"),
        Case("scrollTo 600 from 0", 0, 600, null, 600), Case("scrollBy 600 from 0", 0, 200, null, 600, true))
    fun run(i: Int) {
        val c = cases.getOrNull(i) ?: return done()
        val v = box.box!!.view!!
        v.scrollContentTo(null, c.from)
        val start = v.contentScrollY
        NNCore.post {
            doc.setScrollOffset(box.box!!, null, c.from.toFloat())
            if (c.key != null) NNFormsBridge.keyScroll(c.key, box, doc) else doc.delegate!!.scroll(doc, box.box, null, c.to.toFloat(), false, c.by)
            main.post { // (after the scroll posted above)
                ran++
                if (start != c.from || v.contentScrollY != c.want) failures.add("${c.what}: started at $start, rests at ${v.contentScrollY} (want ${c.want})")
                run(i + 1)
            }
        }
    }
    fun mounted() {
        val v = if (page.childCount > 0) box.box?.view else null
        if (v == null) { main.postDelayed({ mounted() }, 10); return }
        page.measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY))
        page.layout(0, 0, 400, 800)
        run(0)
    }
    main.post { mounted() }
    Looper.loop()
}

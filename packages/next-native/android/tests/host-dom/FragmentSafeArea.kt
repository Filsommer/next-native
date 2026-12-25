// fragment-safe-area: on a viewport-fit=cover page (env(safe-area-inset-top) 30, the Redmi's status bar) a fragment's
// target (NNFormsBridge.scrollToFragment -> scrollIntoView) lands below the status bar, as scroll-padding-top `auto`
// (the UA's) is the top safe area (NNFormsBridge.pagePaddingTop); its scroll-margin-top adds; an author's
// scroll-padding-top (0, a length, a percentage) replaces it; without a safe area (not cover: the viewport starts below
// the bars) `auto` is 0. MAIN: 1000 (behind the status bar; universal-links-phones a2/a3). The twin of the DOM suite's
// fragment-safe-area block. Usage: java … FragmentSafeAreaKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    var failures = 0; var ran = 0
    fun check(ok: Boolean, what: String) { ran++; if (!ok) { failures++; println("FAIL fragment-safe-area: $what") } }
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [],
     "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]]},
     "classes": {}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
    d.env = d.env.copy(safeArea = listOf(30.0, 0.0, 24.0, 0.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun style(vararg kv: Pair<String, NNValue>) = NNValue.Obj(mapOf(*kv))
    fun blk(h: Double, id: String) = d.createElement("div", mapOf("id" to NNValue.Str(id), "style" to style("height" to NNValue.Number(h))))
    val target = blk(40.0, "t")
    val body = d.createElement("body", emptyMap())
    for (k in listOf(blk(1000.0, "a"), target, blk(2000.0, "b"))) d.append(k, body)
    val html = d.createElement("html", emptyMap()); d.append(body, html)
    d.setRoot(html); flush()
    var told: Float? = null
    d.delegate = object : NNDocumentDelegate {
        override fun scroll(document: NNDocument, box: NNBox?, x: Float?, y: Float?, smooth: Boolean, by: Boolean) { if (box == null) told = y }
    }
    /** The page offset the fragment's scroll asks for, from the page's top. */
    fun fragment(): Float? { d.scrollPageTo(0f); flush(); told = null; NNFormsBridge.scrollToFragment(d, "t"); return told }
    fun near(v: Float?, want: Double) = v != null && Math.abs(v - want) < 0.5
    fragment().let { check(near(it, 970.0), "cover page, the target below the 30 px status bar: $it (970; MAIN 1000)") }
    d.setProps(target, mapOf("style" to style("height" to NNValue.Number(40.0), "scrollMarginTop" to NNValue.Number(10.0)))); flush()
    fragment().let { check(near(it, 960.0), "and its scroll-margin-top 10: $it (960)") }
    d.setProps(html, mapOf("style" to style("scrollPaddingTop" to NNValue.Number(0.0)))); flush()
    fragment().let { check(near(it, 990.0), "the root's scroll-padding-top 0 (the author's): $it (990)") }
    d.setProps(html, mapOf("style" to style("scrollPaddingTop" to NNValue.Number(100.0)))); flush()
    fragment().let { check(near(it, 890.0), "scroll-padding-top 100: $it (890)") }
    d.setProps(html, mapOf("style" to style("scrollPaddingTop" to NNValue.Str("10%")))); flush()
    fragment().let { check(near(it, 910.0), "scroll-padding-top 10% of 800: $it (910)") }
    d.setProps(html, mapOf("style" to style())); d.env = d.env.copy(safeArea = listOf(0.0, 0.0, 0.0, 0.0)); flush()
    fragment().let { check(near(it, 990.0), "no safe area in env, auto: $it (990: its margin only)") }
    if (failures > 0) exitProcess(1)
    println("fragment-safe-area: ok ($ran checks)")
}

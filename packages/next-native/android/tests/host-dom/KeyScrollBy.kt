// A key's scroll says whether it has a direction (NNFormsBridge.keyScroll): an arrow, Space, a page key do (`by`: main's
// NNSnapScroller then holds it at `scroll-snap-stop: always`, as Chrome 158), Home / End go to a place. In an overflow
// box and on the page. transitions-gaps fix: without it Space passed over the stops. The rest on real Views:
// views/ScrollSnapStops.kt. Usage: java … KeyScrollByKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.dom.NNBox
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    var failures = 0; var ran = 0
    fun check(ok: Boolean, what: String) { ran++; if (!ok) { failures++; println("FAIL key scroll by: $what") } }
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [],
     "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]]},
     "classes": {"box": [[1, "", {"height": 600, "overflowY": "auto"}]], "row": [[2, "", {"height": 200}]], "tall": [[3, "", {"height": 4000}]]}}""".toByteArray())
    /** A fresh document, the key pressed with the box (or a div of a long page) focused: what main was told. */
    fun press(key: String, page: Boolean, from: Float): String {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun el(tag: String, cls: String, kids: List<NNElement> = emptyList()): NNElement {
            val e = d.createElement(tag, mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e }
        val target = if (page) el("div", "tall") else el("div", "box", List(10) { el("div", "row") })
        d.setRoot(el("html", "", listOf(el("body", "", listOf(target)))))
        d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
        if (page) d.scrollPageTo(from) else d.setScrollOffset(target.box!!, null, from)
        var told = "nothing"
        d.delegate = object : NNDocumentDelegate {
            override fun scroll(document: NNDocument, box: NNBox?, x: Float?, y: Float?, smooth: Boolean, by: Boolean) {
                told = "${if (box == null) "page" else "box"} ${if (by) "by" else "to"}"
            }
        }
        NNFormsBridge.keyScroll(key, target, d)
        return told
    }
    for (page in listOf(false, true)) for (key in listOf("ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End")) {
        val want = "${if (page) "page" else "box"} ${if (key == "Home" || key == "End") "to" else "by"}"
        val got = press(key, page, 400f)
        check(got == want, "$key: $got (want $want)")
    }
    if (failures > 0) exitProcess(1)
    println("key scroll by: ok ($ran checks)")
}

// vela-eap-scroll-keyboard (the DOM suite's block of the same name): which
// boxes are the page's edge for the bars' bands (NNPageBands), and which pages end in the navigation bar's band alone.
// Usage: java … PageBandsKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNPageBands
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    var ran = 0
    fun check(ok: Boolean, what: String) { ran++; if (!ok) { failures++; println("FAIL vela-eap-scroll-keyboard: $what") } }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [],
     "tags": {"*": [[0, "", {"boxSizing": "border-box", "margin": 0, "padding": 0}]], "html": [[1, "", {"display": "block"}]],
       "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]], "button": [[1, "", {"display": "block"}]]},
     "classes": {"grey": [[10, "", {"backgroundColor": "#f5f5f5", "minHeight": "100dvh"}]], "blue": [[11, "", {"backgroundColor": "#0000ff"}]],
       "h60": [[12, "", {"height": 60}]], "h4": [[13, "", {"height": 4}]], "rest": [[14, "", {"height": 714}]],
       "round": [[15, "", {"borderTopLeftRadius": 20, "borderTopRightRadius": 20, "borderBottomLeftRadius": 20, "borderBottomRightRadius": 20}]],
       "rel": [[16, "", {"position": "relative", "overflowX": "hidden", "overflowY": "hidden"}]],
       "fill": [[17, "", {"position": "absolute", "top": 0, "right": 0, "bottom": 0, "left": 0, "overflowX": "hidden", "overflowY": "hidden", "zIndex": -1}]],
       "blob": [[18, "", {"position": "absolute", "left": 201, "top": 500, "width": 400, "height": 600, "backgroundColor": "#ff8040"}]],
       "pad": [[19, "", {"backgroundColor": "#f5f5f5", "paddingBottom": 12}]], "h750": [[20, "", {"height": 750}]], "h770": [[21, "", {"height": 770}]],
       "h20": [[22, "", {"height": 20}]], "fix": [[23, "", {"position": "fixed", "left": 0, "right": 0, "bottom": 0, "height": 56}]]}}""".toByteArray())
    NNYogaNative.load(3f)
    fun page(build: ((String, Array<out NNElement>, String) -> NNElement) -> NNElement): NNDocument {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 778.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        val el = { cls: String, kids: Array<out NNElement>, tag: String ->
            val e = d.createElement(tag, mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); e }
        d.setRoot(el("", arrayOf(el("", arrayOf(build(el)), "body")), "html"))
        d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
        return d
    }
    fun spec(d: NNDocument): String = NNPageBands.of(d).let { b ->
        fun l(x: List<dev.nextnative.dom.NNBandLayer>) = x.joinToString("+") { if (it.all) "all" else Integer.toHexString(it.color) }
        "${b?.let { l(it.top) }}|${b?.let { l(it.bottom) }}" }
    fun same(d: NNDocument, want: String, what: String) = spec(d).let { check(it == want, "$what: $it (want $want)") }
    val none = emptyArray<NNElement>()
    same(page { el -> el("grey", none, "div") }, "fff5f5f5|fff5f5f5", "a min-h-dvh root's color, both bands")
    same(page { el -> el("h750", arrayOf(el("grey pad", arrayOf(el("h750", none, "div"), el("h60", none, "div")), "div")), "div") }, "fff5f5f5|fff5f5f5", "content taller than its fixed-height parent")
    same(page { el -> el("", none, "div") }, "null|null", "no color: the canvas's")
    same(page { el -> el("grey", arrayOf(el("blue h60", none, "div"), el("rest", none, "div"), el("blue h4", none, "div")), "div") },
        "ff0000ff|fff5f5f5", "a 60 px header's color, not a 4 px bar's")
    same(page { el -> el("grey", arrayOf(el("blue round h60", none, "div")), "div") }, "fff5f5f5|fff5f5f5", "a rounded card is not the edge")
    same(page { el -> el("grey rel", arrayOf(el("fill", arrayOf(el("blob", none, "div")), "div")), "div") }, "fff5f5f5+all|fff5f5f5+all", "an absolute backdrop of blobs")
    same(page { el -> el("grey rel", arrayOf(el("fill", arrayOf(el("h60", none, "button")), "div")), "div") }, "fff5f5f5|fff5f5f5", "an absolute layer with a control")
    fun rests(want: Boolean, what: String, build: ((String, Array<out NNElement>, String) -> NNElement) -> NNElement) {
        val d = page(build)
        check(NNPageBands.restsBelow(d) == want, "$what (content ${d.contentHeight}): ${!want} (want $want)")
    }
    rests(true, "782 in 778, the last 12 a padding") { el -> el("pad", arrayOf(el("h750", none, "div"), el("h20", none, "button")), "div") }
    rests(false, "a control at 770 to 790") { el -> el("pad", arrayOf(el("h770", none, "div"), el("h20", none, "button")), "div") }
    rests(false, "a page that fits") { el -> el("pad", arrayOf(el("h750", none, "div")), "div") }
    rests(false, "a fixed bottom bar") { el -> el("pad", arrayOf(el("h770", none, "div"), el("fix", none, "div")), "div") }
    // what of the page is in the navigation bar's band (24 high) and in view there, and the scroll range: an infinite list's
    // empty sentinel below a 100dvh screen is in view (IntersectionObserver: web/observers.js), or it never would be
    fun below(want: Float, range: Float, bar: Double, what: String, build: ((String, Array<out NNElement>, String) -> NNElement) -> NNElement) {
        val d = page(build); d.topLayer.bleed = listOf(54.0, 0.0, bar, 0.0)
        val got = NNPageBands.below(d) to NNPageBands.scrollRange(d)
        check(got == want to range, "$what (content ${d.contentHeight}, bar $bar): below, range $got (want ${want to range})")
    }
    val sentinel = { el: (String, Array<out NNElement>, String) -> NNElement -> el("", arrayOf(el("grey", none, "div"), el("pad", none, "div"), el("h4", none, "div")), "div") }
    below(16f, 0f, 24.0, "an empty sentinel under a 100dvh screen", sentinel)
    below(0f, 16f, 12.0, "more than the bar's height: scrolls", sentinel)
    below(0f, 16f, 0.0, "cover or no bar: scrolls", sentinel)
    below(0f, 24f, 24.0, "a control at 770 to 790: scrolls") { el -> el("pad", arrayOf(el("h770", none, "div"), el("h20", none, "button")), "div") }
    if (failures > 0) exitProcess(1)
    println("vela-eap-scroll-keyboard: ok ($ran checks)")
}

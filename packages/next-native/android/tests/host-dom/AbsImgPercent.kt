// vela-copy-both-platforms: Vela's landing hero overlay, `<img class="absolute size-full max-w-none object-cover">` in
// an `absolute inset-0 overflow-hidden` layer of a `relative flex flex-col items-start p-8 min-h-[…]` section, is the
// layer's size in Chrome 157 (427 × 856 on a Pixel 9 Pro); Android laid it out at 1284 × 856 (its height × the file's
// 1.5 ratio), so the overlay's left third covered the photo. Each case: an absolute <img> at width / height 100 %,
// `max-width: none`, of a 60 × 40 file, in a 300 × 200 containing block (iOS's twin: the DOM suite's block).
// Usage: java … AbsImgPercentKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block", "marginTop": 0, "marginLeft": 0}]], "div": [[2, "", {"display": "block"}]],
        "img": [[3, "", {"display": "block", "maxWidth": "100%", "height": "auto"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    val headers = ArrayList<Pair<NNBox, String>>()
    d.loadImage = { box, source -> headers.add(box to source) }
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun st(vararg p: Pair<String, NNValue>) = NNValue.Obj(mapOf(*p))
    fun el(tag: String, style: NNValue.Obj, vararg kids: NNElement, props: Map<String, NNValue> = emptyMap()) =
        d.createElement(tag, mapOf("style" to style) + props).also { e -> for (k in kids) d.append(k, e) }
    fun img() = el("img", st("position" to s("absolute"), "width" to s("100%"), "height" to s("100%"), "maxWidth" to s("none")),
        props = mapOf("src" to s("file:///nn-pcbp-60x40.png")))
    val inset = arrayOf("position" to s("absolute"), "top" to n(0.0), "right" to n(0.0), "bottom" to n(0.0), "left" to n(0.0), "overflow" to s("hidden"))
    val rel = st("position" to s("relative"), "width" to n(300.0), "height" to n(200.0))
    val sect = arrayOf("position" to s("relative"), "display" to s("flex"), "flexDirection" to s("column"), "alignItems" to s("flex-start"),
        "padding" to n(32.0), "minHeight" to n(200.0), "width" to n(300.0), "overflow" to s("clip"))
    val cases = listOf("inset-layer", "direct", "sized-layer", "flex-col-minh", "block-minh", "flex-col-h", "flex-col-stretch", "flex-row-minh").associateWith { img() }
    val body = el("body", st(),
        el("div", rel, el("div", st(*inset), cases.getValue("inset-layer"))),
        el("div", rel, cases.getValue("direct")),
        el("div", rel, el("div", st("position" to s("absolute"), "top" to n(0.0), "left" to n(0.0), "width" to n(300.0), "height" to n(200.0)), cases.getValue("sized-layer"))),
        el("div", st(*sect), el("div", st(*inset), cases.getValue("flex-col-minh"))),
        el("div", st(*sect, "display" to s("block")), el("div", st(*inset), cases.getValue("block-minh"))),
        el("div", st(*sect, "minHeight" to s("auto"), "height" to n(200.0)), el("div", st(*inset), cases.getValue("flex-col-h"))),
        el("div", st(*sect, "alignItems" to s("stretch")), el("div", st(*inset), cases.getValue("flex-col-stretch"))),
        el("div", st(*sect, "flexDirection" to s("row")), el("div", st(*inset), cases.getValue("flex-row-minh"))))
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); d.flush()
    for ((box, source) in headers) d.imageLoaded(box, source, 60f, 40f, null)
    d.flush()
    fun size(e: NNElement) = e.box!!.layoutFrame.let { listOf(it[2], it[3]) }
    var fails = 0
    // its layer's padding box: 300 × 200, the sections' 364 × 264 (content-box, padding 32)
    for ((name, e) in cases) {
        val want = if (name.startsWith("flex") || name.startsWith("block")) listOf(364f, 264f) else listOf(300f, 200f)
        if (size(e) != want || size(e.parent!!) != want) { fails++; println("FAIL vela-copy-both-platforms: absolute img 100 % × 100 %, max-width none, of a 60 × 40 file ($name): ${size(e)}, layer ${size(e.parent!!)}, wanted $want (Chrome 157)") }
    }
    println("vela-copy-both-platforms abs img: ${cases.size - fails}/${cases.size} passed " + cases.map { (k, e) -> "$k ${size(e)}" })
    exitProcess(if (fails == 0) 0 else 1)
}

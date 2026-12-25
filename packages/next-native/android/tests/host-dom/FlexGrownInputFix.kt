// flex-grown-input-height-fix (the skeptic's must-fix 2 and 3, Android's twin of the DOM suite's block): in an auto-height
// flex column, a `flex-1 w-[80px] h-[100px]` <img> of a 40 × 30 file without size attributes is 80 × 60 once its header
// is read (Chrome 157: the ratio at the definite width, Flexbox §9.2.3 B; iOS stayed 80 × 0), a `flex-1 h-[100px]`
// <canvas> keeps its CSS height (no natural size natively, LIMITS; the merge made it 0), an absolute `flex-1 h-[22px]`
// child over 32 px of content keeps 22 (flex does not apply out of flow, §4.1; the merge made it 32).
// Usage: java … FlexGrownInputFixKt (yoga-fixtures/run.sh compiles and runs it)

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
        "img": [[3, "", {"display": "inline-block"}]], "canvas": [[4, "", {"display": "inline"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    val headers = ArrayList<Pair<NNBox, String>>()
    d.loadImage = { box, source -> headers.add(box to source) } // NNScreen: NNImages.header off nn-core, then imageLoaded
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun st(vararg p: Pair<String, NNValue>) = NNValue.Obj(mapOf(*p))
    val flex1 = arrayOf("flexGrow" to n(1.0), "flexShrink" to n(1.0), "flexBasis" to s("0%"))
    val column = arrayOf("display" to s("flex"), "flexDirection" to s("column"))
    fun el(tag: String, style: NNValue.Obj, vararg kids: NNElement, props: Map<String, NNValue> = emptyMap()) =
        d.createElement(tag, mapOf("style" to style) + props).also { e -> for (k in kids) d.append(k, e) }
    val img = el("img", st(*flex1, "width" to n(80.0), "height" to n(100.0)), props = mapOf("src" to s("file:///nn-fgih-40x30.png")))
    val canvas = el("canvas", st(*flex1, "height" to n(100.0)), props = mapOf("width" to n(200.0), "height" to n(100.0)))
    val abs = el("div", st(*flex1, "position" to s("absolute"), "top" to n(0.0), "left" to n(0.0), "width" to n(50.0), "height" to n(22.0)),
        el("div", st("height" to n(32.0))))
    val half = el("div", st("flexBasis" to s("50%")), el("div", st("height" to n(16.0))))
    val offsets = mutableListOf<Triple<String, NNElement, Float>>()
    fun columnCase(name: String, expected: Float, vararg style: Pair<String, NNValue>, content: Double = 60.0, fixedSibling: Boolean = false): NNElement {
        val item = el("div", st("flexBasis" to s("50%"), *style), el("div", st("height" to n(content))))
        val next = el("div", if (fixedSibling) st("height" to n(50.0), "flexShrink" to n(0.0)) else st("height" to n(10.0)))
        offsets.add(Triple(name, next, expected))
        return el("div", st(*column, "height" to n(80.0)), item, next)
    }
    val body = el("body", st(),
        columnCase("auto minimum", 60f),
        columnCase("zero minimum", 40f, "minHeight" to n(0.0)),
        columnCase("scroll container", 40f, "overflow" to s("hidden")),
        columnCase("specified height", 48f, "height" to n(48.0)),
        columnCase("maximum height", 50f, "maxHeight" to n(50.0)),
        columnCase("percentage height", 48f, "height" to s("60%")),
        columnCase("percentage maximum", 50f, "maxHeight" to s("62.5%")),
        columnCase("clip", 60f, "overflow" to s("clip")),
        columnCase("content box", 65f, "paddingTop" to n(5.0), "boxSizing" to s("content-box")),
        columnCase("shrink above minimum", 30f, content = 16.0, fixedSibling = true),
        el("div", st(*column, "height" to n(80.0)), half),
        el("div", st(*column, "alignItems" to s("flex-start")), img),
        el("div", st(*column), canvas),
        el("div", st(*column, "position" to s("relative")), el("div", st("height" to n(40.0))), abs))
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); d.flush()
    for ((box, source) in headers) d.imageLoaded(box, source, 40f, 30f, null)
    d.flush()
    fun size(e: NNElement) = e.box!!.layoutFrame.let { listOf(it[2], it[3]) }
    var fails = 0
    fun check(ok: Boolean, msg: String) { if (!ok) { fails++; println("FAIL $msg") } }
    check(headers.size == 1, "flex-grown-input-height-fix: the picture's header read (${headers.size} requests)")
    check(Math.abs(size(img)[0] - 80f) < 0.01f && Math.abs(size(img)[1] - 60f) < 0.6f, "flex-grown-input-height-fix: flex-1 w-[80px] h-[100px] img of a 40 × 30 file: ${size(img)}, wanted 80 × 60 (Chrome 157)")
    check(Math.abs(size(canvas)[1] - 100f) < 0.01f, "flex-grown-input-height-fix: flex-1 h-[100px] canvas: ${size(canvas)}, wanted height 100")
    check(size(abs) == listOf(50f, 22f), "flex-grown-input-height-fix: absolute flex-1 h-[22px] over 32 px: ${size(abs)}, wanted 50 × 22 (Chrome)")
    check(size(half)[1] == 40f, "50% basis in an 80px column: ${size(half)}, wanted height 40")
    for ((name, next, expected) in offsets) {
        val y = next.box!!.layoutFrame[1]
        check(y == expected, "50% basis ($name): sibling at $y, wanted $expected")
    }
    val total = 5 + offsets.size
    println("flex-grown-input-height-fix: ${total - fails}/$total passed")
    exitProcess(if (fails == 0) 0 else 1)
}

// wpt-ext4-sizing: intrinsic sizing and replaced items, the Kotlin twin of the DOM suite's `e4s` block (Chrome 158's
// numbers:). Without text (the host JVM has no android.graphics text): (a)
// grid `normal` on a picture is start, `stretch` fills; (b) a picture stretched in a `height: 50%` row of 50 px takes its
// width from that height; (c) its automatic minimum through `height: 60px; max-height: 30px`; (e) flex-shrink factors
// summing below 1; (f) an absolute (content-sized) flex row over (floats need the typefaces the host lacks: the DOM suite has the float) a `flex: 0 1 100px` item with 200 px of content; (g) `min-height:
// min-content` on an svg `width="0" height="100"` (its measure); (h) a `w-min` box over an `aspect-square h-full` chain; (j) an
// explicit `align-self: normal` is stretch under `align-items: center`; (k) a picture's automatic minimum through its
// preferred aspect-ratio, not its natural one; (l) absolute boxes against a grid: its grid area, from their static x;
// (m) the height a ratio box has before the layout (NNIntrinsic.ratioGivenHeight, cases/ratio-clamped.html: null where the
// width is clamped by a percentage or the box flexed or stretched) and a picture stretched in an `h-full` row under one.
// Usage: java … Ext4SizingKt (yoga-fixtures/run.sh compiles and runs it)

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
        "img": [[3, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
    d.schedule = { }
    val headers = ArrayList<Pair<NNBox, String>>()
    d.loadImage = { box, source -> headers.add(box to source) }
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun st(vararg p: Pair<String, NNValue>) = NNValue.Obj(mapOf(*p))
    fun el(tag: String, style: NNValue.Obj, vararg kids: NNElement, props: Map<String, NNValue> = emptyMap()) =
        d.createElement(tag, mapOf("style" to style) + props).also { e -> for (k in kids) d.append(k, e) }
    fun div(style: NNValue.Obj, vararg kids: NNElement) = el("div", style, *kids)
    fun img(vararg p: Pair<String, NNValue>) = el("img", st(*p), props = mapOf("src" to s("file:///nn-e4s-40x40.png")))
    val a1 = img("alignSelf" to s("normal"), "justifySelf" to s("normal"))
    val a2 = img("alignSelf" to s("stretch"), "justifySelf" to s("stretch"))
    val b1 = img()
    val c1 = img("height" to n(60.0), "maxHeight" to n(30.0))
    val e1 = div(st("flexShrink" to n(0.9), "width" to n(550.0), "height" to n(10.0)))
    val e2 = div(st("flexShrink" to n(0.25), "width" to n(75.0), "height" to n(10.0)))
    val e3 = div(st("flexShrink" to n(0.25), "width" to n(75.0), "height" to n(10.0)))
    val f1 = div(st("display" to s("flex"), "position" to s("absolute"), "top" to n(0.0), "left" to n(0.0), "height" to n(20.0)),
        div(st("flex" to s("0 1 100px"), "minWidth" to n(0.0)), div(st("width" to n(200.0)))))
    val g1 = el("svg", st("display" to s("block"), "width" to n(100.0), "height" to n(10.0), "minHeight" to s("min-content")),
        props = mapOf("width" to n(0.0), "height" to n(100.0)))
    val h1 = div(st("width" to s("min-content"), "height" to n(100.0)), div(st("height" to s("100%")), div(st("aspectRatio" to s("1/1"), "height" to s("100%")))))
    val j1 = div(st("alignSelf" to s("normal"), "width" to n(20.0)))
    // (k) a 20 × 50 picture's automatic minimum through its preferred `aspect-ratio: 1/1` from `height: 50px` (WPT
    // flex-aspect-ratio-055: `flex: 0 0 0px` in a content-sized row (the test's inline-flex box); the natural ratio gave 20)
    // (l) an absolute box whose containing block is a grid: its grid area (Grid §9.1, also as a grid item's descendant),
    // shrink-to-fit from its static x (CSS 2.1 §10.3.7): a wrapping row of two 20 px boxes (Chrome: cases/abs-grid-area.html)
    fun row() = div(st("display" to s("flex"), "flexWrap" to s("wrap")), div(st("width" to n(20.0), "height" to n(40.0))), div(st("width" to n(20.0), "height" to n(40.0))))
    fun grid(columns: String, vararg kids: NNElement) = div(st("position" to s("relative"), "display" to s("grid"), "gridTemplateColumns" to s(columns),
        "width" to n(20.0), "paddingTop" to n(2.0), "paddingRight" to n(4.0), "paddingBottom" to n(6.0), "paddingLeft" to n(8.0), "borderStyle" to s("solid"),
        "borderTopWidth" to n(5.0), "borderLeftWidth" to n(3.0), "borderRightWidth" to n(2.0), "borderBottomWidth" to n(2.0)), *kids)
    val l1 = div(st("position" to s("absolute"), "gridColumn" to s("2 / 3")), row())
    val l2 = div(st("position" to s("absolute"), "gridColumn" to s("1 / 2")), row())
    val l3 = div(st("position" to s("absolute")), row())
    val k1 = el("img", st("height" to n(50.0), "flex" to s("0 0 0px"), "aspectRatio" to s("1/1")), props = mapOf("src" to s("file:///nn-e4s-20x50.png")))
    fun ratio(vararg p: Pair<String, NNValue>, kid: NNElement = div(st())) = div(st("width" to n(200.0), "aspectRatio" to s("2/1"), *p), kid)
    val mr = img()
    val ma = ratio("maxWidth" to s("100%")); val mb = ratio("maxWidth" to n(100.0)); val mc = ratio("minWidth" to n(300.0))
    val md = ratio(); val me = ratio("alignSelf" to s("stretch")); val mf = ratio(); val mu = ratio("flex" to s("none"), "alignSelf" to s("flex-start"))
    val mw = ratio()
    val body = el("body", st(),
        div(st("width" to n(120.0)), ma), mb, mc, div(st("display" to s("flex"), "height" to n(150.0), "width" to n(400.0)), md, mu),
        div(st("display" to s("grid"), "gridTemplateRows" to s("150px 150px"), "width" to n(400.0)), me, mw), mf,
        ratio("maxWidth" to n(100.0), kid = div(st("display" to s("flex"), "height" to s("100%")), mr)),
        div(st("display" to s("grid"), "gridAutoRows" to s("100px"), "gridTemplateColumns" to s("100px 100px")), a1, a2),
        div(st("height" to n(50.0)), div(st("display" to s("flex"), "height" to s("50%")), b1)),
        div(st("display" to s("flex"), "width" to n(0.0)), c1),
        div(st("display" to s("flex"), "width" to n(50.0)), e1), div(st("display" to s("flex"), "width" to n(50.0)), e2, e3),
        div(st("position" to s("relative"), "width" to n(0.0), "height" to n(20.0)), f1),
        h1,
        div(st("display" to s("flex"), "alignItems" to s("center"), "height" to n(40.0)), j1, div(st("width" to n(20.0), "height" to n(10.0)))),
        div(st("display" to s("flex"), "width" to s("max-content")), k1), // (block-level: an inline-flex box's line needs fonts the host lacks)
        grid("10px 33px", div(st()), div(st("paddingLeft" to n(3.0)), l1)), grid("40px", div(st(), l2)), grid("40px", div(st(), l3)))
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); d.flush()
    for ((box, source) in headers) if (source.contains("20x50")) d.imageLoaded(box, source, 20f, 50f, null) else d.imageLoaded(box, source, 40f, 40f, null)
    d.flush(); d.flush()
    fun size(e: NNElement) = e.box!!.layoutFrame.let { listOf(it[2], it[3]) }
    var fails = 0
    var total = 0
    fun check(name: String, e: NNElement, w: Float, h: Float) {
        total++
        val z = size(e)
        if (kotlin.math.abs(z[0] - w) > 0.6f || kotlin.math.abs(z[1] - h) > 0.6f) { fails++; println("FAIL e4s $name: $z, Chrome $w × $h") }
    }
    check("(a) grid normal picture", a1, 40f, 40f)
    check("(a) grid stretch picture", a2, 100f, 100f)
    check("(b) picture stretched in a 50% row", b1, 25f, 25f)
    check("(c) picture height 60 max-height 30", c1, 30f, 30f)
    check("(e) flex-shrink 0.9", e1, 100f, 10f)
    check("(e) flex-shrink 0.25 (1)", e2, 50f, 10f)
    check("(e) flex-shrink 0.25 (2)", e3, 50f, 10f)
    check("(f) absolute flex row over flex: 0 1 100px", f1, 100f, 20f)
    // (g) the svg's measure (laid out, an inline svg needs fonts the host lacks): at an exact width of 100 its height is
    // its height attribute's, 100 (a 0 side is no ratio; it was 100 / 0)
    total++
    val gz = dev.nextnative.dom.NNSVG.intrinsicSize(g1, 100f, exactWidth = true)
    if (kotlin.math.abs(gz[1] - 100f) > 0.6f) { fails++; println("FAIL e4s (g) svg width=0 height=100 at width 100: ${gz.toList()}, Chrome 100 tall") }
    check("(h) w-min over aspect-square h-full", h1, 100f, 100f)
    check("(j) align-self: normal under align-items: center", j1, 20f, 40f)
    check("(k) 20 x 50 picture, height 50, aspect-ratio 1/1, flex 0 0 0px", k1, 50f, 50f)
    check("(l) abspos grid-column 2 / 3 from its static x", l1, 30f, 80f)
    check("(l) abspos grid-column 1 / 2", l2, 40f, 40f)
    check("(l) abspos without placement: the grid's padding box from its static x", l3, 24f, 80f)
    check("(m) a picture stretched in an h-full row under a px-clamped ratio box", mr, 50f, 50f)
    for ((name, e, want) in listOf(Triple("max-width: 100%", ma, null), Triple("max-width: 100px", mb, 50.0), Triple("min-width: 300px", mc, 150.0),
        Triple("a flex item", md, null), Triple("a stretched grid item", me, null), Triple("a grid item (normal: start)", mw, 100.0),
        Triple("flex-none at flex-start", mu, 100.0), Triple("unclamped", mf, 100.0))) {
        total++
        val h = dev.nextnative.dom.NNIntrinsic.ratioGivenHeight(e, e.style!!)
        if (h != want) { fails++; println("FAIL e4s (m) $name: the ratio's height before the layout $h, want $want") }
    }
    println("wpt-ext4-sizing e4s: ${total - fails}/$total passed")
    exitProcess(if (fails == 0) 0 else 1)
}

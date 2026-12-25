// wpt-ext3-flex-sizing: the Android twin of the DOM suite's efs block (Chrome 158 on
// the same boxes): (a) a row item's aspect-ratio gives its height only when that is not definite; (b) a ratio grid item
// stretched in the block axis takes its width from the ratio; (c) an intrinsic width / height keyword with a ratio is
// floored by the automatic minimum, a % max-width still caps the ratio's width; (d) a float flex container holds an item
// that cannot shrink below its basis; (e) `min-height: min-content` on a `basis-0` column item; (f) a table of its own
// width in a column is that wide. Floats lay out inline content, which needs Android's typefaces (not on the host JVM):
// (d) uses absolutely positioned containers, sized from their content as a float is (`Placement.contentBasis`), and (g),
// three `width: 33.3333%` floats on one line (NNFloats.place), is the DOM suite's alone; (h), the scroll container's
// padding-box clip, is drawing (NNCarousel.drawInPaddingBox). The fix role's must-fix:
// (R1) an auto block margin turns a ratio grid item's block stretch off; (R2) a column item's intrinsic height keyword keeps
// the ratio's height; (W1) a growing `flex-shrink: 0` item contributes its px basis to a `w-max` / `w-min` row; (H3) a
// clipping `flex: 0 0 100px` item (no automatic minimum) keeps its basis in a row sized from its content.
// Usage: java … FlexSizingKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
    d.schedule = { }
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun el(vararg p: Pair<String, NNValue>, kids: List<NNElement> = emptyList()) =
        d.createElement("div", mapOf("style" to NNValue.Obj(mapOf(*p)))).also { e -> for (k in kids) d.append(k, e) }
    fun w100() = el("width" to n(100.0))
    val a1 = el("height" to n(100.0), "aspectRatio" to s("1/2"), "flexBasis" to n(0.0), kids = listOf(w100()))
    val a2 = el("aspectRatio" to s("1/2"), "height" to s("100%"), kids = listOf(w100()))
    val a3 = el("height" to n(30.0), "aspectRatio" to s("1"), "flex" to s("0 0 60px"))
    val b1 = el("aspectRatio" to s("1/1"), "alignSelf" to s("stretch"))
    val b3 = el("aspectRatio" to s("1/1"))
    val c1 = el("height" to n(25.0), "width" to s("min-content"), "aspectRatio" to s("1/1"), kids = listOf(w100()))
    val c3 = el("height" to n(25.0), "width" to s("min-content"), "aspectRatio" to s("1/1"), "minWidth" to n(0.0), kids = listOf(w100()))
    val c4 = el("height" to s("min-content"), "width" to n(100.0), "aspectRatio" to s("10/1"), kids = listOf(el("height" to n(25.0))))
    val c5 = el("aspectRatio" to s("2/1"), "height" to n(100.0), "maxWidth" to s("50%"))
    val c5box = el("width" to s("max-content"), kids = listOf(c5))
    val d1f = el("display" to s("flex"), "position" to s("absolute"), "top" to n(0.0), "left" to n(400.0), "height" to n(20.0), kids = listOf(el("flex" to s("1 0 100px"))))
    val d2f = el("display" to s("flex"), "position" to s("absolute"), "top" to n(40.0), "left" to n(400.0), "height" to n(20.0), kids = listOf(el("flex" to s("1 0 100px"), "maxWidth" to n(60.0))))
    val e1 = el("minHeight" to s("min-content"), "flexBasis" to n(0.0), kids = listOf(el("height" to n(100.0))))
    val f1 = el("display" to s("table"), "width" to n(100.0), "minHeight" to n(80.0), "flex" to s("1 0 auto"),
        kids = listOf(el("display" to s("table-cell"), kids = listOf(el("height" to n(1.0))))))
    fun grid(item: NNElement, vararg extra: Pair<String, NNValue>) =
        el("display" to s("grid"), "gridTemplateRows" to s("100px"), "gridTemplateColumns" to s("200px"), *extra, kids = listOf(item))
    val r1a = el("aspectRatio" to s("1/1"), "alignSelf" to s("stretch"), "marginTop" to s("auto"))
    val r1b = el("aspectRatio" to s("1/1"), "alignSelf" to s("stretch"), "marginBottom" to s("auto"))
    val r1c = el("aspectRatio" to s("1/1"), "marginTop" to s("auto"))
    val r1d = el("aspectRatio" to s("4/1"), "alignSelf" to s("stretch"), "marginTop" to s("auto"))
    val r1e = el("aspectRatio" to s("1/1"), "alignSelf" to s("stretch"), "marginTop" to s("auto"), kids = listOf(el("width" to n(30.0), "height" to n(30.0))))
    fun col(item: NNElement, dir: String = "column") = el("display" to s("flex"), "flexDirection" to s(dir), "width" to n(300.0), kids = listOf(item))
    fun keyword(h: String, vararg extra: Pair<String, NNValue>) =
        el("height" to s(h), "width" to n(100.0), "aspectRatio" to s("10/1"), *extra, kids = listOf(el("height" to n(25.0))))
    val r2a = keyword("min-content"); val r2b = keyword("fit-content"); val r2c = keyword("max-content")
    val r2d = keyword("min-content", "flex" to s("none")); val r2e = keyword("min-content", "alignSelf" to s("center"))
    val r2f = keyword("min-content"); val r2g = el("height" to s("max-content"), "aspectRatio" to s("10/1"), kids = listOf(el("height" to n(55.0))))
    val r2row = keyword("min-content")
    fun row(w: String, vararg kids: NNElement) = el("display" to s("flex"), "width" to s(w), "height" to n(20.0), kids = kids.toList())
    val w1a = row("max-content", el("flex" to s("1 0 100px")))
    val w1bi = el("width" to n(20.0)); val w1b = row("max-content", el("flex" to s("1 0 80px")), w1bi)
    val w1c = row("max-content", el("flex" to s("1 0 100px"), "maxWidth" to n(60.0)))
    val w1d = row("max-content", el("flex" to s("1 0 100px"), "boxSizing" to s("content-box"), "paddingLeft" to n(10.0), "paddingRight" to n(10.0)))
    val w1e = row("max-content", el("flex" to s("1 0 50px"), kids = listOf(el("width" to n(100.0)))))
    val w1f = row("max-content", el("flex" to s("1 1 100px")))
    val w1g = row("min-content", el("flex" to s("1 0 100px")))
    val w1hi = el("width" to n(20.0)); val w1h = row("min-content", el("flex" to s("1 0 80px")), w1hi)
    // (H3: an in-flow `w-fit` row, Placement.contentBasis; an absolute container takes NNIntrinsic's path, right before)
    val h3 = el("display" to s("flex"), "width" to s("fit-content"), "height" to n(20.0),
        kids = listOf(el("flex" to s("0 0 100px"), "overflowX" to s("hidden"), "overflowY" to s("hidden"))))
    val root = el(kids = listOf(
        el("display" to s("flex"), kids = listOf(a1)),
        el("display" to s("flex"), "width" to n(0.0), "height" to n(100.0), kids = listOf(a2)),
        el("display" to s("flex"), "width" to n(100.0), kids = listOf(a3)),
        grid(b1), grid(b3), c1, c3, c4, c5box,
        el("position" to s("relative"), kids = listOf(d1f, d2f)),
        el("clear" to s("both"), "display" to s("flex"), "flexDirection" to s("column"), "width" to n(100.0), "height" to n(0.0), kids = listOf(e1)),
        el("display" to s("flex"), "flexDirection" to s("column"), "height" to n(200.0), kids = listOf(f1, el("flex" to s("1 0 1px")))),
        grid(r1a), grid(r1b), grid(r1c, "alignItems" to s("stretch")), grid(r1d), grid(r1e),
        col(r2a), col(r2b), col(r2c), col(r2d), col(r2e), col(r2f, "column-reverse"), col(r2g),
        el("display" to s("flex"), "alignItems" to s("flex-start"), kids = listOf(r2row)),
        w1a, w1b, w1c, w1d, w1e, w1f, w1g, w1h, h3))
    d.setRoot(root); d.flush(); d.flush()
    var fails = 0; var count = 0
    fun size(e: NNElement) = e.box!!.layoutFrame.let { listOf(it[2], it[3]) }
    fun eq(e: NNElement, w: Float, h: Float, msg: String) {
        count++
        val (sw, sh) = size(e)
        if (Math.abs(sw - w) >= 0.6f || Math.abs(sh - h) >= 0.6f) { fails++; println("FAIL efs $msg: $sw × $sh, Chrome $w × $h") }
    }
    eq(a1, 100f, 100f, "(a) height: 100px; aspect-ratio: 1/2; flex-basis: 0 over 100 px")
    eq(a2, 100f, 100f, "(a) aspect-ratio: 1/2; height: 100% in a 0 × 100 row")
    eq(a3, 60f, 30f, "(a) height: 30px; aspect-ratio: 1; flex: 0 0 60px")
    eq(b1, 100f, 100f, "(b) aspect-square self-stretch in a 100 px row, 200 px column")
    eq(b3, 200f, 200f, "(b) aspect-square (normal / normal) there")
    eq(c1, 100f, 25f, "(c) h-[25px] w-min aspect-square over a 100 px child")
    eq(c3, 25f, 25f, "(c) w-min min-w-0 (no automatic minimum)")
    eq(c4, 100f, 25f, "(c) h-min w-[100px] aspect-[10/1] over 25 px")
    eq(c5box, 200f, 100f, "(c) the w-max box of an h-[100px] aspect-[2/1] max-w-[50%] box")
    eq(c5, 100f, 100f, "(c) that box")
    eq(d1f, 100f, 20f, "(d) an absolute flex container over a flex: 1 0 100px item")
    eq(d2f, 60f, 20f, "(d) the same with max-width: 60px")
    eq(e1, 100f, 100f, "(e) min-height: min-content; flex-basis: 0 in a 0 px column over 100 px")
    eq(f1, 100f, 100f, "(f) a display: table; width: 100px column item")
    eq(r1a, 200f, 200f, "(R1) aspect-ratio 1; align-self: stretch; margin-top: auto in a 200 × 100 grid area")
    eq(r1b, 200f, 200f, "(R1) the same with margin-bottom: auto")
    eq(r1c, 200f, 200f, "(R1) aspect-ratio 1; margin-top: auto under align-items: stretch")
    eq(r1d, 200f, 50f, "(R1) aspect-ratio 4; align-self: stretch; margin-top: auto")
    eq(r1e, 200f, 200f, "(R1) the first over a 30 × 30 child")
    eq(r2a, 100f, 10f, "(R2) flex-col item: height: min-content; width: 100px; aspect-ratio: 10/1 over 25 px")
    eq(r2b, 100f, 10f, "(R2) flex-col item: height: fit-content")
    eq(r2c, 100f, 10f, "(R2) flex-col item: height: max-content")
    eq(r2d, 100f, 10f, "(R2) flex-col item: height: min-content; flex: none")
    eq(r2e, 100f, 10f, "(R2) flex-col item: height: min-content; align-self: center")
    eq(r2f, 100f, 10f, "(R2) flex-col-reverse item: height: min-content")
    eq(r2g, 300f, 30f, "(R2) flex-col item: height: max-content stretched to 300 over 55 px")
    eq(r2row, 100f, 25f, "(R2) the same box as a row item keeps its content's height")
    eq(w1a, 100f, 20f, "(W1) width: max-content row over flex: 1 0 100px")
    eq(w1b, 100f, 20f, "(W1) w-max row over flex: 1 0 80px + a 20 px item")
    eq(w1bi, 20f, 20f, "(W1) its 20 px item")
    eq(w1c, 60f, 20f, "(W1) w-max row over flex: 1 0 100px; max-width: 60px")
    eq(w1d, 120f, 20f, "(W1) w-max row over flex: 1 0 100px; content-box; 10 px side padding")
    eq(w1e, 100f, 20f, "(W1) w-max row over flex: 1 0 50px holding 100 px")
    eq(w1f, 0f, 20f, "(W1) w-max row over flex: 1 1 100px (it shrinks)")
    eq(w1g, 100f, 20f, "(W1) width: min-content row over flex: 1 0 100px")
    eq(w1h, 100f, 20f, "(W1) w-min row over flex: 1 0 80px + a 20 px item")
    eq(w1hi, 20f, 20f, "(W1) its 20 px item")
    eq(h3, 100f, 20f, "(H3) width: fit-content row over flex: 0 0 100px; overflow: hidden")
    println("wpt-ext3-flex-sizing: ${count - fails}/$count passed")
    exitProcess(if (fails == 0) 0 else 1)
}

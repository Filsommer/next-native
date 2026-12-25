// recharts-native fix: getBBox (formOp bbox, NNFormsBridge.bbox) of an outer <svg> is the union of what it draws, as
// Chrome's (MAIN: {0,0,0,0}: only elements inside an svg had a box); a group of lines (zero-height / zero-width boxes) is
// their union (Chrome [40,0,268,150]; MAIN [40,0,268,0]: RectF.union drops empty boxes). Real android.graphics (Path
// bounds), so here and not on the host JVM; run by views.sh. The twin of the iOS DOM suite's recharts-bbox block.

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: String) { checked += 1; if (!ok) failures.add(what) }
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "svg": [[1, "", {"display": "block", "overflow": "hidden"}]]},
     "classes": {}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun n(v: Double) = NNValue.Number(v)
    fun line(x1: Double, y1: Double, x2: Double, y2: Double) =
        el("line", mapOf("x1" to n(x1), "y1" to n(y1), "x2" to n(x2), "y2" to n(y2), "stroke" to NNValue.Str("#ccc")))
    val first = line(40.0, 0.0, 308.0, 0.0)
    val grid = el("g", emptyMap(), listOf(first, line(40.0, 150.0, 308.0, 150.0), line(40.0, 0.0, 40.0, 150.0), line(308.0, 0.0, 308.0, 150.0)))
    val dot = el("circle", mapOf("cx" to n(20.0), "cy" to n(170.0), "r" to n(10.0), "fill" to NNValue.Str("red")))
    val svg = el("svg", mapOf("width" to n(320.0), "height" to n(200.0), "viewBox" to NNValue.Str("0 0 320 200")), listOf(grid, dot))
    val empty = el("svg", mapOf("width" to n(20.0), "height" to n(20.0)))
    d.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(svg, empty)))))
    d.flush(); var i = 0; while (pending.isNotEmpty() && i++ < 100) pending.removeFirst().run()
    fun box(e: NNElement): List<Double> = NNFormsBridge.bbox(e, d).let { r -> listOf(r.left, r.top, r.width(), r.height()) }.map { Math.round(it * 100.0) / 100.0 }
    check(box(first) == listOf(40.0, 0.0, 268.0, 0.0), "bbox: a horizontal line: ${box(first)} ([40, 0, 268, 0])")
    check(box(grid) == listOf(40.0, 0.0, 268.0, 150.0), "bbox: a group of lines is their union: ${box(grid)} (Chrome [40, 0, 268, 150])")
    check(box(dot) == listOf(10.0, 160.0, 20.0, 20.0), "bbox: a circle: ${box(dot)}")
    check(box(svg) == listOf(10.0, 0.0, 298.0, 180.0), "bbox: the outer svg, the union of what it draws: ${box(svg)} (Chrome [10, 0, 298, 180]; MAIN 0s)")
    check(box(empty) == listOf(0.0, 0.0, 0.0, 0.0), "bbox: an svg that draws nothing: ${box(empty)}")
    val original = checkNotNull(svg.box?.svgSignature)
    val colors = checkNotNull(svg.style).colorMatrix
    check(original.matches(svg, colors), "unchanged drawing")
    d.setProps(first, mapOf("x2" to n(300.0)))
    check(!original.matches(svg, colors), "edited geometry")
    d.commitPending = true
    d.flushForRead()
    check(box(first)[2] == 260.0, "redraw before a forced read")
    val path = el("path", mapOf("d" to NNValue.Str("M0 0L10 10")))
    val lineStrip = el("polyline", mapOf("points" to NNValue.Str("0,0 10,10")))
    d.append(path, empty); d.append(lineStrip, empty); d.flush()
    val visits = d.styleVisits
    d.setProps(path, mapOf("d" to NNValue.Str("M2 3L8 9")))
    d.setProps(lineStrip, mapOf("points" to NNValue.Str("1,1 19,15")))
    d.commitPending = true
    d.flushForRead()
    check(box(path) == listOf(2.0, 3.0, 6.0, 6.0) && box(empty) == listOf(1.0, 1.0, 18.0, 14.0), "edited path and polyline bounds")
    check(d.styleVisits == visits, "local SVG geometry skips the document style walk (visits +${d.styleVisits - visits})")
    // A later layout edit must not lose a queued drawing. An id may be
    // referenced from outside the drawing, so keep dependency invalidation.
    d.setProps(path, mapOf("d" to NNValue.Str("M0 0L17 17")))
    d.setProps(svg, mapOf("height" to n(180.0)))
    d.flush()
    check(box(path)[2] == 17.0 && d.styleVisits > visits, "geometry followed by layout")
    d.setProps(path, mapOf("id" to NNValue.Str("outside")))
    d.flush()
    val use = el("use", mapOf("href" to NNValue.Str("#outside")))
    d.append(use, svg)
    d.flush()
    check(svg.box?.svgSignature?.matches(svg, colors) == false, "outside references require dependency walk")
    val namedVisits = d.styleVisits
    val referenced = svg.box?.svgSignature
    d.setProps(path, mapOf("d" to NNValue.Str("M0 0L11 11")))
    d.flush()
    check(d.styleVisits > namedVisits && svg.box?.svgSignature != referenced, "refresh external use")
    for (f in failures) println("FAIL svg-bbox: $f")
    if (failures.isNotEmpty()) exitProcess(1)
    println("svg-bbox: ok ($checked checks)")
}

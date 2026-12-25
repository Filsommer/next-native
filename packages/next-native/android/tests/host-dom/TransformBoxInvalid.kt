// `transform-box: padding-box` is not a transform-box value (Transforms 1 §6.1; WPT css-transforms/parsing/
// transform-box-invalid): a CSS box keeps its border box as the reference box, as Chrome 157. The twin of the DOM
// suite's wep: padding-box check (the wpt-ext2-paint skeptic's repro: a 100 × 10 div, padding 10, border 5, rotate(90deg)
// about 0 0: Chrome's bounding rect dx -40, the padding box's -30). content-box still moves the reference box.
// Usage: java … TransformBoxInvalidKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNTransform
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block", "marginTop": 0, "marginLeft": 0}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun div(box: String) = d.createElement("div", mapOf("style" to NNValue.Obj(mapOf("width" to n(100.0), "height" to n(10.0),
        "padding" to n(10.0), "border" to s("5px solid black"), "transformBox" to s(box), "transform" to s("rotate(90deg)"),
        "transformOrigin" to s("0 0")))))
    val boxes = listOf("padding-box", "content-box", "border-box").map(::div)
    val body = d.createElement("body"); for (b in boxes) d.append(b, body)
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); d.flush()
    // the border box's corner (0, 0) maps to (ox + oy, oy − ox) for rotate(90deg) about (ox, oy)
    val t = boxes.map { e ->
        val b = e.box!!; val st = b.style!!
        val m = NNTransform.local(st, b.layoutFrame[2].toDouble(), b.layoutFrame[3].toDouble(), reference = NNTransform.reference(st, b)).m
        listOf(m[3], m[7])
    }
    fun near(a: List<Double>, x: Double, y: Double) = Math.abs(a[0] - x) < 1e-6 && Math.abs(a[1] - y) < 1e-6
    val ok = near(t[0], 0.0, 0.0) && near(t[1], 30.0, 0.0) && near(t[2], 0.0, 0.0)
    if (!ok) println("FAIL wep transform-box: padding-box is invalid (the border box: 0 0), content-box 30 0, border-box 0 0: $t (pre-fix: padding-box 10 0)")
    println("wep transform-box-invalid: ${if (ok) 1 else 0}/1 passed")
    exitProcess(if (ok) 0 else 1)
}

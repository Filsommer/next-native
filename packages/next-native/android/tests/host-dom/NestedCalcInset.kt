// chartlib-native: the Android twin of the DOM suite's "nested calc() inset" block (the chart library's Live8 connected
// dots): a `top: calc(80% - 3px)` in an `absolute inset-0` box whose own height is `calc(100% - 16px)` of a 288 px box is
// 0.8 × 272 - 3 = 214.6 below the box's top (Chrome); it was 227.4, the percentage of the box's size before its own calc()
// height met its block (one resolveMixedLengths pass).
// Usage: java … NestedCalcInsetKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]}}""".toByteArray())
    fun st(vararg kv: Pair<String, Any>): Map<String, NNValue> =
        mapOf("style" to NNValue.Obj(kv.associate { (k, v) -> k to (if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble())) }))
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var k = 0; while (pending.isNotEmpty() && k++ < 100) pending.removeFirst().run() }
    fun el(props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val e = d.createElement("div", props); for (k in kids) d.append(k, e); return e }
    val bar = el(st("position" to "absolute", "left" to 0, "top" to "calc(80% - 3px)", "width" to 20, "height" to 6))
    val inner = el(st("position" to "absolute", "top" to 0, "right" to 0, "bottom" to 0, "left" to 0,
        "height" to "calc(100% - 0px - 16px)", "width" to "calc(100% - 42px - 0px)"), bar)
    val outer = el(st("position" to "relative", "width" to 300, "height" to 288), inner)
    d.setRoot(el(emptyMap(), el(emptyMap(), outer)))
    flush() // (one flush: a second one's sync checked the boxes again)
    val y = bar.box!!.layoutFrame[1]
    val h = inner.box!!.layoutFrame[3]
    if (abs(h - 272) > 0.01f || abs(y - 214.6f) > 0.5f) { println("FAIL nested calc() inset: top $y in a $h px box (Chrome 214.6 in 272)"); exitProcess(1) }
    println("NestedCalcInset: ok")
}

// wpt-ext3-floats-grid fix: the Android twin of the DOM suite's "grid item calc() padding, content-sized column" block
// ( R1; Chrome 158
// and sk8-cyc2.html): a grid item's `padding-left: calc(10% + 2px)` over a 100 px box in a content-sized column is 102
// wide (the percentage is 0 for the track's size, CSS Sizing 3 §5.2.1), its content at 12.19 (the percentage against the
// 102 px area), at every layout and after the grid was 400 px wide once (it grew 112.4, 113.1 … and kept 142.1). Shapes
// without text (inline content needs Android's typefaces, not on the host JVM): an `auto` column of a grid that is a
// flex row's item, `max-content 1fr`, `fit-content(250px) 1fr`, `auto 1fr` + `justify-content: start` (`calc(30% + 2px)`:
// content at 32.59). And the fixed-track case stays: `50% 50%` columns of 300 then 400 px, content at 17 then 22.
// Usage: java … GridCalcPaddingKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]}}""".toByteArray())
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }
    fun st(vararg kv: Pair<String, Any>): Map<String, NNValue> =
        mapOf("style" to NNValue.Obj(kv.associate { (k, v) -> k to (if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble())) }))
    fun absX(e: NNElement): Float { var x = 0f; var p = e.box; while (p != null) { x += p.layoutFrame[0]; p = p.parentBox }; return x }

    // A var() keeps the comparison in CSS text until runtime. Use the containing block for each operand.
    for ((x, expected) in listOf(0.25 to 28.0, 0.5 to 92.0, 1.0 to 184.0)) {
        val v = NNCSSText.plain(NNProp.left, "clamp(0px, calc(100% * $x - 36px), 184px)")!!
        val got = NNEnvLength.resolve(v, 256.0)
        check(got == expected, "clamped inset at $x: $got, expected $expected")
    }

    data class Case(val name: String, val grid: Array<Pair<String, Any>>, val padding: String, val inRow: Boolean, val width: Float, val at: Float)
    val cases = listOf(
        Case("auto (flex row item)", arrayOf("display" to "grid", "gridTemplateColumns" to "auto"), "calc(10% + 2px)", true, 102f, 12.2f),
        Case("max-content", arrayOf("display" to "grid", "width" to 300, "gridTemplateColumns" to "max-content 1fr"), "calc(10% + 2px)", false, 102f, 12.2f),
        Case("fit-content", arrayOf("display" to "grid", "width" to 300, "gridTemplateColumns" to "fit-content(250px) 1fr"), "calc(10% + 2px)", false, 102f, 12.2f),
        Case("auto 1fr start", arrayOf("display" to "grid", "width" to 300, "gridTemplateColumns" to "auto 1fr", "justifyContent" to "start"), "calc(30% + 2px)", false, 102f, 32.6f),
    )
    for (c in cases) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var k = 0; while (pending.isNotEmpty() && k++ < 100) pending.removeFirst().run() }
        fun el(props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val e = d.createElement("div", props); for (k in kids) d.append(k, e); return e }
        val kid = el(st("width" to 100, "height" to 10))
        val item = el(st("paddingLeft" to c.padding), kid)
        val grid = el(st(*c.grid), item)
        val other = el(st("width" to 10, "height" to 10))
        val top = if (c.inRow) el(st("display" to "flex"), grid) else grid
        d.setRoot(el(emptyMap(), el(emptyMap(), top, other)))
        flush(); flush()
        val got = mutableListOf(Pair(item.box!!.layoutFrame[2], absX(kid) - absX(item)))
        for (i in 1..6) { // re-layouts (a sibling changes)
            d.setProps(other, st("width" to 10 + i, "height" to 10)); flush()
            got.add(Pair(item.box!!.layoutFrame[2], absX(kid) - absX(item)))
        }
        d.setProps(grid, st(*c.grid, "width" to 400)); flush()
        d.setProps(grid, st(*c.grid)); flush()
        got.add(Pair(item.box!!.layoutFrame[2], absX(kid) - absX(item)))
        check(got.all { abs(it.first - c.width) < 0.01f && abs(it.second - c.at) < 0.5f }, // (content x on the pixel grid)
            "grid item calc() padding, content-sized column (${c.name}): (width, content x) per layout $got (Chrome ${c.width}, ${c.at})")
    }
    run { // a fixed track: the percentage against the area, which follows the grid's width (17 -> 22)
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var k = 0; while (pending.isNotEmpty() && k++ < 100) pending.removeFirst().run() }
        fun el(props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val e = d.createElement("div", props); for (k in kids) d.append(k, e); return e }
        val kid = el(st("width" to 10, "height" to 10))
        val item = el(st("paddingLeft" to "calc(10% + 2px)", "minWidth" to 0), kid)
        val grid = el(st("display" to "grid", "width" to 300, "gridTemplateColumns" to "50% 50%", "gridTemplateRows" to "40px"), item)
        d.setRoot(el(emptyMap(), el(emptyMap(), grid)))
        flush(); flush()
        val x0 = absX(kid) - absX(item)
        d.setProps(grid, st("display" to "grid", "width" to 400, "gridTemplateColumns" to "50% 50%", "gridTemplateRows" to "40px")); flush()
        val x1 = absX(kid) - absX(item)
        check(abs(x0 - 17) < 0.01f && abs(x1 - 22) < 0.01f, "grid item calc() padding, fixed tracks 300 -> 400 px: content x $x0 -> $x1 (Chrome 17 -> 22)")
    }
    run { // the C++ grid's own sizes keep it whole: `height: 20px` + `padding-top: calc(10% + 2px)` in a 150 px column, auto row 37 (sk3 g15)
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
        d.schedule = { }
        fun el(props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val e = d.createElement("div", props); for (k in kids) d.append(k, e); return e }
        val item = el(st("paddingTop" to "calc(10% + 2px)", "height" to 20))
        val grid = el(st("display" to "grid", "gridTemplateColumns" to "150px", "gridTemplateRows" to "auto"), item)
        d.setRoot(el(emptyMap(), el(emptyMap(), grid))); d.flush(); d.flush()
        val h = grid.box!!.layoutFrame[3]
        check(abs(h - 37) < 0.01f, "grid item calc() padding-top, definite height, auto row: $h tall (Chrome 37)")
    }
    if (failures > 0) { println("GridCalcPadding: $failures failed"); exitProcess(1) }
    println("GridCalcPadding: ok")
}

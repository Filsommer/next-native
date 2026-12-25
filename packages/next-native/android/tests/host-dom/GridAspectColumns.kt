// A 16:9 tile with an absolutely positioned fill image. The fractional row height
// must not move the boundary between two equally sized columns on a later pass.
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{"div":[[1,"",{"display":"block"}]]}}""".toByteArray())
    for (scale in listOf(3f, 2f, 2.625f)) {
        NNYogaNative.setScale(scale)
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", scale), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun div(style: Map<String, NNValue>, vararg children: NNElement): NNElement {
            val el = d.createElement("div", hashMapOf("style" to NNValue.Obj(style)))
            for (child in children) d.append(child, el)
            return el
        }
        fun resizeSibling(el: NNElement, height: Int) {
            d.setProps(el, mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(height.toDouble())))))
            d.flush()
            var n = 0
            while (pending.isNotEmpty()) { check(++n < 100); pending.removeFirst().run() }
        }
        val fill = div(mapOf("position" to NNValue.Str("absolute"), "width" to NNValue.Str("100%"), "height" to NNValue.Str("100%")))
        val tile = div(mapOf("position" to NNValue.Str("relative"), "aspectRatio" to NNValue.Str("16/9"), "maxHeight" to NNValue.Number(200.0)), fill)
        val next = div(mapOf("height" to NNValue.Number(20.0)))
        val grid = div(mapOf("display" to NNValue.Str("grid"), "gridTemplateColumns" to NNValue.Str("1fr 1fr"), "width" to NNValue.Number(300.0)), tile, next)
        val spacer = div(emptyMap())
        d.setRoot(div(emptyMap(), grid, spacer))
        for (height in 0..2) {
            resizeSibling(spacer, height)
            val widths = listOf(tile, fill, next).map { it.box!!.layoutFrame[2] }
            val split = next.box!!.layoutFrame[0]
            check((widths + split).all { abs(it - 150f) <= 0.5f / scale + 0.001f }) {
                "grid at ${scale}× on pass $height has widths $widths and a split at $split, expected 150"
            }
        }
        // A fractional offset far down the page exposed a second rounding problem.
        // Reusing the flex layout after a sibling changed used to shrink its first row on every pass.
        if (scale == 3f) {
            val rows = Array(3) { div(mapOf("flex" to NNValue.Number(1.0))) }
            val column = div(mapOf("display" to NNValue.Str("flex"), "flexDirection" to NNValue.Str("column"),
                "height" to NNValue.Number(200.0)), *rows)
            val after = div(emptyMap())
            d.setRoot(div(emptyMap(), div(mapOf("height" to NNValue.Number(13519.5))), column, after))
            for (height in 1..20) {
                resizeSibling(after, height)
                val heights = rows.map { it.box!!.layoutFrame[3] }
                check(heights.all { abs(it - 200f / 3) < 0.01f }) { "cached flex row heights on pass $height were $heights" }
            }
        }
    }
    println("grid aspect columns passed at 3×, 2× and 2.625×")
}

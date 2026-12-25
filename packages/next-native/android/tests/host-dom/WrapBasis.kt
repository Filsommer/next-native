// ui-sdk-shim-visual-parity (2): the Android twin of the DOM suite's block of that name (Chrome 158 on the same boxes). In a
// wrapping flex row the one item that can grow and shrink keeps its flex basis for line breaking (Flexbox 9.3): UI SDK's
// toast title (`flex: 60%`) after five 16 px icons (gap 12) in 320 px goes to the next line (16, 36, 320 wide). Yoga's
// single-flexible-child shortcut (a 0 basis, CalculateLayout.cpp computeFlexBasisForChildren) kept it on the icons' line,
// 180 wide (MAIN). A no-wrap row is unchanged: the item takes the free space (156, 16, 180 wide).
// Usage: java … WrapBasisKt (yoga-fixtures/run.sh compiles and runs it)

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
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun el(vararg p: Pair<String, NNValue>, kids: List<NNElement> = emptyList()) =
        d.createElement("div", mapOf("style" to NNValue.Obj(mapOf(*p)))).also { e -> for (k in kids) d.append(k, e) }
    fun icons() = (0 until 5).map { el("width" to n(16.0), "height" to n(16.0), "flexShrink" to n(0.0)) }
    fun title() = el("flexGrow" to n(1.0), "flexShrink" to n(1.0), "flexBasis" to s("60%"), "height" to n(15.0))
    val wrapped = title()
    val single = title()
    val a = el("display" to s("flex"), "flexWrap" to s("wrap"), "rowGap" to n(4.0), "columnGap" to n(12.0), "padding" to n(16.0), "width" to n(320.0),
        kids = icons() + wrapped)
    val b = el("display" to s("flex"), "columnGap" to n(12.0), "padding" to n(16.0), "width" to n(320.0), kids = icons() + single)
    d.setRoot(d.createElement("html", emptyMap()).also { d.append(a, it); d.append(b, it) }); d.flush(); d.flush()
    var fails = 0
    fun eq(e: NNElement, want: List<Float>, msg: String) {
        val f = e.box!!.layoutFrame
        val got = listOf(f[0], f[1], f[2])
        if (got.zip(want).any { (g, w) -> Math.abs(g - w) >= 0.6f }) { fails++; println("FAIL ui-sdk-shim-visual-parity (2) $msg: $got, Chrome $want") }
    }
    eq(wrapped, listOf(16f, 36f, 320f), "a wrapping row's flex: 60% item on the next line (MAIN 156, 16, 180)")
    eq(single, listOf(156f, 16f, 180f), "in a no-wrap row it takes the free space")
    println("ui-sdk-shim-visual-parity (2): ${2 - fails}/2 passed")
    exitProcess(if (fails == 0) 0 else 1)
}

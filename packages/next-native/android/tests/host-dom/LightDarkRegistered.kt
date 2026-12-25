// light-dark-registered-property through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// block of that name. The converter's table of src/compiler/test-fixtures/styles/light-dark-registered.css (WPT
// css-variables/registered-property-light-dark.html + css-color/light-dark-inheritance.html in one table, lowered as Next
// ships light-dark(), plus variants; ios/Tests/Style/fixtures/, kept current by styles.test.ts) in OS light and dark:
// Chrome 158 G L G G G B R M W, the real-app shape's .card K under <html class=dark>. Then MAIN's table shape
// (`--t: red green`): the registered initial red; a registered <length> `12px 4px`: its initial 30 px.
// Usage: java … LightDarkRegisteredKt <fixtures dir> (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    val table = NNStyleTable(File(args[0], "light-dark-registered.json").readBytes())
    for (osDark in listOf(false, true)) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = osDark, width = 402.0, height = 874.0))
        d.env.osDark = osDark
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
        fun e(cls: String, kids: List<NNElement> = emptyList()): NNElement {
            val el = d.createElement("div", mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, el); return el
        }
        val boxes = listOf(e("sq"), e("lt"), e("st"), e("in"), e("cs"), e("bad"), e("bad ab"), e("bad ab"), e("card"))
        val body = d.createElement("body")
        boxes.forEachIndexed { i, b ->
            when (i) {
                3 -> d.append(e("sq", listOf(b)), body)
                4 -> d.append(e("container", listOf(b)), body)
                7 -> d.append(e("pb", listOf(b)), body)
                else -> d.append(b, body)
            }
        }
        val html = d.createElement("html"); d.append(body, html)
        d.setRoot(html); flush()
        fun state() = boxes.joinToString("") { b ->
            val c = b.style?.get(NNProp.backgroundColor)?.color
            if (c == null || c.a <= 0.0) "-" else when (listOf(c.r, c.g, c.b).map { (it * 255).roundToInt() }) {
                listOf(0, 128, 0) -> "G"; listOf(0, 255, 0) -> "L"; listOf(0, 0, 255) -> "B"; listOf(255, 0, 0) -> "R"
                listOf(255, 0, 255) -> "M"; listOf(255, 255, 255) -> "W"; listOf(0, 0, 0) -> "K"; else -> "?"
            }
        }
        val got = listOf(state(), run { d.setProps(html, mapOf("className" to NNValue.Str("dark"))); flush(); state() })
        if (got != listOf("GLGGGBRMW", "GLGGGBRMK")) failures.add("light-dark-registered-property (OS ${if (osDark) "dark" else "light"}; <html>, <html class=dark>): $got, Chrome 158: [GLGGGBRMW, GLGGGBRMK]")
    }
    val old = NNStyleTable("""{"v": 1, "rem": 16, "syntax": {"--t": "color", "--l": "length"}, "initial": {"--t": "#ff0000", "--l": "30px"},
     "tags": {"div": [[0, "", {"display": "block"}]]},
     "classes": {"sq": [[1, "", {"--t": "red green", "backgroundColor": {"${'$'}css": "var(--t)"}, "height": 10}]],
                 "ln": [[2, "", {"--l": "12px 4px", "height": {"${'$'}css": "var(--l)"}}]],
                 "ok": [[3, "", {"--t": "#0000ff", "--l": "12px", "backgroundColor": {"${'$'}css": "var(--t)"}, "height": {"${'$'}css": "var(--l)"}}]]}}""".toByteArray())
    val d = NNDocument(old, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    val sq = d.createElement("div", mapOf("className" to NNValue.Str("sq")))
    val ln = d.createElement("div", mapOf("className" to NNValue.Str("ln")))
    val ok = d.createElement("div", mapOf("className" to NNValue.Str("ok")))
    val root = d.createElement("div")
    for (x in listOf(sq, ln, ok)) d.append(x, root)
    d.setRoot(root); d.flush()
    val bg = sq.style?.get(NNProp.backgroundColor)?.color
    if (bg == null || bg.r != 1.0 || bg.g != 0.0 || bg.b != 0.0 || bg.a != 1.0) failures.add("`--t: red green` (MAIN's table) paints the registered initial red: $bg")
    val lh = ln.box?.layoutFrame?.get(3)?.toDouble()
    if (lh == null || abs(lh - 30.0) > 0.01) failures.add("`--l: 12px 4px` is the registered initial 30px: $lh")
    val okBg = ok.style?.get(NNProp.backgroundColor)?.color
    val oh = ok.box?.layoutFrame?.get(3)?.toDouble()
    if (okBg == null || okBg.b != 1.0 || okBg.r != 0.0 || oh == null || abs(oh - 12.0) > 0.01) failures.add("valid registered values stay: $okBg $oh")
    for (f in failures) println("FAIL $f")
    println("light-dark-registered-property: ${5 - failures.size}/5 passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

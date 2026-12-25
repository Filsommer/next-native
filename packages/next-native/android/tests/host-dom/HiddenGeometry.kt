// react-use-measure-shim fix: getBoundingClientRect and the sizes of an element under display: none are zeros, as Chrome
// 158's (Forms/NNFormsBridge geometry); what is shown elsewhere, a parked page and skipped content keep theirs. The twin
// of ios/Tests/DOM's react-use-measure-shim block. Usage: java … HiddenGeometryKt (yoga-fixtures/run.sh compiles and runs it)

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
    NNYogaNative.load(3f)
    var failures = 0
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun css(display: String, height: Double?) = NNValue.Obj(mapOf("display" to NNValue.Str(display)) + (if (height != null) mapOf("height" to NNValue.Number(height)) else emptyMap()))
    fun e(tag: String, props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val el = d.createElement(tag, props); for (k in kids) d.append(k, el); return el }
    val inner = e("div", mapOf("style" to css("block", 120.0)))
    val panel = e("div", mapOf("style" to css("block", null)), inner)
    val parent = e("div", mapOf("style" to css("block", null)), panel)
    val parked = e("div", mapOf("style" to css("block", 30.0)))
    val segment = e("nn-segment", emptyMap(), parked)
    val body = e("div", mapOf("style" to css("block", 40.0)))
    val skipped = e("div", mapOf("style" to css("block", null)), body) // (a closed <details> is one too; its summary is text: not on the JVM)
    val bordered = e("div", mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("block"), "height" to NNValue.Number(50.0), "borderStyle" to NNValue.Str("solid"),
        "borderLeftWidth" to NNValue.Number(3.0), "borderTopWidth" to NNValue.Number(2.0), "borderRightWidth" to NNValue.Number(0.0), "borderBottomWidth" to NNValue.Number(0.0)))))
    d.setRoot(e("html", emptyMap(), e("body", emptyMap(), parent, segment, skipped, bordered)))
    d.flush()
    fun read(el: NNElement): String {
        d.flush()
        val observed = NNFormsBridge.observedSize(el, d)
        val g = NNFormsBridge.geometry(el, d)
        val bounds = NNFormsBridge.geometry(el, d, boundsOnly = true)
        check(NNFormsBridge.viewportJSON(el, d) == dev.nextnative.js.NNJSONWriter.write(bounds)) { "direct viewport JSON differs" }
        val keys = listOf("offsetWidth", "offsetHeight", "clientWidth", "clientHeight", "clientLeft", "clientTop", "scrollHeight")
        check(NNFormsBridge.boxDimensions(el, d) == keys.map { g[it] }) { "compact dimensions differ from full geometry" }
        for (k in listOf("x", "y", "width", "height")) check(bounds[k] == g[k]) { "bounds-only read: $k" }
        val expected = listOf("contentWidth", "contentHeight", "offsetWidth", "offsetHeight").map { g[it] }
        if (observed != expected) { failures++; println("HiddenGeometry: FAIL ResizeObserver: $observed (want $expected)") }
        return listOf("connected", "width", "height", "offsetHeight", "contentHeight", "scrollHeight").joinToString(",") { k -> (g[k] as? Double)?.toInt()?.toString() ?: g[k].toString() } }
    fun check(el: NNElement, want: String, what: String) { val got = read(el); if (got != want) { failures++; println("HiddenGeometry: FAIL $what: $got (want $want)") } }
    val shown = "true,402,120,120,120,120"; val zero = "true,0,0,0,0,0"
    check(panel, shown, "shown")
    d.setProps(panel, mapOf("style" to css("none", null)))
    check(panel, zero, "display: none"); check(inner, zero, "in it")
    d.setProps(panel, mapOf("style" to css("block", null)))
    check(panel, shown, "shown again")
    d.setProps(parent, mapOf("style" to css("none", null)))
    check(panel, zero, "under a hidden parent")
    d.setProps(parent, mapOf("style" to css("block", null)))
    check(inner, shown, "its parent shown again")
    d.setHidden(segment, true)
    check(parked, "true,402,30,30,30,30", "in a parked page's segment")
    d.setHidden(panel, true) // Suspense, Activity: React DOM's display: none
    check(inner, zero, "hidden by React")
    d.setProps(skipped, mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("block"), "contentVisibility" to NNValue.Str("hidden")))))
    check(body, "true,402,40,40,40,40", "in content-visibility: hidden (Chrome: 40)")
    // edge-signed-in-load: clientLeft / clientTop are the left and top border widths (MAIN: none, so Edge's offset of its
    // positions list in its scroller was NaN and the 48 rows were drawn on top of each other)
    d.flush()
    val edges = NNFormsBridge.geometry(bordered, d)
    // The test stylesheet uses content-box. The specified height excludes borders and padding.
    check(NNFormsBridge.observedSize(bordered, d) == listOf(399.0, 50.0, 402.0, 52.0))
    check(NNFormsBridge.observedSize(e("div", emptyMap()), d) == null)
    val padded = e("div", mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("block"), "height" to NNValue.Number(60.0),
        "paddingLeft" to NNValue.Number(5.0), "paddingRight" to NNValue.Number(7.0), "paddingTop" to NNValue.Number(4.0), "paddingBottom" to NNValue.Number(8.0)))))
    val contents = e("div", mapOf("style" to css("contents", null)), padded)
    d.append(contents, d.root!!.children[0])
    d.flush()
    check(NNFormsBridge.observedSize(padded, d) == listOf(390.0, 60.0, 402.0, 72.0))
    check(NNFormsBridge.observedSize(contents, d) == listOf(402.0, 72.0, 402.0, 72.0))
    if (edges["clientLeft"] != 3.0 || edges["clientTop"] != 2.0) { failures++; println("HiddenGeometry: FAIL clientLeft / clientTop: ${edges["clientLeft"]} / ${edges["clientTop"]} (want 3 / 2)") }
    println(if (failures == 0) "HiddenGeometry: all checks passed" else "HiddenGeometry: $failures failed")
    exitProcess(if (failures == 0) 0 else 1)
}

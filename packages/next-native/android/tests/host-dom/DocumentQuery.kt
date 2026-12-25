// document.querySelector(All) beyond #id through the Kotlin runtime's NNDocument on the host JVM: the twin of
// ios/Tests/DOM's app-router-conformance-14 block (forms/NNFormsBridge.queryRows, formOp "query"; web/document.js
// pageQuery matches the selector). The shown page's elements in document order through the client-component / segment
// wrappers, text left out, scalar props only. Usage: java … DocumentQueryKt (yoga-fixtures/run.sh compiles and runs it)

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
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun e(tag: String, props: Map<String, NNValue>, kids: List<NNElement>): NNElement { val el = d.createElement(tag, props); for (k in kids) d.append(k, el); return el }
    val h1 = e("h1", mapOf("className" to NNValue.Str("t"), "style" to NNValue.Obj(mapOf("color" to NNValue.Str("red")))), listOf(d.createText("Title")))
    val button = e("button", mapOf("className" to NNValue.Str("red"), "disabled" to NNValue.Bool(false)), listOf(d.createText("go")))
    d.setRoot(e("html", emptyMap(), listOf(e("body", emptyMap(), listOf(e("nn-segment", emptyMap(), listOf(
        e("main", mapOf("data-n" to NNValue.Number(2.0)), listOf(h1, e("nn-island", emptyMap(), listOf(button)))))))))))
    val rows = NNFormsBridge.queryRows(d.root!!)
    val path = NNFormsBridge.queryRows(d.root!!, target = button)
    check(path.joinToString(" ") { "${it[1]}:${it[2]}" } == "html:-1 body:0 main:1 button:2" &&
        path.last()[0] == button.id && NNFormsBridge.queryRows(d.root!!, target = d.createElement("button", emptyMap())).isEmpty()) {
        "held node query included a sibling, wrapper, or detached element"
    }
    // A stack can keep both documents. Native lookups by node number must resolve to just one of them.
    val behind = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val other = (1..16).map { behind.createElement("h1", emptyMap()).id }
    check(h1.id < 0 && h1.id !in other && behind.element(h1.id) == null && d.element(h1.id) === h1) {
        "document lookup collision for " + h1.id
    }
    val shape = rows.joinToString(" ") { "${it[1]}:${it[2]}" }
    val ids = rows.map { it[0] as Int }
    val props = rows.joinToString("|") { (it[3] as Map<*, *>).keys.map { k -> k.toString() }.sorted().joinToString(",") }
    val ok = shape == "html:-1 body:0 main:1 h1:2 button:2" && ids[3] == h1.id && ids[4] == button.id && props == "||data-n|className|className,disabled" &&
        (rows[2][3] as Map<*, *>)["data-n"] == 2.0
    if (!ok) { println("DocumentQuery: FAIL queryRows: $shape ids $ids props $props"); exitProcess(1) }
    // edge-signed-in-load: what the selector's subject needs (web/document.js queryNeed) lists only the elements that have
    // it, with their ancestors, in document order; a selector of the list without a need, or none: the whole page (the
    // twin of the iOS DOM suite's check)
    fun filtered(need: List<Map<String, Any>>?) = NNFormsBridge.queryRows(d.root!!, need).joinToString(" ") { "${it[1]}:${it[2]}" }
    val byAttr = filtered(listOf(mapOf("a" to listOf("data-n"), "c" to emptyList<String>())))
    val byClass = filtered(listOf(mapOf("t" to "button", "a" to emptyList<String>(), "c" to listOf("red"))))
    val either = filtered(listOf(mapOf("a" to listOf("data-n"), "c" to emptyList<String>()), mapOf("t" to "h1", "a" to emptyList<String>(), "c" to listOf("t"))))
    val none = filtered(listOf(mapOf("a" to listOf("data-x"), "c" to emptyList<String>())))
    val whole = filtered(listOf(mapOf("a" to listOf("data-n"), "c" to emptyList<String>()), mapOf("a" to emptyList<String>(), "c" to emptyList<String>())))
    if (!(byAttr == "html:-1 body:0 main:1" && byClass == "html:-1 body:0 main:1 button:2" && either == "html:-1 body:0 main:1 h1:2" &&
            none == "" && whole == shape && filtered(emptyList()) == shape)) {
        println("DocumentQuery: FAIL need: [data-n] $byAttr | button.red $byClass | [data-n], h1.t $either | none $none | whole $whole"); exitProcess(1)
    }
    // Independent readers query a sparse attribute while sibling rows change.
    val values = List(76) { d.createText(it.toString()) }
    val cells = values.map { e("span", mapOf("className" to NNValue.Str("value live")), listOf(it)) }
    val parents = cells.map { e("div", emptyMap(), listOf(e("nn-island", emptyMap(), listOf(it)))) }
    d.setRoot(e("main", emptyMap(), parents))
    val filter = listOf(mapOf("t" to "span", "a" to listOf("data-active"), "c" to listOf("value", "live")))
    check(filtered(filter).isEmpty())
    for (i in listOf(3, 59)) d.setProps(cells[i], mapOf("data-active" to NNValue.Str("")))
    d.setText(values[3], "changed")
    val matches = NNFormsBridge.queryRows(d.root!!, filter)
    check(matches.map { it[0] } == listOf(d.root!!.id, parents[3].id, cells[3].id, parents[59].id, cells[59].id))
    check(filtered(filter) == "main:-1 div:0 span:1 div:0 span:3")
    d.setProps(cells[3], mapOf("className" to NNValue.Str("value")))
    d.setProps(cells[59], mapOf("data-active" to null))
    check(filtered(filter).isEmpty())
    println("DocumentQuery: all checks passed")
}

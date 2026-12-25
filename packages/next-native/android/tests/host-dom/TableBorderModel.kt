// Switching border models can leave all four resolved cell borders unchanged. The mount still needs
// the new corner and dash settings. Replay the paint records a view actually receives (NNMounter.apply).
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNPaint
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(2f)
    val styles = NNStyleTable("""{"v":1, "rem":16, "inherited":["borderCollapse"], "tags":{
        "html":[[1,"",{"display":"block"}]], "div":[[1,"",{"display":"block"}]],
        "table":[[1,"",{"display":"table"}]], "tbody":[[1,"",{"display":"table-row-group"}]],
        "tr":[[1,"",{"display":"table-row"}]], "td":[[1,"",{"display":"table-cell"}]]}}""".toByteArray())
    val d = NNDocument(styles, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun style(vararg pairs: Pair<String, String>) = mapOf("style" to NNValue.Obj(pairs.associate { it.first to NNValue.Str(it.second) }))
    fun node(tag: String, child: NNElement? = null, props: Map<String, NNValue> = emptyMap()) =
        d.createElement(tag, props).also { if (child != null) d.append(child, it) }

    // Half the winning 4px border in collapsed mode equals the cell's own 2px in separate mode.
    val cell = node("td", node("div", props = style("height" to "42px")),
        style("borderCollapse" to "separate", "border" to "2px dashed red", "borderRadius" to "9px"))
    val table = node("table", node("tbody", node("tr", cell)))
    d.setRoot(node("html", table))
    var mounted: NNPaint? = null
    d.onTransaction = { t -> for (op in t.ops) if (op.box === cell.box && op.paint != null) mounted = op.paint }
    fun show(model: String, unused: String) {
        d.setProps(table, style("borderCollapse" to model, "borderSpacing" to "0px", "border" to "4px dashed red", "--unused" to unused))
        d.flush()
        val p = checkNotNull(mounted)
        val collapsed = model == "collapse"
        check(p.hasRadii && p.borderWidths.all { it == 2f })
        check(p.squareBorders == collapsed && p.dashScale == (if (collapsed) 2f else 1f)) {
            "Expected $model, got square=${p.squareBorders}, dashScale=${p.dashScale}"
        }
    }
    show("collapse", "a")
    show("separate", "b")
    show("collapse", "b")
    d.dispose()
    println("TableBorderModel passed")
}

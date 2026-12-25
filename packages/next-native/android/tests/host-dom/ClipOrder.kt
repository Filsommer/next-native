// The mounted paint order can change even when the wrapper's style stays unchanged.
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{"html":[[1,"",{"display":"block"}]],"div":[[2,"",{"display":"block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    fun style(vararg pairs: Pair<String, String>) = mapOf("style" to NNValue.Obj(pairs.associate { it.first to NNValue.Str(it.second) }))
    fun wrapper(inset: String = "8px", vararg more: Pair<String, String>) =
        style("position" to "absolute", "inset" to inset, "overflow" to "clip", *more)
    fun layer(z: String) = style("position" to "absolute", "inset" to "0", "zIndex" to z)
    val root = d.createElement("html")
    val panel = d.createElement("div", style("position" to "relative", "height" to "80px", "isolation" to "isolate", "overflow" to "hidden"))
    val clip = d.createElement("div", wrapper())
    val child = d.createElement("div", layer("-1"))
    val sibling = d.createElement("div", style("height" to "80px", "background" to "white"))
    d.append(child, clip)
    d.append(clip, panel)
    d.append(sibling, panel)
    d.append(panel, root)
    d.setRoot(root)
    var order: Float? = null
    d.onTransaction = { t -> for (op in t.ops) if (op.box === clip.box) op.paint?.let { order = it.zOrder } }
    fun expect(z: Float, label: String) {
        d.flush()
        check(order == z) { "$label expected $z, got $order" }
    }
    expect(-1f, "inset")
    d.setProps(child, layer("-3"))
    expect(-3f, "child restyle")
    d.setProps(clip, wrapper("0"))
    expect(0.5f, "re-hosted child")
    d.setProps(clip, wrapper("8px", "isolation" to "isolate"))
    expect(0.5f, "isolated")
    d.setProps(clip, wrapper("8px", "background" to "red"))
    expect(0.5f, "painted")
    d.setProps(clip, wrapper())
    expect(-3f, "transparent again")
    val extra = d.createElement("div")
    d.append(extra, clip)
    expect(0.5f, "second child")
    d.remove(extra)
    expect(-3f, "only child again")
    d.setProps(child, layer("auto"))
    expect(0.5f, "z-index cleared")
    d.dispose()
    println("clip order: passed")
}

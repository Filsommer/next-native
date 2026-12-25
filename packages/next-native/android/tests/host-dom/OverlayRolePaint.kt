// An existing view can gain or lose an overlay role without a visible CSS change.
// Replay clickability from exactly the records NNMount applies.
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(2f)
    val st = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"tags":{"html":[[1,"",{"display":"block"}]],"div":[[1,"",{"display":"block"}]]}}""".toByteArray())
    var bad = 0
    for (withVars in listOf(false, true)) {
        val d = NNDocument(st, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = {}
        val root = d.createElement("html")
        val host = d.createElement("div")
        val child = d.createElement("div")
        d.append(child, host)
        d.append(host, root)
        d.setRoot(root)
        var mounted: Boolean? = null
        d.onTransaction = { t -> for (op in t.ops) if (op.box === child.box && op.paint != null) mounted = op.takesTouches }
        var n = 0
        fun role(name: String?, events: String = "auto") {
            if (withVars) d.setProps(host, mapOf("style" to NNValue.Obj(mapOf("--unused" to NNValue.Str((n++).toString())))))
            d.setProps(child, mapOf("\$nnPart" to name?.let { NNValue.Str(it) }, "style" to NNValue.Obj(mapOf(
                "height" to NNValue.Str("55px"), "pointerEvents" to NNValue.Str(events)))))
            d.flush()
            val expected = (name == "backdrop" || name == "viewport") && events != "none"
            if (mounted != expected) {
                println("wrong role=$name pointerEvents=$events variableChanged=$withVars, expected=$expected, actual=$mounted")
                bad++
            }
        }
        role(null)
        role("backdrop")
        role(null)
        role("viewport")
        role("viewport", "none")
        role("backdrop")
        role("content")
        role("backdrop", "none")
        role("viewport")
        role(null)
        d.dispose()
    }
    check(bad == 0) { "$bad stale touch states" }
    println("OverlayRolePaint passed")
}

// A route segment keeps its open dialog on Back. A keyboard resize must still lay it
// out in the top layer above sticky content. Twin of the Swift DOM "parked dialog" case.
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val table = NNStyleTable(File(args[0], "starting-style.json").readBytes())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    val html = d.createElement("html")
    val page = d.createElement("div")
    val dialog = d.createElement("dialog")
    d.append(dialog, page)
    d.append(page, html)
    d.setRoot(html)
    d.flush()
    val layer = d.topLayer
    layer.showModal(dialog)
    d.flush()
    val backdrop = layer.entries.single().backdrop
    fun mounted() = layer.modal && layer.closeable && d.positioning.top.map { it.owner } == listOf(backdrop, dialog)
    check(mounted()) { "initial modal and backdrop" }
    fun park() {
        d.subtreeWillDisappear(page)
        d.detachElement(page)
        d.flush()
        check(!layer.modal && !layer.closeable && d.positioning.top.isEmpty()) { "the next route is inert" }
    }
    park()
    d.reattach(page, html, null)
    d.flush()
    d.env = d.env.copy(height = 540.0)
    d.flush()
    check(mounted()) { "parked dialog lost its backdrop and modal layer after back and resize" }
    park()
    layer.close(dialog, null)
    d.reattach(page, html, null)
    d.flush()
    check(!layer.modal && !layer.inLayer(dialog) && dialog.styleAttribute(":modal") == null) { "closed while parked" }
    d.dispose()
    println("Parked dialog passed (away, back and resize, closed while away)")
}

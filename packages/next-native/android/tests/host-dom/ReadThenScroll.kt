// In one frame React can mount a new scroll view, measure it and scroll it.
// The scroll on main must follow the mount, even when the measurement already ran layout.
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNFocus
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(2f)
    exercise(true)
    exercise(false)
    println("ReadThenScroll passed")
}

private fun exercise(starting: Boolean) {
    val classes = if (starting) """{"enter":[[3,"starting",{"opacity":0}]]}""" else "{}"
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
        "html":[[1,"",{"display":"block"}]],"div":[[2,"",{"display":"block"}]]},
        "classes":$classes}""".toByteArray())
    check(table.hasStarting == starting)
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    fun height(h: Double) = NNValue.Obj(mapOf("height" to NNValue.Number(h)))
    val root = d.createElement("html", emptyMap())
    d.setRoot(root)
    d.flush()
    val panel = d.createElement("div", mapOf("style" to NNValue.Obj(mapOf(
        "height" to NNValue.Number(100.0), "overflow" to NNValue.Str("scroll")))))
    val child = d.createElement("div", mapOf("style" to height(600.0)))
    d.append(child, panel)
    d.append(panel, root)
    val order = mutableListOf<String>()
    var transactions = 0
    var childFrame: IntArray? = null
    d.onTransaction = { tx ->
        transactions++
        childFrame = tx.ops.firstOrNull { it.box === child.box }?.frame
        if (tx.ops.any { it.box === panel.box }) order.add("panel")
        if (tx.ops.any { it.box === child.box }) order.add("child")
    }
    d.commitPending = true
    d.flushForRead() // rect, e.g. reading scrollHeight
    check(!d.commitPending && panel.box != null && child.box != null)
    val reads = d.flushes
    d.flushForRead()
    check(d.flushes == reads)
    check(transactions == 0) { "layout alone must not publish the intermediate tree" }
    d.flushForRead(send = true) // scrollTo or focus posts a view operation immediately after this
    order.add("scroll")
    check(order.last() == "scroll" && order.dropLast(1).toSet() == setOf("panel", "child")) {
        "mount before scroll, got $order"
    }
    d.flushForRead(send = true)
    check(transactions == 1) { "a second scroll must not send the same mount again" }

    // A later commit supersedes the measured layout. Use the latest size.
    d.setProps(child, mapOf("style" to height(720.0)))
    d.commitPending = true
    d.flushForRead()
    check(transactions == 1)
    d.setProps(child, mapOf("style" to height(840.0)))
    d.commitPending = true
    d.flushForRead(send = true)
    check(transactions == 2 && child.box!!.layoutFrame[3] == 840f)

    // Ordinary batch completion also clears the held state.
    d.commitPending = true
    d.flushForRead()
    d.flush()
    val completed = transactions
    d.flushForRead(send = true)
    check(transactions == completed)

    var layouts = 0
    var reenter = false
    d.delegate = object : NNDocumentDelegate {
        override fun didLayout(document: NNDocument) {
            layouts++
            if (reenter) {
                reenter = false
                document.flush()
            }
        }
    }
    // A timer or response body callback can commit repeatedly before its first read.
    // Only the last size should reach the view, once per delivery.
    for (base in listOf(810.0, 820.0)) {
        val sent = transactions
        val before = layouts
        for (i in 1..4) {
            d.setProps(child, mapOf("style" to height(base + i)))
            d.commitPending = true
        }
        check(layouts == before && transactions == sent)
        d.finishFrame()
        check(layouts == before + 1 && transactions == sent + 1)
        check(child.box!!.layoutFrame[3] == (base + 4).toFloat() && !d.commitPending)
    }
    fun frame(h: Double, repeat: Boolean, change: () -> Unit = {}) {
        val before = layouts
        val sent = transactions
        d.setProps(child, mapOf("style" to height(h)))
        d.commitPending = true
        d.flushForRead()
        d.flushForRead()
        check(child.box!!.layoutFrame[3] == h.toFloat() && layouts == before + 1)
        check(transactions == sent)
        check(!d.canSkipEmptyCommit()) { "the frame still owes a mount" }
        change()
        d.finishFrame()
        check(layouts - before == (if (repeat) 2 else 1)) { "unexpected passes for $h: ${layouts - before}" }
        check(transactions == sent + 1)
        check(childFrame.contentEquals(child.box!!.pixelFrame(2f))) { "stale mount for $h" }
        d.flushForRead(send = true)
        check(transactions == sent + 1)
    }
    frame(850.0, false)
    frame(860.0, true) { d.commitPending = true }
    frame(870.0, true) { d.setNeedsFlush() }
    frame(880.0, true) { d.setProps(child, mapOf("style" to height(881.0))) }
    check(child.box!!.layoutFrame[3] == 881f)
    frame(890.0, true) { d.invalidateMeasuredFrame() }
    frame(900.0, true) { d.env = d.env.copy(width = 382.0) }
    frame(910.0, true) { d.formStatesDirty.add(d.createElement("input")) }
    check(d.formStatesDirty.isEmpty())
    frame(920.0, true) { d.formGroupsDirty.add(d.createElement("form")) }
    check(d.formGroupsDirty.isEmpty())
    frame(930.0, true) { d.pendingStarts.add(child) }
    check(d.pendingStarts.isEmpty())
    NNFocus.dialogOpened(d.createElement("dialog"), d)
    frame(940.0, true)
    check(d.pendingDialog?.tries == 2) { "a dialog needs its second attempt to take focus" }
    d.pendingDialog = null
    val observed = mutableListOf<Boolean>()
    NNDocument.layoutObserver = { observed.add(it) }
    try { frame(950.0, false) } finally { NNDocument.layoutObserver = null }
    check(observed == listOf(false, false)) { "changed layout notifications: $observed" }
    val before = layouts
    d.finishFrame()
    check(layouts == before + 1) { "a frame cannot reuse the previous frame's read" }

    // A recursive pass during the read leaves the ordinary final pass intact.
    reenter = true
    d.commitPending = true
    d.flushForRead()
    check(layouts == before + 3)
    d.finishFrame()
    check(layouts == before + 4)

    // The first pass of a virtual list gives its rows a starting-style round.
    // Preserve the second pass there and after a geometry read builds another row.
    val list = d.createElement("div")
    val rows = List(512) { d.createElement("div", mapOf("style" to height(48.0))).also { d.append(it, list) } }
    d.insert(list, root, panel)
    d.setVisibleRect(0.0, 874.0)
    frame(960.0, starting)
    check(list.virtual != null && rows.last().box == null)
    frame(970.0, false)
    frame(980.0, true) {
        d.buildRowAround(rows.last())
        check(rows.last().box != null)
    }
    // A row changing again after the synchronous read must reach the final mount.
    // Use fixed heights here because the host JVM has no Android text measurer.
    frame(990.0, true) { d.setProps(rows.first(), mapOf("style" to height(72.0))) }
    check(rows.first().box!!.layoutFrame[3] == 72f)
    frame(1000.0, false)
    d.dispose()
}

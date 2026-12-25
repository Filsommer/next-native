// Count actual Kotlin mount requests for a deterministic watchlist-shaped tree. This host test has
// no Android renderer. A touched NNBox would call NNMounter.viewFor, which can reuse an existing view.
// No timing assertions. for scope and measurements.
import dev.nextnative.dom.NNAXNode
import dev.nextnative.dom.NNAccessibility
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.NNLazyRows
import dev.nextnative.flight.NNRowKey
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNMountOp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

private val structureStyles = """
{"v":1,"rem":16,"inherited":["color"],"tags":{
 "html":[[1,"",{"display":"block"}]], "body":[[2,"",{"display":"block"}]], "div":[[3,"",{"display":"block"}]],
 "table":[[4,"",{"display":"table","tableLayout":"fixed","width":400}]],
 "tbody":[[5,"",{"display":"table-row-group"}]], "thead":[[6,"",{"display":"table-header-group"}]],
 "tfoot":[[20,"",{"display":"table-footer-group"}]],
 "tr":[[7,"",{"display":"table-row"}]], "td":[[8,"",{"display":"table-cell"}]],
 "colgroup":[[9,"",{"display":"table-column-group"}]], "col":[[10,"",{"display":"table-column","width":80}]]},
 "classes":{
 "viewport":[[11,"",{"height":512,"width":400,"overflowY":"auto"}]],
 "off":[[12,"",{"--native-virtual-list":"off"}]],
 "row":[[13,"",{"display":"flex","flexDirection":"row"}]],
 "slot":[[14,"",{"width":80}]], "value":[[15,"",{"height":64,"backgroundColor":"#222233"}]],
 "chart":[[16,"",{"display":"flex","flexDirection":"row","height":64,"alignItems":"center"}]],
 "bar":[[17,"",{"width":10,"backgroundColor":"#4488ee"}]], "head":[[18,"",{"height":32}]],
 "contents":[[19,"",{"display":"contents"}]]
}}
"""

private class Structure(val count: Int, val table: Boolean, val wrappers: Int, val off: Boolean, val server: Boolean, val contents: Boolean = false) {
    val label = listOf(if (table) "table" else "flex", count, if (contents) "contents" else "w$wrappers",
        if (off) "off" else "auto", if (server) "server" else "client").joinToString("/")
    val document = NNDocument(NNStyleTable(structureStyles.toByteArray()), NNFonts(emptyMap(), null, "", 3f),
        NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val queue = ArrayDeque<Runnable>()
    val ops = ArrayList<NNMountOp>()
    var commits = 0
    val seen = HashSet<NNBox>()
    val viewport: NNElement
    val list: NNElement
    val built get() = list.virtual?.builtCount ?: count
    val boxes get() = list.box!!.let { if (it.kind == NNBox.Kind.VIRTUAL) it.rowBoxes else it.items }

    fun drain() {
        var n = 0
        while (queue.isNotEmpty()) { check(n++ < 512) { "$label failed to settle" }; queue.removeFirst().run() }
    }

    private fun style(property: String, value: NNValue) = NNValue.Obj(mapOf(property to value))

    init {
        document.schedule = { queue.add(it) }
        document.onTransaction = { t ->
            commits++
            ops.addAll(t.ops)
            for (op in t.ops) {
                seen.add(op.box)
                op.children?.let { seen.addAll(it) }
            }
        }
        fun node(tag: String, cls: String = "", kids: List<NNNode.Element> = emptyList(), id: String = "", height: Int = 0): NNNode.Element {
            val props = buildMap {
                if (cls.isNotEmpty()) put("className", NNValue.Str(cls))
                if (id.isNotEmpty()) put("id", NNValue.Str(id))
                if (height > 0) put("style", style("height", NNValue.Number(height.toDouble())))
            }
            return NNNode.Element(tag, null, props, kids)
        }
        // Five value slots, with a six-bar sparkline in the last slot. Empty nested blocks add only layout depth.
        val rows = List(count) { i ->
            val cells = List(5) { c ->
                var item = if (c == 4) node("div", "chart", List(6) { node("div", "bar", height = 8 + (it * 7 + i) % 40) })
                    else node("div", "value", id = "v$i-$c")
                repeat(wrappers) { item = node("div", if (contents) "contents" else "", listOf(item)) }
                if (table) node("td", kids = listOf(item)) else node("div", "slot", listOf(item))
            }
            if (table) node("tr", kids = cells, id = "r$i") else node("div", "row", cells, "r$i")
        }
        val group = node(if (table) "tbody" else "div", if (off) "off" else "", rows, "list")
        val content = if (table) node("table", kids = listOf(
            node("colgroup", kids = List(5) { node("col") }),
            node("thead", kids = listOf(node("tr", kids = List(5) { node("td", "head") }))), group
        )) else group
        val root = node("html", kids = listOf(node("body", kids = listOf(node("div", "viewport", listOf(content), "viewport")))))
        fun emit(n: NNNode.Element): NNElement = document.createElement(n.tag, n.props).also { e ->
            for (child in n.children) document.append(emit(child as NNNode.Element), e)
        }
        document.setRoot(if (server) NNTreeRenderer(document).render(listOf(root)).root!! else emit(root))
        document.setVisibleRect(0.0, 874.0)
        document.flush()
        drain()
        list = document.element("list")!!
        viewport = document.element("viewport")!!
    }

    fun frames(): Map<NNBox, List<Float>> {
        val frames = HashMap<NNBox, List<Float>>()
        fun visit(b: NNBox) {
            frames[b] = b.layoutFrame.toList()
            b.items.forEach(::visit)
            b.rowBoxes.forEach(::visit)
        }
        visit(document.root!!.box!!)
        return frames
    }

    fun update(name: String, change: () -> Unit) {
        val before = frames()
        val previous = document.flushes
        ops.clear()
        commits = 0
        change()
        drain()
        val after = frames()
        val changed = after.count { (b, frame) -> before[b] != frame }
        val nextY = document.element("r2")!!.box!!.layoutFrame[1]
        println("$label $name built=$built flushes=${document.flushes - previous} commits=$commits " +
            "changed=$changed ops=${ops.size} paint=${ops.count { it.paint != null }} geometry=${ops.count { it.geometry }} nextY=$nextY")
        if (name == "resize") {
            check(changed > 0 && nextY == 144f) { "$label growing a cell by 16px must move the next row by 16px" }
        } else {
            check(before == after && nextY == 128f) { "$label $name changed geometry or box identity" }
            if (name == "paint") check(ops.size == 1 && ops[0].box === document.element("v1-0")!!.box && ops[0].paint != null) {
                "$label isolated background change touched ${ops.size} boxes"
            }
            if (name == "batch") check(commits == 1 && ops.size == built && ops.all { it.paint != null }) {
                "$label batching one changed cell per row touched ${ops.size} boxes for $built built rows"
            }
        }
    }

    private fun change(e: NNElement, prop: String, value: NNValue) {
        document.setProps(e, mapOf("style" to style(prop, value)))
    }

    fun probe(): Int {
        val virtual = list.virtual != null
        val launchBoxes = frames().size
        println("$label virtual=$virtual built=$built rows=${boxes.size} frames=$launchBoxes seen=${seen.size} height=${list.box!!.layoutFrame[3]}")
        check(virtual == (count >= 64 && !off)) { "$label wrong virtualization" }
        check(if (virtual) built in 8 until count else boxes.size == count)
        val row0 = document.element("r0")!!.box!!
        val rowHeight = row0.layoutFrame[3]
        check(rowHeight == 64f) { "$label row height $rowHeight" }
        var high = built
        ops.clear()
        val end = count * 64 - 512 + if (table) 32 else 0
        val positions = (0 until end step 64).toList()
        for (y in positions.drop(1) + end + positions.asReversed()) {
            document.setScrollOffset(viewport.box!!, null, y.toFloat())
            drain()
            if (built > high) high = built
            val start = y - if (table) 32 else 0
            for (i in maxOf(start, 0) / 64..minOf(count - 1, (start + 511) / 64)) {
                val row = document.element("r$i")?.box
                check(row != null && row.layoutFrame[1] == i * 64f) { "$label missing or displaced row $i at $y, got ${row?.layoutFrame?.toList()}" }
            }
        }
        println("$label scroll high=$high seen=${seen.size} ops=${ops.size} measured=${list.virtual?.measuredRows}")
        if (virtual) {
            check(high < count && list.virtual!!.measuredRows == count)
            // Every row has the same shape. Recycling should touch fewer identities than one set per row.
            val perRow = 17 + if (contents) 0 else 5 * wrappers
            check(seen.size < perRow * count) { "$label built a fresh set of boxes on every row" }
        } else check(ops.isEmpty()) { "$label scrolling a fully built list needlessly posted mounts" }
        val target = document.element("v1-0")!!
        val background = NNValue.Str("#117755")
        update("paint") { change(target, "backgroundColor", background) }
        if (!server) update("batch") {
            for (i in 0 until count) change(document.element("v$i-1")!!, "backgroundColor", NNValue.Str("#774411"))
        }
        update("inherited") { change(list, "color", NNValue.Str("#0055aa")) }
        update("resize") {
            val resized = NNValue.Obj(mapOf("height" to NNValue.Number(80.0), "backgroundColor" to background))
            document.setProps(target, mapOf("style" to resized))
        }
        return launchBoxes
    }
}

// An accessibility query reads the mounted rows. Each place still belongs to the whole
// collection, including row groups before and after the virtual window.
private fun accessibleRows() {
    val styles = NNStyleTable(structureStyles.toByteArray())
    for (table in listOf(false, true)) for (count in listOf(63, 64, 4096)) {
        val d = NNDocument(styles, NNFonts(emptyMap(), null, "", 3f),
            NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val queue = ArrayDeque<Runnable>()
        d.schedule = { queue.add(it) }
        fun node(tag: String, kids: List<NNNode> = emptyList(), role: String = "", name: String = "", cls: String = "") =
            NNNode.Element(tag, null, buildMap {
                if (role.isNotEmpty()) put("role", NNValue.Str(role))
                if (name.isNotEmpty()) put("aria-label", NNValue.Str(name))
                if (cls.isNotEmpty()) put("className", NNValue.Str(cls))
            }, kids)
        fun row(i: Int): NNNode {
            val item = node(if (table) "td" else "div", role = if (table) "cell" else "listitem", name = "Item $i", cls = "value")
            return node(if (table) "tr" else "div", listOf(item))
        }
        var parsed = 0
        val rows = if (count < 4096) List(count, ::row) else listOf(NNNode.LazyRows(NNLazyRows(IntArray(count),
            listOf(NNRowKey(if (table) "tr" else "div", ""))) { parsed++; row(it) }))
        val group = node(if (table) "tbody" else "div", rows, if (table) "rowgroup" else "list")
        fun band(tag: String) = node(tag, listOf(node("tr", listOf(node("td", name = tag, cls = "head")))))
        val root = if (table) node("table", listOf(band("tfoot"), group, band("thead"))) else group
        d.setRoot(NNTreeRenderer(d).render(listOf(node("html", listOf(node("body", listOf(root)))))).root!!)
        for (y in listOf(0, (count - 8) * 64, 0)) {
            d.setVisibleRect(y.toDouble(), y + 512.0)
            d.flush()
            var steps = 0
            while (queue.isNotEmpty()) { check(++steps < 512); queue.removeFirst().run() }
            val before = parsed
            val nodes = ArrayList<NNAXNode>()
            fun visit(n: NNAXNode) { nodes.add(n); n.children.forEach(::visit) }
            NNAccessibility.tree(d).forEach(::visit)
            val items = nodes.filter { it.name.startsWith("Item ") }
            val label = "virtual accessibility: table=$table n=$count y=$y"
            check(parsed == before && items.isNotEmpty() && (if (count < 64) items.size == count else items.size < count)) { "$label parse $before to $parsed, nodes ${items.size}" }
            check(items.any { it.name == "Item " + (if (y == 0) 0 else count - 4) }) { "$label stale window" }
            for (item in items) {
                val pos = item.name.removePrefix("Item ").toInt() + 1
                check(if (table) item.cell?.get(0) == pos else item.posInSet == pos && item.setSize == count) { "$label item $pos" }
            }
            if (table) {
                check(nodes.single { it.role == "table" }.grid?.get(0) == count + 2) { label }
                check(nodes.single { it.name == "tfoot" }.cell?.get(0) == count + 1) { "$label footer" }
            }
        }
    }
}


fun main() {
    NNYogaNative.load(3f)
    accessibleRows()
    for (table in listOf(false, true)) {
        for (count in listOf(63, 64, 76)) Structure(count, table, 2, false, false).probe()
        Structure(76, table, 2, true, false).probe()
        val plain = Structure(76, table, 0, false, false).probe()
        val contents = Structure(76, table, 2, false, false, contents = true).probe()
        check(plain == contents) { "display:contents added boxes ($contents vs $plain, table=$table)" }
        Structure(76, table, 2, false, true).probe()
    }
    println("ScrollStructure: all checks passed")
}

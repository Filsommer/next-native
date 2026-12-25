// Real text shaping in app_process. Mirrors the returning-value check in ios/Tests/DOM.
import dev.nextnative.dom.NNDocument
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.math.round

fun main() {
    android.os.Looper.prepareMainLooper()
    testControlContext()
    NNYogaNative.load(1f)
    checkPressedText()
    checkNumberAndButton()
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{"html":[[1,"",{"display":"block"}]],"div":[[1,"",{"display":"block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    val root = d.createElement("html", emptyMap())
    val row = d.createElement("div", emptyMap())
    val label = d.createText("A ")
    val price = d.createText("1")
    d.append(label, row); d.append(price, row); d.append(row, root); d.setRoot(root)
    d.flush()
    fun rendered() = String(checkNotNull(row.box?.text).text)
    d.setText(price, "9999"); d.flush()
    d.setText(price, "1"); d.flush()
    val short = row.box?.text
    d.setText(price, "9999"); d.flush()
    check(rendered() == "A 9999")
    d.setText(price, "1"); d.setText(label, "B "); d.flush()
    check(row.box?.text !== short && rendered() == "B 1")
    d.setText(price, "9999"); d.flush()
    val prior = row.box?.text
    d.setText(price, "1"); d.flush()
    d.setText(price, "9999"); d.setProps(row, mapOf("style" to NNValue.Obj(mapOf("fontSize" to NNValue.Number(28.0))))); d.flush()
    check(row.box?.text !== prior && rendered() == "B 9999")
    d.setText(price, "1234"); d.flush()
    check(rendered() == "B 1234")
    // Identical digits occur twice. The second leaf changes without altering the
    // old layout or inheriting a stale width, even at a wrapping constraint.
    d.setText(label, "12.34 "); d.setText(price, "10.00"); d.flush()
    d.setText(price, "12.34"); d.flush()
    val both = checkNotNull(row.box?.text)
    d.setText(price, "96.01"); d.flush()
    val edited = checkNotNull(row.box?.text)
    check(both.string == "12.34 12.34" && edited.string == "12.34 96.01")
    val widths = listOf(50f, 400f, 90f)
    val sizes = widths.map { edited.measure(it) }
    d.setText(label, "X "); d.setText(label, "12.34 "); d.flush()
    val rebuilt = checkNotNull(row.box?.text)
    check(edited !== rebuilt && sizes == widths.map { rebuilt.measure(it) })
    d.setText(price, "97.01"); d.flush()
    d.setText(price, "98.01"); d.setText(price, "99.01"); d.flush()
    check(rendered() == "12.34 99.01")
    d.setText(price, "98,01"); d.flush()
    check(rendered() == "12.34 98,01")
    val sibling = d.createElement("div")
    d.append(sibling, root)
    val span = d.createElement("span")
    d.append(d.createText(" end"), span)
    d.append(span, row)
    d.flush()
    val runs = checkNotNull(row.box?.text)
    fun resize(width: Double, height: Double) {
        d.setProps(row, mapOf("style" to NNValue.Obj(mapOf("fontSize" to NNValue.Number(28.0),
            "width" to NNValue.Number(width), "height" to NNValue.Number(height)))))
        d.commitPending = true
        d.flushForRead()
    }
    val before = d.styleComputes
    resize(100.0, 72.0)
    check(row.box?.text === runs && d.styleComputes == before + 1)
    check(runs.measure(100f).second > runs.measure(400f).second)
    check(sibling.box!!.layoutFrame[1] == 72f && row.box!!.layoutFrame[2] == 100f)
    d.setText(price, "10.00")
    resize(300.0, 91.0)
    check(rendered() == "12.34 10.00 end" && sibling.box!!.layoutFrame[1] == 91f)
    d.setProps(span, mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Str("inherit")))))
    resize(240.0, 64.0)
    resize(220.0, 48.0)
    check(span.style!![dev.nextnative.style.NNProp.height].number == 48.0)

    // A changed leaf invalidates both ancestors. Its clean sibling moves
    // without rebuilding its descendants. Then edit both before one read.
    val outer = d.createElement("div")
    val active = d.createElement("div")
    val editedLeaf = d.createText("hot")
    val kept = d.createElement("div")
    val nested = d.createElement("div")
    val cold = d.createText("cold")
    d.append(editedLeaf, active); d.append(cold, nested); d.append(nested, kept)
    d.append(active, outer); d.append(kept, outer); d.append(outer, root)
    d.flush()
    fun read() { d.commitPending = true; d.flushForRead() }
    fun frames() = listOf(outer, active, kept, nested).flatMap { it.box!!.layoutFrame.toList() }
    val start = kept.box!!.layoutFrame[1]
    d.setText(editedLeaf, "long text ".repeat(30)); read()
    check(kept.box!!.layoutFrame[1] > start && kept.box!!.reusedLayouts > 0) { "clean branch was not retained" }
    val moved = frames()
    d.flush()
    check(moved == frames())
    d.setText(editedLeaf, "short"); d.setText(cold, "updated ".repeat(25)); read()
    check(kept.box!!.layoutFrame[1] == start && nested.box!!.text!!.string.startsWith("updated"))
    val bothChanged = frames()
    d.flush()
    check(bothChanged == frames())
    for (n in 0..15) {
        d.setProps(active, mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(24.0 + n * 0.3)))))
        read()
        val snapshot = frames()
        d.flush()
        check(snapshot == frames()) { "fractional displacement $n" }
    }
    d.append(d.createText(" more"), nested); d.setText(editedLeaf, "changed"); read()
    check(nested.box!!.text!!.string.endsWith("more"))
    checkLeafPaint(table)
    checkFlexPaint()
    checkAncestorTextPaint()
    checkNestedHeights(table)
    println("RecurringText: all checks passed")
}

// A flex button lays bare text out in an anonymous item. Read the actual
// run after each state change, without a second flush hiding stale paint.
private fun checkPressedText() {
    val failures = mutableListOf<String>()
    for (display in listOf("block", "flex", "inline-flex")) {
        val table = NNStyleTable("""{"v":1,"rem":16,
            "tags":{"html":[[1,"",{"display":"block"}]],"body":[[1,"",{"display":"block"}]],
                    "button":[[1,"",{"display":"$display","width":200,"height":40,"color":"#0000ff"}],
                              [2,"active",{"color":"#ff0000"}]]}}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = {}
        val root = d.createElement("html")
        val page = d.createElement("body")
        val button = d.createElement("button")
        d.append(d.createText("Pay"), button); d.append(button, page); d.append(page, root)
        d.setRoot(root); d.flush()
        fun verify(phase: String, expected: Int) {
            val box = checkNotNull(button.box)
            val laid = checkNotNull(box.laid ?: box.items.single().laid)
            val color = laid.paints[laid.segRun.first()].color
            if (color != expected) failures.add("$display $phase: ${color.toUInt().toString(16)}")
        }
        verify("initial", 0xff0000ff.toInt())
        d.setPressed(button, true)
        verify("pressed", 0xffff0000.toInt())
        d.setPressed(button, false)
        verify("released", 0xff0000ff.toInt())
    }
    check(failures.isEmpty()) { failures.joinToString() }
}

// A block can start its ancestor's first formatted line without having any
// pseudo rules of its own. A color edit must preserve the styled range.
private fun checkAncestorTextPaint() {
    val failures = mutableListOf<String>()
    NNYogaNative.setScale(3f)
    for (pseudo in listOf("first-letter", "first-line")) {
        val table = NNStyleTable("""{"v":1,"rem":16,
            "tags":{"html":[[1,"",{"display":"block"}]],"div":[[1,"",{"display":"block"}]]},
            "classes":{"anc":[[183,"$pseudo",{"color":"#008000","fontSize":32}]]}}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 375.0, height = 812.0))
        d.schedule = {}
        fun color(value: String) = mapOf("style" to NNValue.Obj(mapOf("color" to NNValue.Str(value))))
        val root = d.createElement("html")
        val parent = d.createElement("div", mapOf("className" to NNValue.Str("anc")))
        val row = d.createElement("div", color("#0000ff"))
        val sibling = d.createElement("div")
        d.append(d.createText("Hello world"), row)
        d.append(row, parent); d.append(sibling, parent); d.append(parent, root)
        d.setRoot(root)
        d.flush()
        val bottom = row.box!!.laid!!.lineGeom[2]
        val top = sibling.box!!.layoutFrame[1]
        fun verify(base: Int, phase: String) {
            val laid = row.box!!.laid!!
            val styled = if (pseudo == "first-letter") 1 else laid.text.size
            for (i in laid.text.indices) {
                val seg = laid.segRun.indices.first { i in laid.segStart[it] until laid.segEnd[it] }
                val paint = laid.paints[laid.segRun[seg]]
                if (paint.color != (if (i < styled) 0xff008000.toInt() else base) ||
                    paint.textSize != (if (i < styled) 96f else 48f)) {
                    failures.add("::$pseudo $phase at $i: ${paint.color.toUInt().toString(16)} ${paint.textSize}px")
                    break
                }
            }
            if (laid.lineGeom[2] != bottom || sibling.box!!.layoutFrame[1] != top) {
                failures.add("::$pseudo $phase bottom $bottom -> ${laid.lineGeom[2]}, sibling $top -> ${sibling.box!!.layoutFrame[1]}")
            }
        }
        verify(0xff0000ff.toInt(), "initial")
        d.setProps(row, color("#ff0000")); d.flush()
        verify(0xffff0000.toInt(), "repaint")
    }
    check(failures.isEmpty()) { failures.joinToString() }
}

// Even with a collapsed margin, all four edges must round at the new
// absolute position. The zero-margin case stays cached on a full flush too.
private fun checkNestedHeights(table: NNStyleTable) {
    val failures = mutableListOf<String>()
    for (scale in listOf(1f, 3f)) {
        NNYogaNative.setScale(scale)
        val leaf = if (scale == 1f) 30.4 else 30.2
        for (margin in listOf(3.0, 0.0)) {
            val d = NNDocument(table, NNFonts(emptyMap(), null, "", scale), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
            d.schedule = {}
            fun style(key: String, value: Double) = mapOf("style" to NNValue.Obj(mapOf(key to NNValue.Number(value))))
            val root = d.createElement("html")
            val hot = d.createElement("div", style("height", 20.0))
            d.append(d.createText("hot"), hot)
            d.append(hot, root)
            val branch = List(4) { d.createElement("div") }
            d.setProps(branch[2], style("marginBottom", margin))
            d.setProps(branch[3], style("height", leaf))
            branch.forEachIndexed { i, el -> d.append(el, if (i == 0) root else branch[i - 1]) }
            d.setRoot(root)
            d.flush()
            fun heights() = branch.map { NNFormsBridge.geometry(it, d, true)["height"] as Double }
            for (top in listOf(20.2, 20.0)) {
                d.setProps(hot, style("height", top))
                d.commitPending = true
                d.flushForRead()
                val read = heights()
                d.finishFrame()
                val frame = heights()
                d.flush()
                val full = heights()
                val expected = (round((top + leaf) * scale) - round(top * scale)) / scale
                if (read != full || frame != full || full.any { abs(it - expected) > 0.001 }) {
                    failures.add("${scale}x top=$top margin=$margin read=$read frame=$frame full=$full expected=$expected")
                }
            }
        }
    }
    check(failures.isEmpty()) { failures.joinToString() }
}

// Matching UIKit test in ios/tests/DOM. A failed second leaf must force
// the whole batch back through the normal walk before a geometry read.
private fun checkLeafPaint(table: NNStyleTable) {
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    fun style(color: String, height: Double = 32.0) = mapOf("style" to NNValue.Obj(mapOf(
        "width" to NNValue.Number(128.0), "height" to NNValue.Number(height),
        "color" to NNValue.Str(color), "backgroundColor" to NNValue.Str("#123456"), "opacity" to NNValue.Number(0.75))))
    val root = d.createElement("html")
    val rows = List(2) { d.createElement("div", style("#ffffff")) }
    val prices = rows.map { row -> d.createText("300").also { d.append(it, row); d.append(row, root) } }
    d.setRoot(root)
    d.flush()
    fun read() { d.commitPending = true; d.flushForRead() }
    fun shown(i: Int) = String(rows[i].box!!.laid!!.text)
    val visits = d.styleVisits
    val previous = rows[0].box!!.laid!!
    for (n in 301..303) {
        prices.forEach { d.setText(it, n.toString()) }
        read()
        check(shown(0) == "$n" && shown(1) == "$n") { "fixed text $n" }
        d.finishFrame()
    }
    check(String(previous.text) == "300")
    val beforeColor = d.styleVisits
    d.setProps(rows[0], style("#ff0000")); d.flush()
    check(d.styleVisits == beforeColor && rows[0].box!!.laid!!.paints.first().color == 0xffff0000.toInt())
    d.setText(prices[0], "Bid"); d.flush()
    check(shown(0) == "Bid")
    d.setText(prices[0], "304"); d.setText(prices[1], "many words ".repeat(2)); read()
    check(d.styleVisits > visits && shown(0) == "304" && rows[1].box!!.laid!!.lineGeom.size > 5)
    d.finishFrame()
    d.setText(prices[0], "305"); d.setProps(rows[0], style("#ffffff", 52.0)); read()
    check(shown(0) == "305" && rows[1].box!!.layoutFrame[1] == 52f)
    d.finishFrame()

    val list = d.createElement("div", mapOf("data-native-virtual-list" to NNValue.Str("on")))
    val cells = List(76) {
        val row = d.createElement("div", style("#ffffff"))
        d.createText("300").also { d.append(it, row); d.append(row, list) }
    }
    d.append(list, root); d.flush()
    cells.forEach { d.setText(it, "301") }; d.flush()
    cells.asReversed().forEach { d.setText(it, "302") }; d.flush()
    check(list.virtual != null && cells.last().parent?.box == null &&
        cells.first().parent?.box?.text?.string == "302") { "mounted virtual prices update" }
    d.buildRowAround(cells.last(), measurePrefix = false)
    check(cells.last().parent?.box?.text?.string == "302") { "revealed price is current" }
}

// Mirrors the nowrap flex and mixed commit tests in ios/Tests/DOM.
private fun checkFlexPaint() {
    val table = NNStyleTable("""{"v":1,"rem":16,
        "tags":{"html":[[1,"",{"display":"flex"}]],"small":[[1,"",{"display":"block","whiteSpace":"nowrap","fontVariantNumeric":"tabular-nums","height":32}]]},
        "classes":{"gain":[[10,"",{"color":"#008000"}]],"loss":[[10,"",{"color":"#ff0000"}]],"wide":[[10,"",{"width":170}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    fun css(name: String) = mapOf("className" to NNValue.Str(name))
    val root = d.createElement("html")
    val label = d.createElement("small", css("gain"))
    val value = d.createText("22.22")
    val after = d.createElement("small")
    d.append(value, label); d.append(label, root); d.append(d.createText("USD"), after); d.append(after, root)
    d.setRoot(root); d.flush()
    val x = after.box!!.layoutFrame[0]
    val visits = d.styleVisits
    val old = label.box!!.laid!!
    fun shown() = String(label.box!!.laid!!.text)
    d.setText(value, "33.33"); d.setProps(label, css("loss")); d.flush()
    check(label.box!!.laid!!.paints.first().color == 0xffff0000.toInt() &&
        shown() == "33.33" && String(old.text) == "22.22" && after.box!!.layoutFrame[0] == x) { "flex text and color class" }
    d.setProps(label, css("gain")); d.setText(value, "44.44"); d.flush()
    check(label.box!!.laid!!.paints.first().color == 0xff008000.toInt() && shown() == "44.44")
    d.setText(value, "+222222.22%"); d.flush()
    check(d.styleVisits > visits && after.box!!.layoutFrame[0] > x) { "flex intrinsic width fallback" }
    d.setText(value, "+333333.33%"); d.setProps(label, css("wide")); d.flush()
    check(after.box!!.layoutFrame[0] == 170f && shown() == "+333333.33%")
    fun mixed(title: String, digits: String) {
        d.setProps(after, mapOf("title" to NNValue.Str(title)))
        d.setText(value, digits)
    }
    mixed("one", "+444444.44%"); d.flush()
    val box = label.box!!
    val snapshot = box.laid!!
    mixed("two", "+555555.55%")
    box.restoreText()
    check(!NNYogaNative.isDirty(box.yoga) && shown() == "+555555.55%" && String(snapshot.text) == "+444444.44%")
    d.flush()
    mixed("three", "+777.77%"); d.flush()
    check(shown() == "+777.77%" && after.box!!.layoutFrame[0] == 170f)
}

// A formatted price and an unrelated button change in one commit.
// A wider number must also reposition the button.
private fun checkNumberAndButton() {
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
        "html":[[1,"",{"display":"flex"}]],
        "span":[[1,"",{"display":"block","fontVariantNumeric":"tabular-nums"}]],
        "button":[[1,"",{"display":"block","height":32}],[2,"active",{"opacity":0.5}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    val root = d.createElement("html")
    val label = d.createElement("span")
    val price = d.createText("22,222.22")
    val button = d.createElement("button")
    d.append(price, label); d.append(label, root); d.append(d.createText("Pay"), button); d.append(button, root)
    d.setRoot(root); d.flush()
    d.setText(price, "33,333.33"); d.flush() // establish the run offset
    d.setPressed(button, true)
    val visits = d.styleVisits
    val old = label.box!!.laid!!
    val x = button.box!!.layoutFrame[0]
    val color = button.style!![dev.nextnative.style.NNProp.backgroundColor]
    d.setText(price, "44,444.44")
    d.setProps(button, mapOf("style" to NNValue.Obj(mapOf("backgroundColor" to NNValue.Str("#123456")))))
    d.flush()
    fun shown() = String(label.box!!.laid!!.text)
    check(shown() == "44,444.44" && String(old.text) == "33,333.33")
    check(button.style!![dev.nextnative.style.NNProp.backgroundColor] != color &&
        button.style!![dev.nextnative.style.NNProp.opacity].number == 0.5 && button.box!!.layoutFrame[0] == x)
    d.setPressed(button, false)
    check(button.style!![dev.nextnative.style.NNProp.opacity].number == 1.0)
    d.setText(price, "55,555.55")
    d.setProps(button, mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(52.0)))))
    d.flush()
    check(shown() == "55,555.55" && button.box!!.layoutFrame[3] == 52f && d.styleVisits > visits)
    d.setText(price, "66,666.66"); d.setText(price, "777,777.77"); d.flush()
    check(shown() == "777,777.77" && button.box!!.layoutFrame[0] > x)
}

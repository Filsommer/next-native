// Percentage heights in table cells (the twin of the DOM suite's table-cell-percent-height block): definite for a length
// cell height, or a table height that is not auto and a row that grew (Blink's ComputeCellBlockSize), the percentage
// rows' share and which row groups grow. Numbers: Chrome 158's.
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

object TableCellPercent {
    @JvmStatic fun main(args: Array<String>) {
        NNYogaNative.load(2f)
        val d = NNDocument(NNStyleTable("""{"v": 1, "rem": 16, "inherited": ["verticalAlign"], "tags": {"html": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
            "table": [[1, "", {"display": "table"}]], "thead": [[1, "", {"display": "table-header-group"}]], "tbody": [[1, "", {"display": "table-row-group"}]],
            "tfoot": [[1, "", {"display": "table-footer-group"}]], "tr": [[1, "", {"display": "table-row"}]], "td": [[1, "", {"display": "table-cell"}]]},
            "classes": {"off": [[6, "", {"--native-virtual-list": "off"}]], "pad": [[5, "", {"paddingTop": 10}]]}}""".toByteArray()),
            NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = { }
        fun style(s: Map<String, Any>) = NNValue.Obj(s.mapValues { (_, v) -> if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble()) })
        fun e(tag: String, s: Map<String, Any> = emptyMap(), kids: List<NNElement> = emptyList()) =
            d.createElement(tag, mapOf("style" to style(s))).also { x -> for (k in kids) d.append(k, x) }
        fun b(w: Double, h: Double) = e("div", mapOf("width" to w, "height" to h))
        fun kid(vararg s: Pair<String, Any>) = e("div", mapOf(*s), listOf(b(20.0, 20.0)))
        fun td(s: Map<String, Any>, vararg kids: NNElement) = e("td", s, kids.toList())
        fun td(vararg kids: NNElement) = td(emptyMap(), *kids)
        fun tr(cells: List<NNElement>, vararg s: Pair<String, Any>) = e("tr", mapOf(*s), cells)
        fun table(s: Map<String, Any>, vararg rows: NNElement) = e("table", mapOf<String, Any>("width" to 200) + s, listOf(e("tbody", emptyMap(), rows.toList())))
        fun tall() = td(b(10.0, 60.0))
        val none = emptyMap<String, Any>()
        // shadcn's calendar day: `mt-2 aspect-square h-full w-full` in an auto row
        val days = List(7) { kid("aspectRatio" to "1", "width" to "100%", "height" to "100%", "marginTop" to 8) }
        val week = tr(days.map { td(it) })
        val k2 = kid("height" to "100%"); val c2 = td(k2)
        val k3 = kid("height" to "50%")
        val k4 = kid("height" to "100%"); val r4 = tr(listOf(td(k4)), "height" to 50)
        val k5 = kid("height" to "100%"); val k6 = kid("height" to "100%"); val k7 = kid("height" to "100%"); val k8 = b(20.0, 20.0); val c8 = td(mapOf("verticalAlign" to "middle"), k8)
        val r9 = listOf(tr(listOf(td(b(20.0, 20.0))), "height" to "30%"), tr(listOf(td(b(20.0, 20.0))), "height" to "60%"), tr(listOf(td(b(20.0, 20.0)))))
        val r10 = List(2) { tr(listOf(td(b(20.0, 20.0))), "height" to "80%") }
        val r11 = listOf(10.0, 20.0, 20.0, 10.0).map { tr(listOf(td(b(20.0, it)))) }
        val k12 = kid("height" to "100%", "marginTop" to 8, "marginBottom" to 4); val r12 = tr(listOf(td(k12)))
        val k13 = kid("height" to "100%"); val k14 = kid("height" to "100%")
        val k15 = e("div", mapOf("maxHeight" to "50%"), listOf(b(20.0, 40.0)))
        val k17 = kid("height" to "50%"); val c17 = td(mapOf("height" to 100, "verticalAlign" to "middle"), k17)
        val k16 = kid("height" to "100%"); val c16 = td(k16); val t16 = table(none, tr(listOf(c16)))
        d.setRoot(e("html", none, listOf(
            table(mapOf("width" to 203), week), table(none, tr(listOf(c2, tall()))), table(none, tr(listOf(td(mapOf("height" to 50), k3)))), table(none, r4),
            table(none, tr(listOf(td(mapOf("height" to "100%"), k5), tall()))), table(mapOf("height" to 200), tr(listOf(td(k6)))),
            table(none, tr(listOf(td(mapOf("height" to 100, "verticalAlign" to "middle"), k7), tall()))), table(none, tr(listOf(c8, tall()))),
            table(mapOf("height" to 200), *r9.toTypedArray()), table(mapOf("height" to 200), *r10.toTypedArray()),
            e("table", mapOf("width" to 200, "height" to 200), listOf(e("thead", none, listOf(r11[0])), e("tbody", none, listOf(r11[1], r11[2])), e("tfoot", none, listOf(r11[3])))),
            table(none, r12), e("div", mapOf("display" to "table", "width" to 200), listOf(e("div", mapOf("display" to "table-cell"), listOf(k13)), e("div", mapOf("display" to "table-cell"), listOf(b(10.0, 60.0))))),
            table(none, tr(listOf(td(table(mapOf("height" to "100%"), tr(listOf(td(k14))))), td(b(10.0, 90.0))))),
            table(none, tr(listOf(td(k15), tall()))), table(none, tr(listOf(c17))), t16)))
        d.flush()
        var failures = 0
        fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL: tcph $what") } }
        fun y(x: NNElement) = x.box!!.layoutFrame[1]
        fun h(x: NNElement) = x.box!!.layoutFrame[3]
        fun near(a: Float, b: Double) = abs(a - b) < 0.6
        check(near(h(week), 37.0) && days.all { near(it.box!!.layoutFrame[2], 29.0) && near(h(it), 29.0) && near(y(it), 8.0) }, "calendar week ${h(week)}, day ${h(days[0])} at ${y(days[0])} (Chrome: 37, 29 at 8)")
        check(near(h(k2), 20.0) && near(h(c2), 60.0), "h-full beside a taller cell: ${h(k2)} in ${h(c2)} (Chrome 20 in 60)")
        check(near(h(k3), 25.0), "h-1/2 in a 50 px cell: ${h(k3)} (Chrome 25)")
        check(near(h(k4), 20.0) && near(h(r4), 50.0), "h-full in a 50 px row: ${h(k4)} in ${h(r4)} (Chrome 20 in 50)")
        check(near(h(k5), 20.0), "h-full in an h-full cell of an auto table: ${h(k5)} (Chrome 20)")
        check(near(h(k6), 200.0), "h-full in a 200 px table: ${h(k6)} (Chrome 200)")
        check(near(h(k7), 100.0) && near(y(k7), 0.0), "h-full in a middle-aligned 100 px cell: ${h(k7)} at ${y(k7)} (Chrome 100 at 0)")
        check(near(y(k8), 20.0), "a middle-aligned box: ${y(k8)} (Chrome 20)")
        check(r9.zip(listOf(60.0, 120.0, 20.0)).all { (r, x) -> near(h(r), x) }, "rows 30 % / 60 % / auto of 200: ${r9.map { h(it) }} (Chrome 60, 120, 20)")
        check(r10.zip(listOf(160.0, 40.0)).all { (r, x) -> near(h(r), x) }, "rows 80 % / 80 % of 200: ${r10.map { h(it) }} (Chrome 160, 40)")
        check(r11.zip(listOf(10.0, 90.0, 90.0, 10.0)).all { (r, x) -> near(h(r), x) }, "head, body, foot of a 200 px table: ${r11.map { h(it) }} (Chrome 10, 90, 90, 10)")
        check(near(h(r12), 32.0) && near(y(k12), 8.0) && near(h(k12), 20.0), "margins beside h-full: ${h(k12)} at ${y(k12)} in ${h(r12)} (Chrome 20 at 8 in 32)")
        check(near(h(k13), 20.0), "h-full in a display: table-cell div: ${h(k13)} (Chrome 20)")
        check(near(h(k14), 20.0), "h-full in a 100 % table in an auto cell: ${h(k14)} (Chrome 20)")
        check(near(h(k15), 40.0), "max-h-1/2 in an auto cell: ${h(k15)} (Chrome 40)")
        check(near(h(k17), 50.0) && near(y(k17), 25.0) && near(h(c17), 100.0), "h-1/2 in a middle-aligned 100 px cell: ${h(k17)} at ${y(k17)} in ${h(c17)} (Chrome 50 at 25 in 100)")
        // a style applied again to an aligned cell (its top padding its own again) keeps the alignment
        val tops = arrayListOf(y(k8))
        for (cls in listOf("pad", "", "pad")) { d.setProps(c8, mapOf("className" to NNValue.Str(cls))); d.flush(); tops.add(y(k8)) }
        check(tops.zip(listOf(20.0, 25.0, 20.0, 25.0)).all { (a, x) -> near(a, x) }, "middle alignment through padding changes: $tops (Chrome 20, 25, 20, 25)")
        // the definiteness follows the table's and the cell's height
        val heights = arrayListOf(h(k16))
        for ((x, s) in listOf(t16 to mapOf("width" to 200, "height" to 80), t16 to mapOf("width" to 200), c16 to mapOf("height" to 50), c16 to none)) {
            d.setProps(x, mapOf("style" to style(s)))
            d.flush()
            heights.add(h(k16))
        }
        check(heights.zip(listOf(20.0, 80.0, 20.0, 50.0, 20.0)).all { (a, x) -> near(a, x) }, "table height 80, auto, cell height 50, auto: $heights (Chrome 20, 80, 20, 50, 20)")
        // the absolute descendants of an aligned cell with percentage content resolve against the cell as it is (the
        // content box only moves; Chrome: scripts/gen3.py, gen4.py)
        fun absolute(vararg s: Pair<String, Any>) = e("div", mapOf("position" to "absolute", *s))
        val cellStyle = mapOf("position" to "relative", "height" to 100, "paddingTop" to 8, "paddingBottom" to 8, "boxSizing" to "border-box")
        fun rel(align: String, vararg kids: NNElement) = td(cellStyle + ("verticalAlign" to align), *kids)
        val aligns = listOf("middle", "bottom")
        val badges = aligns.map { absolute("bottom" to 4, "right" to 4, "width" to 10, "height" to 10) }; val capped = aligns.map { e("div", mapOf("maxHeight" to "100%", "height" to 30)) }
        val halves = aligns.map { kid("height" to "50%") }; val overlays = aligns.map { absolute("top" to 0, "bottom" to 0, "left" to 0, "right" to 0) }
        val nested = aligns.map { absolute("bottom" to 0, "width" to 10, "height" to 10) }; val statics = aligns.map { absolute("width" to 10, "height" to 10) }
        val cells = aligns.indices.map { rel(aligns[it], halves[it], overlays[it], statics[it]) }
        val negative = e("div", mapOf("paddingBottom" to -10), listOf(b(20.0, 20.0)))
        d.setRoot(e("html", none, aligns.indices.flatMap { i -> listOf(table(none, tr(listOf(rel(aligns[i], capped[i], badges[i])))), table(none, tr(listOf(cells[i]))),
            table(none, tr(listOf(rel(aligns[i], e("div", mapOf("height" to "50%"), listOf(e("div", none, listOf(b(20.0, 20.0), nested[i])))))))))
        } + negative))
        d.flush()
        fun top(x: NNElement): Float { // in its cell
            var y0 = 0f
            var box = x.box
            while (box != null && box.owner?.tag != "td") { y0 += box.layoutFrame[1]; box = box.parentBox }
            return y0
        }
        for ((i, content) in listOf(35.0 to 29.0, 62.0 to 50.0).withIndex()) {
            check(near(top(capped[i]), content.first) && near(top(badges[i]), 86.0), "${aligns[i]} max-h-full ${top(capped[i])}, its badge ${top(badges[i])} (Chrome ${content.first}, 86)")
            check(near(top(halves[i]), content.second) && near(h(halves[i]), 42.0) && near(top(overlays[i]), 0.0) && near(h(overlays[i]), 100.0),
                "${aligns[i]} h-1/2 ${h(halves[i])} at ${top(halves[i])}, inset-0 ${h(overlays[i])} (Chrome 42 at ${content.second}, 100)")
            check(near(top(statics[i]), content.second + 42), "${aligns[i]} static position ${top(statics[i])} (Chrome ${content.second + 42})")
            check(near(top(nested[i]), 90.0), "${aligns[i]} nested bottom-0 ${top(nested[i])} (Chrome 90)")
        }
        // the bottom padding is the style's again without percentage content, and through a padding change
        val kept = arrayListOf<Float>()
        for (s in listOf("auto", "50%")) {
            d.setProps(halves[0], mapOf("style" to style(mapOf("height" to s)))); d.flush()
            kept += listOf(top(halves[0]), h(cells[0]), h(overlays[0]))
        }
        d.setProps(cells[0], mapOf("style" to style(cellStyle + mapOf("paddingBottom" to 28, "verticalAlign" to "middle")))); d.flush()
        kept += listOf(top(halves[0]), h(halves[0]), h(overlays[0]))
        check(kept.zip(listOf(40.0, 100.0, 100.0, 29.0, 100.0, 100.0, 24.0, 32.0, 100.0)).all { (a, x) -> near(a, x) }, "h-1/2 to auto and back, padding-bottom 28: $kept (Chrome 40, 100, 100, 29, 100, 100, 24, 32, 100)")
        check(near(h(negative), 20.0), "a negative padding is 0: ${h(negative)} (Chrome 20)")

        // A 4,032 px body allocates 64 px to each of 63 rows, or 63 px to each of 64.
        // After the first append the retained virtual list must also handle shrinking.
        val shortRows = List(63) { tr(listOf(td(kid("height" to "100%")))) }
        val changing = table(mapOf("height" to 4032), *shortRows.toTypedArray())
        val body = changing.children.first()
        val extra = tr(listOf(td(kid("height" to "100%"))))
        d.setRoot(e("html", kids = listOf(changing)))
        for (n in listOf(63, 64, 63, 64, 63)) {
            if (n == 64) d.append(extra, body) else if (body.children.size == 64) d.remove(extra)
            d.flush()
            d.setVisibleRect(0.0, 874.0)
            val first = shortRows.first().box?.layoutFrame?.get(3)
            check(first != null && near(first, 4032.0 / n) && near(h(body), 4032.0), "$n rows: first height $first, body ${h(body)}")
        }

        // Match the iOS long-table case. Check growth and shrinkage while virtual, then
        // compare the same 60 px rows with virtualization switched off and back on.
        val percentKids = List(512) { kid("height" to "100%") }
        val longRows = percentKids.map { tr(listOf(td(it))) }
        val longTable = table(mapOf("width" to 300), *longRows.toTypedArray())
        val group = longTable.children.first()
        d.setRoot(e("html", kids = listOf(longTable)))
        for ((requested, off) in listOf(0 to false, 10 to false, 60 to false, 30 to false, 20 to false, 0 to false, 60 to true, 60 to false, 0 to false)) {
            val height = maxOf(20, requested).toDouble()
            val total = height * longRows.size
            val props = if (requested == 0) mapOf("width" to 300) else mapOf("width" to 300, "height" to requested * longRows.size)
            d.setProps(longTable, mapOf("style" to style(props)))
            d.setProps(group, mapOf("className" to NNValue.Str(if (off) "off" else "")))
            d.flush()
            for (i in listOf(0, longRows.size / 2, longRows.lastIndex)) {
                val top = minOf(i * height, total - 874)
                d.setVisibleRect(top, top + 874)
                val built = longRows.count { it.box != null }
                val row = longRows[i].box?.layoutFrame
                val childHeight = percentKids[i].box?.layoutFrame?.get(3)
                val label = "long table, requested $requested per row, row $i"
                val windowed = group.virtual != null && built < longRows.size
                val complete = group.virtual == null && built == longRows.size
                check(if (off) complete else windowed, "$label built $built rows")
                check(near(h(longTable), total) && near(h(group), total), "$label group height ${h(group)}, expected $total")
                check(row != null && near(row[1], i * height) && near(row[3], height) && childHeight != null && near(childHeight, height),
                    "$label frame ${row?.toList()}, child height $childHeight, expected $height")
            }
        }

        // Chrome 158. Distribute whole 1/64 px units to automatic rows. When the last
        // physical row has a cell minimum, the preceding eligible row gets the remainder.
        val sizedCells = List(7) { i ->
            val minimum = if (i % 2 == 0) mapOf("height" to 22) else none
            tr(listOf(td(minimum, b(20.0, 20.0 + (i * 17) % 13))))
        }
        val grown = table(mapOf("height" to 224), *sizedCells.toTypedArray())
        val boundary = listOf(10.0, 17.0, 24.0).map { tr(listOf(td(b(20.0, it)))) }
        val limit = table(mapOf("height" to 262144), *boundary.toTypedArray())
        d.setRoot(e("html", kids = listOf(grown, limit)))
        d.flush()
        check(sizedCells.map { h(it) } == listOf(22f, 34.6875f, 28f, 46.25f, 23f, 39.0625f, 31f),
            "cell minima and rounding ${sizedCells.map { h(it) }}")
        check(boundary.map { h(it) } == listOf(51400.78125f, 87381.328125f, 123361.890625f),
            "last exact 1/64 px step ${boundary.map { h(it) }}")

        println(if (failures == 0) "TableCellPercent: all checks passed" else "TableCellPercent: $failures failed")
        if (failures > 0) exitProcess(1)
    }
}

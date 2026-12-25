// virtual-lists-on-demand: a virtual list's rows that are not built answer JS as a browser's do (every row laid out).
// A row JS asks about (getBoundingClientRect / offsetTop / clientHeight, scrollIntoView, a fragment, a scroll to a position,
// an IntersectionObserver whose rootMargin reaches past the screen) is built then, and every row above it measured, so its
// place is the sum of the real heights above it (rows of varying heights), not the list's estimate. The rows on screen stay
// where they are (rows above them measured other than their estimate: the page scrolls by the difference), and the rows
// measured only for it are freed again. Expected values are Chrome's for these fixed-height rows: 100 px of header, then
// row i is 20 + (7 i mod 23) px. iOS twin: ios/Tests/DOM/main.swift block "virtual-lists-on-demand".
// The fix role (the skeptic's must-fix): one call measures at most REVEAL_LIMIT (128) rows not measured yet, the rows past
// them answer with the estimate and the next call goes on (G: a read of row 5000 of 6,000 measured 5,000 rows, 3.7 s);
// a script that reads every row in one task keeps at most HOLD_LIMIT (32) of them built (G: all 6,000 stayed built, 27 s);
// margins between block rows collapse (H: 24/8 and 16/16 rows 11,364 px vs Chrome 8,980); a column flex list's rows
// are checked like a block's (I: a sticky row made it virtual); a script finds the id of a server row not built (J: null).
// Usage: java … VirtualOnDemandKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.forms.NNForms
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val limit = dev.nextnative.dom.NNVirtualList.REVEAL_LIMIT
    var ran = 0
    var fails = 0
    fun check(ok: Boolean, what: String) { ran++; if (!ok) { fails++; println("FAIL $what") } }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]],
        "body": [[2, "", {"display": "block", "marginTop": 0, "marginRight": 0, "marginBottom": 0, "marginLeft": 0}]],
        "div": [[3, "", {"display": "block"}]], "ul": [[4, "", {"display": "block", "marginTop": 0, "marginBottom": 0, "paddingLeft": 0}]],
        "details": [[20, "", {"display": "block"}]], "summary": [[21, "", {"display": "block"}]],
        "li": [[5, "", {"display": "block"}]], "button": [[19, "", {"display": "block", "height": 64}]]}, "classes": {"box": [[6, "", {"overflowY": "auto", "height": 500}]],
        "hd": [[7, "", {"display": "block", "fontWeight": 600}]], "z": [[8, "", {"opacity": 0.9}]], "abs": [[9, "", {"position": "absolute"}]],
        "inl": [[10, "", {"display": "inline"}]], "cts": [[11, "", {"display": "contents"}]], "stk": [[12, "", {"position": "sticky", "top": 0}]],
        "col": [[13, "", {"display": "flex", "flexDirection": "column"}]],
        "m1": [[14, "", {"marginTop": 24, "marginBottom": 8, "height": 30}]], "m2": [[15, "", {"marginTop": 16, "marginBottom": 16, "height": 20}]],
        "off": [[16, "", {"--native-virtual-list": "off"}]],
        "row": [[17, "", {"height": 64}]], "clip": [[18, "", {"height": 64, "overflowY": "hidden", "overflowX": "hidden"}]]}}""".toByteArray())
    fun h(i: Int) = 20.0 + (i * 7) % 23
    val prefix = DoubleArray(6001).also { for (i in 0 until 6000) it[i + 1] = it[i] + h(i) }
    fun top(i: Int) = 100.0 + prefix[i] // the row's top in the document (Chrome)
    fun n(v: Double) = NNValue.Number(v)

    class Page(val d: NNDocument, val drain: () -> Unit)
    fun page(): Page {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val queue = ArrayList<Runnable>()
        d.schedule = { queue.add(it) }
        return Page(d) { var k = 0; while (queue.isNotEmpty() && k++ < 50) { val r = ArrayList(queue); queue.clear(); r.forEach { it.run() } } }
    }
    fun el(d: NNDocument, tag: String, props: Map<String, NNValue> = emptyMap(), vararg kids: NNElement) =
        d.createElement(tag, props).also { e -> for (k in kids) d.append(k, e) }
    // rows as content: an <li> whose child <div> has the height (the row's own is its content's)
    fun rows(d: NNDocument, count: Int) = (0 until count).map { i ->
        el(d, "li", mapOf("id" to NNValue.Str("r$i")), el(d, "div", mapOf("style" to NNValue.Obj(mapOf("height" to n(h(i)))))))
    }
    fun geo(d: NNDocument, e: NNElement, key: String) = (NNFormsBridge.geometry(e, d)[key] as? Number)?.toDouble() ?: Double.NaN
    fun near(a: Double, b: Double) = Math.abs(a - b) < 0.5
    fun built(e: NNElement) = e.box != null

    // A: a client list of 6,000 rows (React's .map): reads of a row far below the screen
    run {
        val p = page(); val d = p.d
        val items = rows(d, 6000)
        val ul = el(d, "ul", emptyMap(), *items.toTypedArray())
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), el(d, "div", mapOf("style" to NNValue.Obj(mapOf("height" to n(100.0))))), ul)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val list = ul.virtual
        check(list != null, "A: 6,000 rows are a virtual list")
        val before = list?.builtCount ?: -1
        check(before in 1..200, "A: rows built at launch: $before (only those near the screen)")
        check(!built(items[5000]), "A: row 5000 is not built before JS asks")
        check(near(geo(d, items[100], "y"), top(100)), "A: row 100 (rows above it within one call's measuring) y ${geo(d, items[100], "y")}, Chrome ${top(100)}")
        // row 5000: the first read measures the next REVEAL_LIMIT rows and estimates the rest; each read goes on
        val y0 = geo(d, items[5000], "y")
        check(Math.abs(y0 - top(5000)) < top(5000) * 0.005, "A: row 5000's first read is within 0.5 % of Chrome: $y0, Chrome ${top(5000)}")
        var reads = 1
        var y = y0
        var measured = -1
        while (reads < 60 && measured != list?.measuredRows) { measured = list?.measuredRows ?: 0; y = geo(d, items[5000], "y"); reads++ }
        check(near(y, top(5000)) && reads <= 5000 / limit + 2, "A: row 5000 getBoundingClientRect().y $y after $reads reads, Chrome ${top(5000)}")
        check(near(geo(d, items[5000], "offsetTop"), top(5000)), "A: row 5000 offsetTop ${geo(d, items[5000], "offsetTop")}, Chrome ${top(5000)}")
        check(near(geo(d, items[5000], "height"), h(5000)) && near(geo(d, items[5000], "clientHeight"), h(5000)),
            "A: row 5000 height ${geo(d, items[5000], "height")} / clientHeight ${geo(d, items[5000], "clientHeight")}, Chrome ${h(5000)}")
        val inner = items[4321].children.first { !it.isText }
        check(near(geo(d, inner, "y"), top(4321)) && near(geo(d, inner, "height"), h(4321)),
            "A: the div in row 4321 y ${geo(d, inner, "y")} height ${geo(d, inner, "height")}, Chrome ${top(4321)} ${h(4321)}")
        check(near(geo(d, items[3], "y"), top(3)), "A: row 3 on screen stays at ${top(3)}: ${geo(d, items[3], "y")}")
        check(d.pageScrollTop() == 0f, "A: the page did not scroll for a read below the screen: ${d.pageScrollTop()}")
        check((list?.builtCount ?: 0) <= before + 3, "A: rows measured for the reads are freed again: ${list?.builtCount} built (launch $before; rows 100, 4321, 5000 held)")
        // scrollIntoView of a row further down: the page scrolls to the real place
        // 500 rows below the measured ones: within a few px (the estimate of the last 372)
        NNFormsBridge.scrollIntoView(items[5500], d, "start")
        check(Math.abs(d.pageScrollTop().toDouble() - top(5500)) < 20, "A: scrollIntoView(row 5500) scrolled to ${d.pageScrollTop()}, Chrome ${top(5500)}")
        p.drain()
        check(Math.abs(geo(d, items[5500], "y")) < 20, "A: row 5500 at the top after scrollIntoView: ${geo(d, items[5500], "y")}")
    }

    // B: a scroll to a position inside the list (scrollTo / scrollTop =): the rows shown there are Chrome's
    run {
        val p = page(); val d = p.d
        val items = rows(d, 6000)
        val ul = el(d, "ul", emptyMap(), *items.toTypedArray())
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), el(d, "div", mapOf("style" to NNValue.Obj(mapOf("height" to n(100.0))))), ul)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val to = top(80).toFloat() // (the rows down to the screen's bottom: within one call's measuring)
        d.revealRows(to + 874.0, null) // what NNFormsBridge.page("pageScrollTo") does before it scrolls
        d.scrollPageTo(to); p.drain()
        check(built(items[80]) && near(geo(d, items[80], "y"), 0.0), "B: scrollTo(${top(80)}) shows row 80 at the top: built ${built(items[80])}, y ${geo(d, items[80], "y")}")
        // anchoring: scrolled down without measuring the rows on the way (a fling), a read of a row above the screen
        // measures the rows above it; the row at the top of the screen stays there
        val q = page(); val e = q.d
        val more = rows(e, 6000)
        val ul2 = el(e, "ul", emptyMap(), *more.toTypedArray())
        e.setRoot(el(e, "html", emptyMap(), el(e, "body", emptyMap(), el(e, "div", mapOf("style" to NNValue.Obj(mapOf("height" to n(100.0))))), ul2)))
        e.setVisibleRect(0.0, 874.0); e.flush(); q.drain()
        e.scrollPageTo(6000f); q.drain()
        val first = more.indexOfFirst { built(it) && geo(e, it, "y") >= -0.5 }
        val y0 = if (first >= 0) geo(e, more[first], "y") else Double.NaN
        val above = geo(e, more[first - 100], "y")
        check(first > 100 && near(geo(e, more[first], "y"), y0), "B: the row at the top ($first) stays at $y0 after a read above the screen: ${geo(e, more[first], "y")}")
        check(near(above, y0 - (prefix[first] - prefix[first - 100])), "B: row ${first - 100} is ${prefix[first] - prefix[first - 100]} above row $first: y $above vs $y0")
        check(near(geo(e, more[first], "offsetTop"), top(first)), "B: row $first offsetTop ${geo(e, more[first], "offsetTop")}, Chrome ${top(first)} (the page scrolled by the rows measured above)")
    }

    // C: a server list (RSC rows, never elements until built): a fragment navigation to a row not built
    run {
        val p = page(); val d = p.d
        fun node(tag: String, props: Map<String, NNValue>, vararg kids: NNNode) = NNNode.Element(tag, null, props, kids.toList())
        val lis = (0 until 300).map { i -> node("li", mapOf("id" to NNValue.Str("s$i")), node("div", mapOf("style" to NNValue.Obj(mapOf("height" to n(h(i))))))) }
        val tree = node("html", emptyMap(), node("body", emptyMap(), node("div", mapOf("style" to NNValue.Obj(mapOf("height" to n(100.0))))),
            node("ul", mapOf("id" to NNValue.Str("srv")), *lis.toTypedArray())))
        d.setRoot(NNTreeRenderer(d).render(listOf(tree)).root!!)
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val ul = d.element("srv")
        check(ul?.virtual?.hasServerRows == true, "C: 300 server rows are a virtual list of server rows")
        check(d.element("s250") == null, "C: row 250 has no element before the fragment")
        check(NNFormsBridge.scrollToFragment(d, "s250"), "C: #s250 found")
        check(near(d.pageScrollTop().toDouble(), top(250)), "C: #s250 scrolled to ${d.pageScrollTop()}, Chrome ${top(250)}")
        p.drain()
        val row = d.element("s250")
        check(row != null && near(geo(d, row, "y"), 0.0), "C: row 250 at the top: ${row?.let { geo(d, it, "y") }}")
    }

    // D: an IntersectionObserver whose rootMargin reaches 3 screens below (NNFormsBridge.rects' band): the rows there are
    // built, at their real places; rows past it are not
    run {
        val p = page(); val d = p.d
        val items = rows(d, 6000)
        val ul = el(d, "ul", emptyMap(), *items.toTypedArray())
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), el(d, "div", mapOf("style" to NNValue.Obj(mapOf("height" to n(100.0))))), ul)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        d.revealRows(0.0, 874.0 * 4)
        val k = (0 until 6000).first { top(it) > 3000 }
        val far = (0 until 6000).first { top(it) > 874.0 * 4 + 400 }
        check(built(items[k]), "D: row $k (at ${top(k)}, in the band) is built")
        check(!built(items[far]), "D: row $far (at ${top(far)}, past the band) is not built")
        check(near(geo(d, items[k], "y"), top(k)), "D: row $k y ${geo(d, items[k], "y")}, Chrome ${top(k)}")
    }

    // E: a list in an overflow box (500 px, below the 100 px header): scrollTop = a position inside it
    run {
        val p = page(); val d = p.d
        val items = rows(d, 6000)
        val ul = el(d, "ul", emptyMap(), *items.toTypedArray())
        val box = el(d, "div", mapOf("className" to NNValue.Str("box")), ul)
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), el(d, "div", mapOf("style" to NNValue.Obj(mapOf("height" to n(100.0))))), box)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        check(ul.virtual != null, "E: the rows in the overflow box are a virtual list")
        val to = prefix[90].toFloat()
        d.revealRows(to + 500.0, box.box) // what NNFormsBridge.scrollTo does before it scrolls the box
        d.setScrollOffset(box.box!!, null, to); p.drain()
        check(built(items[90]) && near(geo(d, items[90], "y"), 100.0), "E: scrollTop = ${prefix[90]} shows row 90 at the box's top (100): y ${geo(d, items[90], "y")}")
    }

    // F: the automatic rule widened: 64+ element rows of a list whatever their classes (zebra rows, section headers) are
    // a list; each kind of row must be a block in flow (an inline or absolutely placed row of another kind keeps it built)
    run {
        val p = page(); val d = p.d
        fun mixed(odd: String?) = el(d, "div", emptyMap(), *Array(70) { i ->
            el(d, "div", mapOf("className" to NNValue.Str(if (i == 40 && odd != null) odd else if (i % 10 == 0) "hd" else if (i % 2 == 0) "z" else "")))
        })
        val zebra = mixed(null); val abs = mixed("abs"); val inl = mixed("cts") // (display: contents: an inline row needs fonts, which the host JVM lacks; iOS tests inline)
        val stk = mixed("stk")
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), zebra, abs, inl, stk))); d.flush(); p.drain()
        check(stk.virtual == null, "F: the same with row 40 sticky (a section header) is no list")
        check(zebra.virtual?.reason == "64+ rows", "F: 70 rows, zebra and section headers (45 % one kind), are a list: ${zebra.virtual?.reason}")
        check(abs.virtual == null, "F: the same with row 40 absolutely placed is no list")
        check(inl.virtual == null, "F: the same with row 40 display: contents is no list")
        fun node(cls: String) = NNNode.Element("div", null, mapOf("className" to NNValue.Str(cls)), emptyList())
        val box = el(d, "div").also { d.append(it, zebra.parent!!) }
        val server = dev.nextnative.dom.NNVirtualList.serverRows(List(70) { i -> node(if (i % 10 == 0) "hd" else if (i % 2 == 0) "z" else "") }, box, table, d.env)
        check(server?.second == "64+ rows", "F: 70 server rows of mixed kinds are a list: ${server?.second}")
    }

    // G: the work of one call is bounded, and many reads in one task are linear and keep few rows built
    run {
        val p = page(); val d = p.d
        val items = rows(d, 6000)
        val ul = el(d, "ul", emptyMap(), *items.toTypedArray())
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), ul)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val list = ul.virtual!!
        val launch = list.measuredRows
        geo(d, items[5999], "y")
        check(list.measuredRows <= launch + limit + 1, "G: a read of the last of 6,000 rows measured ${list.measuredRows - launch} rows (at most $limit)")
        p.drain(); d.flush(); p.drain()
        val q = page(); val e = q.d
        val more = rows(e, 6000)
        val ul2 = el(e, "ul", emptyMap(), *more.toTypedArray())
        e.setRoot(el(e, "html", emptyMap(), el(e, "body", emptyMap(), ul2)))
        e.setVisibleRect(0.0, 874.0); e.flush(); q.drain()
        val before = ul2.virtual!!.builtCount
        var wrong = 0
        for (k in 0 until 6000) if (!near(geo(e, more[k], "offsetTop"), prefix[k])) wrong++
        check(wrong == 0, "G: offsetTop of each of 6,000 rows in one task: $wrong of them not Chrome's")
        // (the rows the launch's window keeps but had not built yet stay too)
        check(ul2.virtual!!.builtCount <= 2 * before + dev.nextnative.dom.NNVirtualList.HOLD_LIMIT,
            "G: rows built after reading every row: ${ul2.virtual!!.builtCount} (launch $before, at most ${dev.nextnative.dom.NNVirtualList.HOLD_LIMIT} held)")
    }

    // H: margins between block rows collapse as in a built list (Chrome): rows of margins 24/8 and 16/16 alternating;
    // a column flex list's do not
    run {
        for (flex in listOf(false, true)) {
            val tops = ArrayList<Double>()
            for (arm in listOf("", "off")) {
                val p = page(); val d = p.d
                val items = Array(200) { i -> el(d, "div", mapOf("className" to NNValue.Str(if (i % 2 == 0) "m1" else "m2"))) }
                val list = el(d, "div", mapOf("className" to NNValue.Str(((if (flex) "col " else "") + arm).trim())), *items)
                d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), list))); d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
                check((list.virtual != null) == (arm == ""), "H: the list is virtual ${list.virtual != null} ($arm)")
                tops.add(geo(d, items[100], "offsetTop") - geo(d, items[0], "offsetTop"))
            }
            // Chrome: block 50 * (30 + 24 + 20 + 16) = 4,500; flex: 50 * (24 + 30 + 8 + 16 + 20 + 16) = 5,700
            val chrome = if (flex) 5700.0 else 4500.0
            check(near(tops[0], chrome) && near(tops[1], chrome), "H: ${if (flex) "flex column" else "block"}: row 100 is ${tops[0]} below row 0 (built ${tops[1]}, Chrome $chrome)")
        }
    }

    // I: a column flex list is checked for its rows' kinds as a block one: a sticky, absolute or contents row keeps it built
    run {
        val p = page(); val d = p.d
        fun mixed(odd: String) = el(d, "div", mapOf("className" to NNValue.Str("col")), *Array(70) { i ->
            el(d, "div", mapOf("className" to NNValue.Str(if (i == 40) odd else if (i % 10 == 0) "hd" else if (i % 2 == 0) "z" else "")))
        })
        val zebra = mixed("z"); val stk = mixed("stk"); val abs = mixed("abs"); val cts = mixed("cts")
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), zebra, stk, abs, cts))); d.flush(); p.drain()
        check(zebra.virtual != null && stk.virtual == null && abs.virtual == null && cts.virtual == null,
            "I: flex column of 70 rows a list ${zebra.virtual != null}; with row 40 sticky ${stk.virtual != null}, absolute ${abs.virtual != null}, contents ${cts.virtual != null} (no list)")
    }

    // A busy core consumes only the last position. It must still hear a fling start or a cancellation.
    run {
        val reports = dev.nextnative.app.NNScreen.PageReports()
        check(reports.offer(4.0, 504.0, 1, 1800.0) && !reports.offer(32.0, 532.0, 2, null), "one posted task")
        val fling = reports.take()
        check(fling.top == 32.0 && fling.seq == 2 && fling.destination == 1800.0, "coalesced fling")
        check(reports.offer(80.0, 580.0, 2, 80.0) && !reports.offer(74.0, 574.0, 3, null), "catch then drag")
        val drag = reports.take()
        check(drag.destination == drag.top && drag.top == 74.0, "coalesced catch cancels at the latest offset")
        reports.offer(60.0, 560.0, 3, 60.0)
        reports.offer(60.0, 560.0, 3, 0.0)
        check(reports.take().destination == 0.0, "a new fling replaces a catch")
        reports.offer(58.0, 558.0, 3, null)
        check(reports.take().destination.isNaN(), "a consumed hint is not sent again")
    }

    // A fling builds the screen where it expects to land. Keep it through forward travel, then release
    // it on reversal. A new hint wins over coalesced motion in the other direction.
    for (sign in listOf(-1, 1)) {
        val p = page(); val d = p.d
        val items = Array(256) { el(d, "li", mapOf("className" to NNValue.Str("row"))) }
        val list = el(d, "ul", emptyMap(), *items)
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), list)))
        fun report(y: Double, hint: Double = Double.NaN) { d.setVisibleRect(y, y + 874.0, hint); p.drain() }
        val start = 8192.0
        val target = start + sign * 6144
        val landing = items[(target / 64).toInt()]
        report(start); d.flush(); p.drain()
        check(list.virtual != null && !built(landing), "fling $sign starts outside the landing screen")
        report(start, target)
        report(start + sign * 384)
        check(built(landing), "fling $sign keeps its landing screen while moving forward")
        report(start + sign * 352)
        check(!built(landing), "fling $sign releases its landing screen after a reversal")
        val caught = start + sign * 320
        report(caught, target)
        check(built(landing), "fling $sign takes a fresh destination even on a reversed offset")
        report(caught, caught)
        check(!built(landing), "fling $sign releases its landing screen on touch-down without movement")
        report(caught + sign * 5500)
        check(!built(items[(caught / 64).toInt()]), "fling $sign discards the catch position when moving on")
        d.dispose()
    }

    // The last child overflows its row. The enclosing scroll range grows, the list's layout height stays put.
    for (off in listOf(false, true)) {
        val p = page(); val d = p.d
        fun cls(name: String) = mapOf("className" to NNValue.Str(name))
        val target = el(d, "div", cls("row"))
        val items = Array(64) { if (it == 63) el(d, "li", cls("row"), el(d, "div", cls("row")), target) else el(d, "li", cls("row")) }
        val list = el(d, "ul", cls(if (off) "off" else ""), *items)
        val port = el(d, "div", cls("box"), list)
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), port)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val label = "overflow off=$off"
        check((list.virtual == null) == off && (off || !built(target)), "$label initial row window")
        NNFormsBridge.scrollIntoView(target, d, "nearest", false)
        d.flush(); p.drain()
        val frame = NNFormsBridge.viewportFrame(target, d)
        val range = geo(d, port, "scrollHeight")
        check(list.box?.layoutFrame?.get(3) == 4096f && near(range, 4160.0), "$label range $range")
        check(frame != null && frame[1] >= 0 && frame[3] == 64f && frame[1] + frame[3] <= 500, "$label target " + frame.contentToString())
        d.setProps(items[63], cls("clip")); d.flush(); p.drain()
        check(near(geo(d, port, "scrollHeight"), 4096.0), "$label clipped range " + geo(d, port, "scrollHeight"))
    }

    // Android keeps directional prefetch for server rows even at rest. The iOS DOM twin
    // exercises the same 64 px rows and 256 px viewport with two neighbours per side.
    run {
        val p = page(); val d = p.d
        val delayed = ArrayDeque<Runnable>()
        d.postDelayed = { _, task -> delayed.add(task) }
        fun node(tag: String, props: Map<String, NNValue>, vararg kids: NNNode) = NNNode.Element(tag, null, props, kids.toList())
        val rows = (0 until 100).map { node("div", mapOf("id" to NNValue.Str("item$it"), "className" to NNValue.Str("row"))) }
        val tree = node("html", emptyMap(), node("body", emptyMap(), node("div", mapOf("id" to NNValue.Str("feed")), *rows.toTypedArray())))
        fun mounted() = (0 until 100).filter { d.element("item$it") != null }
        d.setRoot(NNTreeRenderer(d).render(listOf(tree)).root!!)
        d.setVisibleRect(0.0, 256.0); d.flush(); p.drain()
        val list = checkNotNull(d.element("feed")?.virtual)
        check(list.hasServerRows && mounted() == (0..9).toList(), "Android server window at launch: ${mounted()}")
        d.insetTop = 24f
        d.setVisibleRect(-24.0, 232.0); p.drain()
        check(mounted() == (0..8).toList(), "launch inset kept server prefetch: ${mounted()}")
        d.setVisibleRect(1281.0, 1537.0); p.drain()
        val moving = mounted()
        check(moving == (17..30).toList(), "Android server window in motion: $moving")
        list.noteLiveFrame(Long.MAX_VALUE) // even a late React commit must not compact a server column
        d.flush(); p.drain()
        check(delayed.isEmpty(), "Android server column scheduled an idle trim")
        check(mounted() == moving, "Android server window after idle: ${mounted()}")
        d.setVisibleRect(1281.0, 1537.0, 5120.0); p.drain()
        check(80 in mounted(), "moving column retains destination: ${mounted()}")
        var reply: ((Boolean) -> Unit)? = null
        d.checkScrollIdle = { _, callback -> reply = callback }
        fun confirm(still: Boolean) {
            delayed.removeFirst().run()
            checkNotNull(reply)(still); reply = null; p.drain()
        }
        confirm(false)
        check(80 in mounted() && delayed.size == 1, "busy UI keeps the landing screen")
        delayed.removeFirst().run()
        d.setVisibleRect(1282.0, 1538.0); p.drain()
        checkNotNull(reply)(true); reply = null; p.drain()
        check(80 in mounted() && delayed.size == 1, "a late confirmation cannot shrink a new scroll")
        delayed.removeFirst().run()
        d.setVisibleRect(1282.0, 1538.0, 5120.0); p.drain()
        checkNotNull(reply)(true); reply = null; p.drain()
        check(80 in mounted() && delayed.size == 1, "a new fling to the same target owns its hint")

        // A smooth scroll replaces the fling and stops short without a reversal or touch-down.
        d.setVisibleRect(1283.0, 1539.0); p.drain()
        delayed.removeFirst().run()
        check(reply == null && 80 in mounted(), "forward movement postpones the idle check")
        confirm(true)
        // The normal half-screen recycling margin keeps already-built rows 31 and 32.
        val settled = mounted()
        check(settled == (17..32).toList(), "interrupted fling keeps directional prefetch: $settled")
        d.setVisibleRect(1283.0, 1539.0, 1283.0); p.drain()
        check(mounted() == settled, "explicit cancellation freed more rows: ${mounted()}")
        check(delayed.isEmpty(), "no further checks after settling")
        d.setVisibleRect(1283.0, 1539.0, 5120.0); p.drain()
        d.setVisibleRect(1152.0, 1408.0); p.drain()
        check(14 in mounted() && 80 !in mounted(), "server column reversed prefetch: ${mounted()}")
        d.setVisibleRect(1152.0, 1408.0, 5120.0); p.drain()
        d.dispose()
        repeat(delayed.size) { delayed.removeFirst().run() }
        check(reply == null && delayed.isEmpty(), "disposed column requested another check")
    }

    // An inner scrollport can stop short while the page is still flinging.
    run {
        val p = page(); val d = p.d
        val delayed = ArrayDeque<Runnable>()
        d.postDelayed = { _, task -> delayed.add(task) }
        val items = Array(256) { el(d, "li", mapOf("className" to NNValue.Str("row"))) }
        val list = el(d, "ul", emptyMap(), *items)
        val port = el(d, "div", mapOf("className" to NNValue.Str("box")), list)
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), port)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val box = checkNotNull(port.box)
        d.setScrollOffset(box, null, 1280f); p.drain()
        val moving = items.indices.filter { built(items[it]) }
        d.setScrollOffset(box, null, 1280f, 8192f)
        d.setVisibleRect(0.0, 874.0, 4096.0); p.drain()
        check(built(items[128]), "inner fling built the landing screen")
        d.checkScrollIdle = { scroller, callback -> callback(scroller === box) }
        repeat(2) { delayed.removeFirst().run(); p.drain() }
        val settled = items.indices.filter { built(items[it]) }
        check(d.flingDistance(box).isNaN() && !built(items[128]) && settled.containsAll(moving),
            "inner fling settles to directional prefetch: $settled")
        d.setScrollOffset(box, null, 1280f, 1280f); p.drain()
        check(items.indices.filter { built(items[it]) } == settled, "inner cancellation freed more rows")
        check(delayed.size == 1, "settling the inner scrollport leaves the page check pending")
        d.dispose()
    }

    // A summary click belongs to its row even after idle or a full trip out of the window.
    for (kind in listOf("inline", "reference", "html")) {
        val p = page(); val d = p.d
        val delayed = ArrayDeque<Runnable>()
        d.postDelayed = { _, task -> delayed.add(task) }
        val disclosure = if (kind == "html")
            """["$","div",null,{"dangerouslySetInnerHTML":{"__html":"<DETAILS id='more'><summary id='toggle'></summary><div></div></DETAILS>"}}]"""
        else """["$","details",null,{"id":"more","children":[["$","summary",null,{"id":"toggle"}],["$","div",null,{}]]}]"""
        val child = if (kind == "reference") "\"$1\"" else disclosure
        val rows = (0 until 100).joinToString(",") { i ->
            """["$","div",null,{"className":"row","id":"row$i","children":${if (i == 0) child else "null"}}]"""
        }
        val feed = """["$","div",null,{"id":"feed","children":[$rows]}]"""
        val tree = """["$","html",null,{"children":["$","body",null,{"children":$feed}]}]"""
        val response = """0:{"f":[[["",{}],[$tree,{},null,false,null],null,false]],"b":"t"}""" + "\n" + if (kind == "reference") "1:$disclosure\n" else ""
        val payload = dev.nextnative.flight.Flight.parse(response.toByteArray(), null)
        d.setRoot(NNTreeRenderer(d).render(payload.tree).root!!)
        fun scroll(y: Double) { d.setVisibleRect(y, y + 256); d.flush(); p.drain() }
        fun expanded() = d.element("more")?.styleAttribute("open") != null
        scroll(0.0)
        d.element("toggle")?.let { d.click(it, scripted = true); d.flush() }
        scroll(192.0); scroll(0.0)
        check(expanded(), "server details $kind stays open on immediate return")
        scroll(192.0)
        Thread.sleep(330); delayed.removeFirstOrNull()?.run(); p.drain()
        scroll(0.0)
        check(expanded(), "server details $kind stays open after idle")
        scroll(3200.0)
        check(d.element("feed")?.virtual != null && d.element("row0")?.box == null, "server details $kind recycles boxes")
        scroll(0.0)
        check(expanded(), "server details $kind stays open after recycling")
        d.dispose()
    }

    // J: a script's getElementById of a server row that is not built (a table of contents, a scroll spy) finds it
    run {
        val p = page(); val d = p.d
        fun node(tag: String, props: Map<String, NNValue>, vararg kids: NNNode) = NNNode.Element(tag, null, props, kids.toList())
        val blocks = (0 until 100).map { i -> node(if (i % 5 == 0) "li" else "div", mapOf("id" to NNValue.Str("b$i"), "className" to NNValue.Str(if (i % 5 == 0) "m1" else "m2"))) }
        val tree = node("html", emptyMap(), node("body", emptyMap(), node("div", mapOf("id" to NNValue.Str("article")), *blocks.toTypedArray())))
        d.setRoot(NNTreeRenderer(d).render(listOf(tree)).root!!)
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        check(d.element("article")?.virtual?.hasServerRows == true && d.element("b95") == null, "J: 100 server blocks are a virtual list; b95 not built")
        val found = d.scriptElement("b95")
        check(found != null && found.props["id"]?.string == "b95", "J: getElementById('b95') finds the block: ${found?.tag}")
        check(d.scriptElement("nope") == null, "J: an id no row has: null")
    }

    // K: the same Flight response before and after the list reaches the viewport. The parser can defer
    // homogeneous rows, while a mixed list can still use virtual layout with fully parsed server nodes.
    for (count in 63..65) for (mixed in listOf(false, true)) for (off in listOf(false, true)) {
        val p = page(); val d = p.d
        val rows = (0 until count).joinToString(",") { i ->
            val cls = if (mixed && i % 5 == 0) "hd" else "z"
            """["$","li",null,{"id":"probe-$i","className":"$cls","style":{"height":50}}]"""
        }
        val mode = if (off) "off" else ""
        val list = """["$","ul",null,{"id":"probe","className":"$mode","children":[$rows]}]"""
        val spacer = """["$","div",null,{"style":{"height":8000}}]"""
        val tree = """["$","html",null,{"children":["$","body",null,{"children":[$spacer,$list]}]}]"""
        val response = """0:{"f":[[["",{}],[$tree,{},null,false,null],null,false]],"b":"t"}""" + "\n"
        val payload = dev.nextnative.flight.Flight.parse(response.toByteArray(), null)
        d.setRoot(NNTreeRenderer(d).render(payload.tree).root!!)
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val virtual = d.element("probe")?.virtual?.hasServerRows == true
        fun matches() = NNFormsBridge.queryRows(d.root!!, listOf(mapOf("t" to "li"))).count { it[1] == "li" }
        val before = matches()
        val key = "probe-$count-$mixed-$off"
        val target = "probe-61"
        val direct = d.scriptElement(target)?.props?.get("id")?.string == target
        d.scrollPageTo(8000f); p.drain()
        val after = matches()
        val visible = d.element("probe-1")
        val inView = visible != null
        check(visible != null && NNFormsBridge.hasStableNode(visible) == !virtual, "K $key recycled row identity")
        val fragment = d.element(target) ?: d.revealServerRow(target)
        // A direct lookup can reveal an already parsed row. Only a fragment forces parsing a deferred row.
        if (!virtual || mixed) check(direct, "K $key direct lookup of a parsed ID")
        check(virtual == (count >= 64 && !off), "K $key virtual $virtual")
        check(before == (if (virtual) 0 else count), "K $key matches before scroll $before")
        check(if (virtual) after in 1 until count else after == count, "K $key matches after scroll $after")
        check(inView && fragment?.props?.get("id")?.string == target, "K $key visible row and fragment target")
    }

    // L: a server form must include fields even when their row boxes are recycled.
    // Boxless controls keep the SDK host test independent of Android font and paint APIs.
    fun formRows(count: Int, kind: String, mode: String = "", mixed: Boolean = false, ref: Boolean = false) {
        val p = page(); val d = p.d
        val tag = if (kind == "checkbox") "input" else kind
        val extra = when (kind) {
            "checkbox" -> ""","type":"checkbox","value":"draft""""
            "select" -> ""","children":[["$","option",null,{"value":""}],["$","option",null,{"value":"draft"}]]"""
            else -> ""
        }
        val field = if (kind == "html") {
            val opening = if (ref) """\u003cIN\u0050UT""" else "<input"
            """["$","div",null,{"dangerouslySetInnerHTML":{"__html":"$opening name=last required style=display:none>"}}]"""
        } else """["$","$tag",null,{"name":"last","required":true,"style":{"display":"none"}$extra}]"""
        val rows = (1..count).joinToString(",") { i ->
            val cls = if (mixed && i % 4 == 0) "hd" else "z"
            val child = when {
                i == count -> if (ref) "\"$1\"" else field
                mixed -> """["$","input",null,{"type":"hidden","name":"item","value":"$i","style":{"display":"none"}}]"""
                else -> "null"
            }
            """["$","li",null,{"className":"$cls","style":{"height":64},"children":$child}]"""
        }
        val list = """["$","ul",null,{"id":"rows","style":{"--native-virtual-list":"$mode"},"children":[$rows]}]"""
        val form = """["$","form",null,{"id":"edit","style":{"display":"block"},"children":$list}]"""
        val tree = """["$","html",null,{"children":["$","body",null,{"children":$form}]}]"""
        val response = """0:{"f":[[["",{}],[$tree,{},null,false,null],null,false]],"b":"t"}""" + "\n" + if (ref) "1:$field\n" else ""
        val payload = dev.nextnative.flight.Flight.parse(response.toByteArray(), null)
        d.setRoot(NNTreeRenderer(d).render(payload.tree).root!!)
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val owner = d.element("edit")!!
        val virtual = d.element("rows")!!.virtual
        val key = "L $kind $count $mode"
        check(if (mode == "off") virtual == null else virtual != null && !virtual.hasServerRows && virtual.builtCount in 1 until count,
            "$key keeps elements while virtualizing layout")
        fun entries() = NNForms.entries(owner, null, d)
        // The inline HTML case edits before any form read. The referenced case validates first.
        if (kind != "html" || ref) check(!NNForms.validate(owner, false, d), "$key required field below viewport")
        if (mixed) check(entries().filter { it.name == "item" }.map { it.value } == (1 until count).map { it.toString() }, "$key all entries in order")
        d.scrollPageTo(count * 64f - 874f); p.drain()
        val last = NNForms.fields(owner, d).single { it.props["name"]?.string == "last" }
        val control = NNForms.control(last, d)!!
        when (kind) {
            "checkbox" -> control.setChecked(true)
            "select" -> control.setValue("draft")
            else -> control.edited("draft", 5, 5, 1)
        }
        d.scrollPageTo(0f); p.drain()
        check(entries().lastOrNull()?.value == "draft" && NNForms.validate(owner, false, d), "$key submitted edit while offscreen")
        if (kind == "input" || kind == "html") check(NNForms.holdsInput(d), "$key dirty form after recycling")
        d.scrollPageTo(count * 64f - 874f); p.drain()
        check(entries().lastOrNull()?.value == "draft", "$key retained edit on return")
    }
    formRows(64, "input")
    formRows(65, "input", mixed = true)
    formRows(64, "select", ref = true)
    formRows(64, "textarea")
    formRows(40, "checkbox", "on")
    formRows(64, "input", "off")
    formRows(64, "html")
    formRows(64, "html", ref = true)

    // The logical order includes retained elements whose layout boxes don't yet exist.
    // The attached EditText path is covered by views/VirtualFormFocus.kt.
    run {
        val p = page(); val d = p.d
        val before = el(d, "button")
        val after = el(d, "button")
        val buttons = (1..96).map { i ->
            val props = when (i) {
                96 -> mapOf("disabled" to NNValue.Bool(true))
                95 -> mapOf("tabIndex" to n(-1.0))
                48 -> mapOf("tabIndex" to n(1.0))
                else -> emptyMap()
            }
            el(d, "button", props)
        }
        val items = buttons.map { el(d, "li", mapOf("className" to NNValue.Str("row")), it) }
        val list = el(d, "ul", emptyMap(), *items.toTypedArray())
        val port = el(d, "div", mapOf("className" to NNValue.Str("box")), list)
        d.setRoot(el(d, "html", emptyMap(), el(d, "body", emptyMap(), before, port, after)))
        d.setVisibleRect(0.0, 874.0); d.flush(); p.drain()
        val order = NNFocus.order(d)
        check(list.virtual != null && !built(buttons[93]), "virtual Tab: order leaves offscreen buttons unmounted")
        check(order.firstOrNull() === buttons[47] && order.indexOf(before) == 1, "virtual Tab: priority outside viewport")
        check(order.takeLast(2) == listOf(buttons[93], after), "virtual Tab: skip disabled and negative tabindex")
        check(port !in order && order.size == 96, "virtual Tab: no extra scroller stop")

        // A visited row keeps its computed style after recycling. Its classes and inline style can still change.
        d.setScrollOffset(port.box!!, null, (geo(d, port, "scrollHeight") - geo(d, port, "clientHeight")).toFloat()); p.drain()
        check(!built(items[0]), "virtual Tab: first row was recycled")
        d.setProps(buttons[0], mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("none"))))); d.flush(); p.drain()
        check(NNFocus.order(d).getOrNull(2) === buttons[1], "virtual Tab: skip a button hidden after recycling")
        for (b in buttons.drop(1)) d.setProps(b, mapOf("disabled" to NNValue.Bool(true)))
        d.setProps(buttons[0], mapOf("style" to null)); d.flush(); p.drain()
        check(NNFocus.order(d) == listOf(before, buttons[0], after) && !built(items[0]),
            "virtual Tab: showing the only button replaces the scroller stop without mounting the row")
    }

    println("virtual-lists-on-demand: $ran checks, ${ran - fails} passed")
    exitProcess(if (fails == 0) 0 else 1)
}

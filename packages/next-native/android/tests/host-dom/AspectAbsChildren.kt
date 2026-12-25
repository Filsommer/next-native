// edge-blockers-8-12 (Edge blocker 12): Edge's Popular Investor cards on a phone, `<li class="relative aspect-[4/3]
// overflow-hidden">` holding a next/image `fill` photo (absolute, 100 % × 100 %), an `absolute inset-0` gradient and an
// `absolute inset-x-5 bottom-[18px]` text block, drew their box only on Android: the photo and the gradient were 0 tall,
// the text above the card (clipped). The cause was not the card's layout: a stylesheet rule that matches none of these
// elements declared `content-visibility: auto` (`*[data-toast] { contain: layout style paint; content-visibility: auto }`
// here: a selector the table files under `*`), and the virtual list's opt-in test read every candidate rule's
// declarations, matched or not. So every container of two or more children became a virtual list, the card included,
// and a virtual list lays each row out on its own (no containing block height: `inset-0` is 0 tall, `bottom` is
// measured from 0). An opt-in now counts only a rule that applies to the row by its class or tag (no selector beyond
// it, no pseudo-element, its condition true). Chrome 157: every child against the card's 300 × 225 padding box.
// virtual-list-explicit-optin: `content-visibility` no longer opts anything in; `--native-virtual-list: on | off` on the
// list or its rows does (off wins, not inherited), and a list's absolutely placed rows (a card forced on) are no list: laid
// out on their own they were 0 tall (fill 300 × 0, the text at y -58). iOS twin: ios/Tests/DOM/main.swift.
// Usage: java … AspectAbsChildrenKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.dom.NNVirtualList
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"*": [[0, "", {"boxSizing": "border-box"}],
          [9, "", {"contentVisibility": "auto"}, {"a": [["data-toast"]]}]],
        "html": [[1, "", {"display": "block"}]], "body": [[2, "", {"display": "block", "marginTop": 0, "marginLeft": 0}]],
        "div": [[3, "", {"display": "block"}]], "ul": [[4, "", {"display": "block", "listStyleType": "none"}]],
        "li": [[5, "", {"display": "list-item", "listStyleType": "none"}], [16, "", {"--native-virtual-list": "on"}, {"r": [">", {"c": ["feed"], "t": "ul"}]}]]},
      "classes": {"card": [[10, "", {"display": "block"}]], "feed-row": [[11, "", {"--native-virtual-list": "on"}]],
        "wide-row": [[12, "w>=600", {"--native-virtual-list": "on"}]],
        "row-c": [[13, "", {"--native-virtual-list": "on"}, {"r": [">", {"c": ["feed"]}]}]], "row-d": [[14, "", {"--native-virtual-list": "on"}, {"r": [" ", {"c": ["zone"]}]}]],
        "row-e": [[15, "", {"--native-virtual-list": "on"}, {"c": ["tall"]}]], "row-h": [[17, "", {"--native-virtual-list": "on"}, {"a": [["data-row"]]}]],
        "row-l": [[18, "", {"--native-virtual-list": "on"}, {"p": ["nth:1:0"]}]],
        "cv-row": [[20, "", {"contentVisibility": "auto"}]], "off-row": [[21, "", {"--native-virtual-list": "off"}]],
        "off-list": [[22, "", {"--native-virtual-list": "off"}]], "on-list": [[23, "", {"--native-virtual-list": "on"}]],
        "on-wrap": [[24, "", {"--native-virtual-list": "on"}]]},
      "children": {"stack": [[19, "", {"--native-virtual-list": "on"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val devLog = ArrayList<String>()
    dev.nextnative.app.NNDevHooks.log = { _, msg -> synchronized(devLog) { devLog.add(msg) } }
    val queue = ArrayList<Runnable>()
    d.schedule = { queue.add(it) }
    fun drain() { var k = 0; while (queue.isNotEmpty() && k++ < 50) { val r = ArrayList(queue); queue.clear(); r.forEach { it.run() } } }
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun st(vararg p: Pair<String, NNValue>) = NNValue.Obj(mapOf(*p))
    fun el(tag: String, style: NNValue.Obj, vararg kids: NNElement, cls: String = "") =
        d.createElement(tag, mapOf("style" to style, "className" to s(cls))).also { e -> for (k in kids) d.append(k, e) }
    class Card(val li: NNElement, val fill: NNElement, val inset: NNElement, val text: NNElement)
    fun card(vararg extra: Pair<String, NNValue>): Card {
        val fill = el("div", st("position" to s("absolute"), "width" to s("100%"), "height" to s("100%"), "top" to n(0.0), "left" to n(0.0)))
        val inset = el("div", st("position" to s("absolute"), "top" to n(0.0), "right" to n(0.0), "bottom" to n(0.0), "left" to n(0.0)))
        val text = el("div", st("position" to s("absolute"), "left" to n(20.0), "right" to n(20.0), "bottom" to n(18.0), "display" to s("flex"), "flexDirection" to s("column")),
            el("div", st("height" to n(40.0))))
        val li = el("li", st("position" to s("relative"), "aspectRatio" to s("4/3"), "overflow" to s("hidden"), *extra), fill, inset, text, cls = "card")
        return Card(li, fill, inset, text)
    }
    val cases = linkedMapOf(
        "grid 1fr" to card(), "grid 1fr, 2nd" to card(), "block" to card(), "flex column" to card(), "grid 1fr, no overflow" to card("overflow" to s("visible")))
    fun c(k: String) = cases.getValue(k).li
    // a list that opts in by its rows' class keeps being one (content-visibility: auto, docs/reference: long lists)
    val feed = el("div", st(), *Array(3) { el("div", st("height" to n(30.0)), cls = "feed-row") })
    // edge-blockers-8-12 skeptic: a rule that reaches the row through a selector opts it in when the selector matches the
    // row (ce2de1d2fe counted only a bare class or tag rule), and only then (before it, a rule filed under the row's class
    // counted whatever its selector). Container tag and class, inside `.zone`, row tag and class, row attributes, a list
    data class Shape(val name: String, val ctag: String, val ccls: String, val zone: Boolean, val rtag: String, val rcls: String,
                     val attrs: Map<String, NNValue>, val list: Boolean)
    val none = emptyMap<String, NNValue>()
    val shapes = listOf(
        Shape(".feed > .row-c", "div", "feed", false, "div", "row-c", none, true),
        Shape(".feed > .row-c, no .feed", "div", "", false, "div", "row-c", none, false),
        Shape(".zone .row-d", "div", "", true, "div", "row-d", none, true),
        Shape(".zone .row-d, no .zone", "div", "", false, "div", "row-d", none, false),
        Shape(".row-e.tall", "div", "", false, "div", "row-e tall", none, true),
        Shape(".row-e.tall, no .tall", "div", "", false, "div", "row-e", none, false),
        Shape(".row-h[data-row]", "div", "", false, "div", "row-h", mapOf("data-row" to s("1")), true),
        Shape(".row-h[data-row], no data-row", "div", "", false, "div", "row-h", none, false),
        Shape(".row-l:nth-child(n)", "div", "", false, "div", "row-l", none, true),
        Shape("ul.feed > li", "ul", "feed", false, "li", "", none, true),
        Shape("ul.feed > li, no .feed", "ul", "", false, "li", "", none, false),
        Shape(".stack > *", "div", "stack", false, "div", "", none, true),
    )
    fun rowEl(sh: Shape) = d.createElement(sh.rtag, mapOf("style" to st("height" to n(30.0)), "className" to s(sh.rcls)) + sh.attrs)
    val boxes = shapes.map { sh -> el(sh.ctag, st(), cls = sh.ccls).also { b -> repeat(3) { d.append(rowEl(sh), b) } } }
    val serverBoxes = shapes.map { sh -> el(sh.ctag, st(), cls = sh.ccls) } // (the renderer asks before it builds a row)
    // virtual-list-explicit-optin: `--native-virtual-list` on the list or its rows decides, content-visibility never does
    fun rowsOf(k: Int, cls: String = "") = Array(k) { el("div", st("height" to n(30.0)), cls = cls) }
    val on = st("--native-virtual-list" to s("on"))
    val optin = linkedMapOf(
        "rows of content-visibility: auto (no opt-in now)" to (el("div", st(), *rowsOf(3, "cv-row")) to false),
        "70 rows of one kind (the automatic rule)" to (el("div", st(), *rowsOf(70)) to true),
        "70 rows, the list off" to (el("div", st(), *rowsOf(70), cls = "off-list") to false),
        "70 rows, the rows off" to (el("div", st(), *rowsOf(70, "off-row")) to false),
        "3 rows, the list on (class)" to (el("div", st(), *rowsOf(3), cls = "on-list") to true),
        "3 rows, the list on (inline)" to (el("div", on, *rowsOf(3)) to true),
        "3 rows, the list on, the rows off (off wins)" to (el("div", st(), *rowsOf(3, "off-row"), cls = "on-list") to false),
        "3 rows inside an on element (not inherited)" to (el("div", st(), *rowsOf(3)) to false))
    val wrap = el("div", st(), optin.getValue("3 rows inside an on element (not inherited)").first, cls = "on-wrap")
    // the row layout of a forced list: each row as it would be fully built (aspect-ratio cards, absolutely placed children)
    val vlCards = Array(3) { card() }
    val vl = el("div", on, *vlCards.map { it.li }.toTypedArray())
    val selfOn = card("--native-virtual-list" to s("on"))
    val gridCards = Array(2) { card() }
    val gridOn = el("ul", st("display" to s("grid"), "gridTemplateColumns" to s("repeat(2, minmax(0, 1fr))"), "gap" to n(16.0), "--native-virtual-list" to s("on")),
        *gridCards.map { it.li }.toTypedArray())
    // virtual-list-explicit-optin-skeptic: every row decides, not the first alone. Out-of-flow rows after an in-flow
    // first one (c05: a forced card; k21: inset-0 and a badge after a row; c03: 70 rows of one kind and a badge), floated
    // (k20), inline-block (k36) and reordered (k29) rows keep the container fully built; `ON` is `on` (k02)
    fun absEl(vararg p: Pair<String, NNValue>) = el("div", st("position" to s("absolute"), *p))
    val c05 = card("--native-virtual-list" to s("on")).also { d.insert(el("div", st("height" to n(20.0))), it.li, it.fill) }
    val k21Inset = absEl("top" to n(0.0), "right" to n(0.0), "bottom" to n(0.0), "left" to n(0.0))
    val k21Badge = absEl("right" to n(10.0), "bottom" to n(10.0), "width" to n(20.0), "height" to n(20.0))
    val k21 = el("div", st("position" to s("relative"), "--native-virtual-list" to s("on")), el("div", st("height" to n(100.0))), k21Inset, k21Badge)
    val c03Badge = absEl("top" to n(10.0), "right" to n(10.0), "width" to n(20.0), "height" to n(20.0))
    val c03 = el("div", st("position" to s("relative")), *rowsOf(70), c03Badge)
    val k02 = el("div", st("--native-virtual-list" to s("ON")), *rowsOf(3))
    val serverBox = el("div", st())
    fun three(vararg p: Pair<String, NNValue>) = Array(3) { el("div", st("width" to n(100.0), "height" to n(30.0), *p)) }
    val k29Rows = three(); val k29 = el("div", st("display" to s("flex"), "flexDirection" to s("column"), "--native-virtual-list" to s("on")), *k29Rows)
    fun col(vararg p: Pair<String, NNValue>) = st("display" to s("flex"), "flexDirection" to s("column"), "height" to n(200.0), "--native-virtual-list" to s("on"), *p)
    val k16Rows = Array(3) { el("div", st("height" to n(30.0))) }; val k16 = el("div", col("justifyContent" to s("space-between")), *k16Rows)
    val k17Rows = Array(3) { el("div", st("flex" to n(1.0))) }; val k17 = el("div", col(), *k17Rows)
    k29Rows[0].let { d.setProps(it, mapOf("style" to st("width" to n(100.0), "height" to n(30.0), "order" to n(1.0)))) }
    val zone = el("section", st(), cls = "zone")
    val outside = el("section", st())
    for ((i, sh) in shapes.withIndex()) { d.append(boxes[i], if (sh.zone) zone else outside); d.append(serverBoxes[i], if (sh.zone) zone else outside) }
    val body = el("body", st("width" to n(300.0)),
        el("ul", st("display" to s("grid"), "gridTemplateColumns" to s("repeat(1, minmax(0, 1fr))"), "gap" to n(16.0)), c("grid 1fr"), c("grid 1fr, 2nd")),
        el("ul", st(), c("block")),
        el("ul", st("display" to s("flex"), "flexDirection" to s("column")), c("flex column")),
        el("ul", st("display" to s("grid"), "gridTemplateColumns" to s("repeat(1, minmax(0, 1fr))")), c("grid 1fr, no overflow")),
        feed, zone, outside, *optin.values.map { it.first }.filter { it.parent == null }.toTypedArray(), wrap, vl, el("ul", st(), selfOn.li), gridOn,
        el("ul", st(), c05.li), k21, c03, k02, k29, k16, k17, serverBox)
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); d.flush(); drain()
    d.setVisibleRect(0.0, 100000.0); drain() // every row of the lists near the screen: all of them
    fun f(e: NNElement) = e.box?.layoutFrame?.toList()
    var fails = 0
    var ran = 0
    fun check(ok: Boolean, what: String) { ran++; if (!ok) { fails++; println("FAIL edge-blockers-8-12: $what") } }
    for ((name, k) in cases) {
        val li = f(k.li); val fill = f(k.fill); val inset = f(k.inset); val text = f(k.text)
        check(k.li.virtual == null, "the card ($name) became a virtual list (a rule that does not match its rows opted it in)")
        check(li != null && li[2] == 300f && li[3] == 225f && fill?.subList(2, 4) == listOf(300f, 225f) && inset == listOf(0f, 0f, 300f, 225f) &&
            text == listOf(20f, 225f - 18f - 40f, 260f, 40f),
            "an aspect-ratio card's absolute children ($name): card $li, fill $fill, inset-0 $inset, bottom text $text; wanted card 300 × 225, " +
                "fill / inset-0 0,0 300 × 225, text 20,167 260 × 40 (Chrome 157)")
    }
    check(feed.virtual != null, "rows whose own class sets --native-virtual-list: on form a virtual list")
    for ((name, v) in optin) check((v.first.virtual != null) == v.second, "virtual-list-explicit-optin: $name: a list ${v.first.virtual != null}, want ${v.second}")
    check(wrap.virtual == null, "virtual-list-explicit-optin: the on element with one child is no list")
    val lines = synchronized(devLog) { devLog.toList() }
    check(lines.contains("next-native: div: 70 rows -> native virtual list (64+ rows)") &&
        lines.contains("next-native: div.off-list: 70 rows kept built (--native-virtual-list: off on the list)") &&
        lines.any { it.startsWith("next-native: ul: 2 rows kept built (--native-virtual-list: on on the list, but its rows are not one column") },
        "virtual-list-explicit-optin: the dev log's lines: $lines")
    check(optin.getValue("70 rows of one kind (the automatic rule)").first.virtual?.reason == "64+ rows" &&
        optin.getValue("3 rows, the list on (class)").first.virtual?.reason == "--native-virtual-list: on on the list",
        "virtual-list-explicit-optin: the reasons inspect shows: ${optin.values.map { it.first.virtual?.reason }}")
    // forced on: a row lays out exactly as fully built (Chrome 157: the cards 300 × 225 one under the other; 2 columns:
    // 142 × 106.5 side by side, 16 apart)
    check(vl.virtual != null, "virtual-list-explicit-optin: a forced list of cards is a list")
    for ((i, k) in vlCards.withIndex()) {
        val li = f(k.li); val fill = f(k.fill); val inset = f(k.inset); val text = f(k.text)
        check(li != null && li[1] == 225f * i && li[2] == 300f && li[3] == 225f && fill?.subList(2, 4) == listOf(300f, 225f) && inset == listOf(0f, 0f, 300f, 225f) &&
            text == listOf(20f, 225f - 18f - 40f, 260f, 40f),
            "virtual-list-explicit-optin: card $i of a forced list: card $li, fill $fill, inset-0 $inset, bottom text $text; wanted card 0,${225 * i} 300 × 225, " +
                "fill / inset-0 0,0 300 × 225, text 20,167 260 × 40 (Chrome 157)")
    }
    for ((name, k) in listOf("a card forced on (its rows absolutely placed)" to selfOn)) {
        val li = f(k.li); val fill = f(k.fill); val inset = f(k.inset); val text = f(k.text)
        check(li != null && li[2] == 300f && li[3] == 225f && fill?.subList(2, 4) == listOf(300f, 225f) && inset == listOf(0f, 0f, 300f, 225f) &&
            text == listOf(20f, 225f - 18f - 40f, 260f, 40f),
            "virtual-list-explicit-optin: $name: list ${k.li.virtual != null}, card $li, fill $fill, inset-0 $inset, bottom text $text; wanted card 300 × 225, fill / inset-0 0,0 300 × 225, text 20,167 260 × 40")
    }
    for ((i, k) in gridCards.withIndex()) {
        val li = f(k.li); val inset = f(k.inset)
        check(li != null && li.subList(0, 3) == listOf(158f * i, 0f, 142f) && kotlin.math.abs(li[3] - 106.5f) < 0.34f && inset != null && inset.subList(0, 3) == listOf(0f, 0f, 142f) && kotlin.math.abs(inset[3] - 106.5f) < 0.34f,
            "virtual-list-explicit-optin: card $i of a forced 2-column grid: list ${gridOn.virtual != null}, card $li, inset-0 $inset; wanted ${158 * i},0 142 × 106.5 (on the 3x pixel grid)")
    }
    run {
        val fill = f(c05.fill); val text = f(c05.text)
        check(c05.li.virtual == null && fill == listOf(0f, 0f, 300f, 225f) && text == listOf(20f, 167f, 260f, 40f),
            "skeptic c05: a forced card whose first child is in flow: list ${c05.li.virtual != null}, fill $fill, text $text; wanted no list, fill 0,0 300 × 225, text 20,167 (Chrome 158)")
        check(k21.virtual == null && f(k21Inset) == listOf(0f, 0f, 300f, 100f) && f(k21Badge) == listOf(270f, 70f, 20f, 20f),
            "skeptic k21: a row, inset-0 and a badge forced on: list ${k21.virtual != null}, inset ${f(k21Inset)}, badge ${f(k21Badge)}; wanted no list, inset 300 × 100, badge 270,70 (Chrome 158)")
        check(c03.virtual == null && f(c03Badge) == listOf(270f, 10f, 20f, 20f),
            "skeptic c03: 70 rows of one kind and a badge: list ${c03.virtual != null}, badge ${f(c03Badge)}; wanted no list, badge 270,10 (Chrome 158)")
        check(k02.virtual?.reason == "--native-virtual-list: on on the list", "skeptic k02: `--native-virtual-list: ON` is on: ${k02.virtual?.reason}")
        check(k29.virtual == null && k29Rows.map { f(it)?.get(1) } == listOf(60f, 0f, 30f),
            "skeptic k29: order: 1 on the first row of a forced column flex: list ${k29.virtual != null}, y ${k29Rows.map { f(it)?.get(1) }}; wanted no list, y 60, 0, 30")
        check(k16.virtual == null && k16Rows.map { f(it)?.get(1) } == listOf(0f, 85f, 170f),
            "skeptic k16: a forced column flex 200 tall, space-between: list ${k16.virtual != null}, y ${k16Rows.map { f(it)?.get(1) }}; wanted no list, y 0, 85, 170 (Chrome 158)")
        val h17 = k17Rows.map { f(it)?.get(3) }
        check(k17.virtual == null && h17.all { it != null && kotlin.math.abs(it - 200f / 3) < 0.34f },
            "skeptic k17: flex: 1 rows of a forced column flex 200 tall: list ${k17.virtual != null}, heights $h17; wanted no list, 66.7 each (Chrome 158)")
        // server rows (NNTreeRenderer's list): the same test
        val absNode = NNNode.Element("div", null, mapOf("style" to st("position" to s("absolute"))), emptyList())
        val plain = NNNode.Element("div", null, emptyMap(), emptyList())
        val bs = serverBox.style!!
        check(NNVirtualList(serverBox, d, NNVirtualList.Source.Nodes(List(70) { plain })).fits(bs, table, d.env), "skeptic: 70 plain server rows fit")
        check(!NNVirtualList(serverBox, d, NNVirtualList.Source.Nodes(List(70) { plain } + absNode)).fits(bs, table, d.env),
            "skeptic c03 (server rows): 70 server rows and an absolutely placed one do not fit")
        // k20 floated and k36 inline-block rows (on a line once fully built: line layout needs fonts the host JVM lacks, so
        // the decision alone here; the layout in the iOS twin)
        for ((name, decl) in listOf("k20 floated" to ("float" to s("left")), "k36 inline-block" to ("display" to s("inline-block")))) {
            val odd = NNNode.Element("div", null, mapOf("style" to st(decl, "width" to n(100.0))), emptyList())
            check(!NNVirtualList(serverBox, d, NNVirtualList.Source.Nodes(listOf(plain, odd, plain))).fits(bs, table, d.env),
                "skeptic $name (server rows): such a row (not the first) does not fit")
        }
    }
    // the Flight side (NNTreeRenderer: server rows): the same test before any element exists
    fun row(cls: String) = NNNode.Element("div", null, mapOf("className" to s(cls)), emptyList())
    val box = el("div", st())
    check(NNVirtualList.serverRows(listOf(row(""), row(""), row("")), box, table, d.env) == null, "server rows opted in by a rule that does not match them")
    check(NNVirtualList.serverRows(listOf(row("feed-row"), row("feed-row")), box, table, d.env) != null, "server rows of an opting-in class are a list")
    check(NNVirtualList.serverRows(listOf(row("cv-row"), row("cv-row")), box, table, d.env) == null, "virtual-list-explicit-optin: server rows of content-visibility: auto are no list")
    check(NNVirtualList.serverRows(List(70) { row("off-row") }, box, table, d.env) == null, "virtual-list-explicit-optin: 70 server rows that say off are no list")
    check(NNVirtualList.serverRows(List(70) { row("") }, box, table, d.env)?.second == "64+ rows", "virtual-list-explicit-optin: 70 plain server rows are a list (the automatic rule)")
    check(NNVirtualList.serverRows(List(70) { row("") }, el("div", st(), cls = "off-list").also { d.append(it, body) }, table, d.env) == null, "virtual-list-explicit-optin: 70 server rows of a list that says off are no list")
    check(NNVirtualList.serverRows(listOf(row(""), row("")), el("div", on).also { d.append(it, body) }, table, d.env)?.second == "--native-virtual-list: on on the list",
        "virtual-list-explicit-optin: 2 server rows of a list that says on (inline) are a list")
    check(NNVirtualList.serverRows(listOf(row("wide-row"), row("wide-row")), box, table, d.env) == null, "an opt-in under a media condition that is false (402 px < 600)")
    check(NNVirtualList.serverRows(listOf(row("wide-row"), row("wide-row")), box, table, d.env.copy(width = 700.0)) != null, "the same opt-in when the condition holds (700 px)")
    for ((i, sh) in shapes.withIndex()) {
        check((boxes[i].virtual != null) == sh.list, "rows of `${sh.name}` --native-virtual-list: on: a list ${boxes[i].virtual != null}, want ${sh.list}")
        val node = NNNode.Element(sh.rtag, null, mapOf("className" to s(sh.rcls)) + sh.attrs, emptyList())
        val server = NNVirtualList.serverRows(listOf(node, node, node), serverBoxes[i], table, d.env) != null
        check(server == sh.list, "server rows of `${sh.name}`: a list $server, want ${sh.list}")
    }
    // Native options. Both Flight and live children must respect the local override.
    for ((app, local, count) in listOf(Triple("off", "on", 3), Triple("on", "off", 65),
        Triple("on", "auto", 63), Triple("off", "auto", 64), Triple("on", "", 3), Triple("off", "", 65))) {
        table.virtualList = app
        val enabled = if (local == "auto") count >= 64 else local.ifEmpty { app } == "on"
        val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), d.env).also { it.schedule = {} }
        val root = doc.createElement("html")
        val props = mutableMapOf<String, NNValue>("style" to st("--native-virtual-list" to s(if (enabled) "off" else "on")))
        if (local.isNotEmpty()) props["data-native-virtual-list"] = s(local)
        val list = doc.createElement("div", props)
        check((NNVirtualList.serverRows(List(count) { row("") }, list, table, d.env) != null) == enabled, "server list $app/$local")
        repeat(count) { doc.append(doc.createElement("div"), list) }
        doc.append(list, root); doc.setRoot(root); doc.flush()
        check((list.virtual != null) == enabled, "element list $app/$local")
        doc.setProps(list, mapOf("data-native-virtual-list" to s(if (enabled) "off" else "on"))); doc.flush()
        check((list.virtual != null) != enabled, "changed list $app/$local")
        doc.dispose()
    }
    fun mountedList(count: Int, props: Map<String, NNValue>, rowCSS: String? = null): Pair<NNDocument, NNElement> {
        val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), d.env).also { it.schedule = {} }
        val style = mutableMapOf<String, NNValue>("height" to n(40.0))
        if (rowCSS != null) style["--native-virtual-list"] = s(rowCSS)
        val row = NNNode.Element("div", null, mapOf("style" to NNValue.Obj(style)), emptyList())
        val section = NNNode.Element("section", null, props, List(count) { row })
        val root = NNTreeRenderer(doc).render(listOf(NNNode.Element("html", null, emptyMap(), listOf(section)))).root!!
        doc.setRoot(root); doc.flush()
        return doc to root.children.first()
    }
    table.virtualList = null
    for ((count, rowCSS, expected) in listOf(Triple(40, null, null), Triple(65, "off", null),
        Triple(40, "on", "--native-virtual-list: on on its rows"), Triple(65, null, "64+ rows"))) {
        val (doc, list) = mountedList(count, mapOf("data-native-virtual-list" to s("on"), "style" to st("display" to s("block"))), rowCSS)
        check(list.virtual != null && list.children.size < count, "forced server list: $count rows, built ${list.children.size}")
        doc.setProps(list, mapOf("data-native-virtual-list" to null)); doc.flush()
        check(list.virtual?.reason == expected && (expected != null || list.children.size == count),
            "removed server override: $count rows, CSS $rowCSS, built ${list.children.size}, reason ${list.virtual?.reason}")
        doc.dispose()
    }
    for ((source, reason) in listOf("local" to "data-native-virtual-list: on", "app" to "config virtualList: on",
        "css" to "--native-virtual-list: on on the list", "auto" to "")) {
        table.virtualList = if (source == "app") "on" else null
        val style = mutableMapOf<String, NNValue>("display" to s("grid"))
        if (source == "css") style["--native-virtual-list"] = s("on")
        val props = mutableMapOf<String, NNValue>("id" to s("grid-$source"), "style" to NNValue.Obj(style))
        if (source == "local") props["data-native-virtual-list"] = s("on")
        val count = if (source == "auto") 65 else 3
        val (doc, grid) = mountedList(count, props)
        doc.flush()
        val prefix = "next-native: section#grid-$source: $count rows kept built ("
        val messages = synchronized(devLog) { devLog.filter { it.startsWith(prefix) } }
        check(grid.virtual == null && grid.children.size == count, "fully built grid: $source")
        check(if (source == "auto") messages.isEmpty() else messages.singleOrNull()?.startsWith(prefix + reason + ", but its rows are not one column") == true,
            "grid rejection: $source, messages $messages")
        doc.dispose()
    }
    table.virtualList = null
    run {
        val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), d.env).also { it.schedule = {} }
        val root = doc.createElement("html", mapOf("data-native-haptic" to s("light"), "data-native-back-swipe" to s("on")))
        val trigger = doc.createElement("div", mapOf("\$nnTrigger" to s("x"), "style" to st("--native-haptic" to s("none"))))
        val overlay = doc.createElement("nn-overlay", mapOf("style" to st("display" to s("block")), "kind" to s("dialog"), "for" to s("x"), "open" to NNValue.Bool(true), "modal" to NNValue.Bool(true)))
        val popup = doc.createElement("div", mapOf("\$nnPart" to s("popup"), "style" to st("--native-presentation" to s("sheet"))))
        doc.append(doc.createElement("div"), popup); doc.append(popup, overlay)
        doc.append(trigger, root); doc.append(overlay, root); doc.setRoot(root); doc.flush()
        check(trigger.style?.native?.get("data-native-haptic") == "light", "inherited haptic overrides CSS")
        check(dev.nextnative.app.NNSegmentSlide.backSwipe(trigger, "fade", null, 874f), "local swipe opt-in")
        check(doc.sheets.isSheet(overlay) && dev.nextnative.dom.NNFocus.scope(doc) === overlay, "legacy modal scope")
        doc.setProps(popup, mapOf("data-native-overlay" to s("none"))); doc.flush()
        check(!doc.sheets.isSheet(overlay) && dev.nextnative.dom.NNFocus.scope(doc) !== overlay &&
            !doc.overlays.locksPage && !doc.overlays.dismissTop("back"), "none releases modal scope and Back while controlled")
        doc.setProps(root, mapOf("data-native-back-swipe" to s("off")))
        check(!dev.nextnative.app.NNSegmentSlide.backSwipe(trigger, "slide", null, 874f), "local swipe opt-out")
        doc.dispose()
    }
    println("edge-blockers-8-12 aspect-ratio card, absolute children, list opt-in: ${ran - fails}/$ran passed")
    exitProcess(if (fails == 0) 0 else 1)
}

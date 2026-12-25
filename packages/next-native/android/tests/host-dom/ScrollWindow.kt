// Fixed-height rows in their own scrollport. No Android views on this host.
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""
    {"v":1,"rem":16,"inherited":[],"local":[],
     "tags":{"div":[[1,"",{"display":"block"}]]},
     "classes":{"port":[[10,"",{"overflowY":"scroll","height":200}]],
                "row":[[10,"",{"display":"flex","height":50}]],
                "up":[[10,"",{"height":50,"position":"relative","top":-2500}]],
                "down":[[10,"",{"height":50,"position":"relative","top":300}]],
                "overflow":[[10,"",{"width":40,"height":350}]],
                "oversized":[[10,"",{"width":600,"height":350}]],
                "block":[[10,"",{"height":50}]],
                "clipped":[[10,"",{"height":50.5,"overflowX":"hidden","overflowY":"hidden"}]],
                "wide":[[10,"",{"width":600,"height":40}]],
                "clipX":[[10,"",{"height":50,"overflowX":"clip","overflowY":"visible"}]],
                "clipY":[[10,"",{"height":50,"overflowX":"visible","overflowY":"clip"}]],
                "fraction":[[10,"",{"height":50.25}]],
                "tall":[[10,"",{"height":80}]],"sticky":[[10,"",{"position":"sticky","height":50}]]}}
    """.toByteArray())
    ScrollFixture(table).checkWindow()
    checkScrollGeometry(table)
}

private class ScrollFixture(table: NNStyleTable) {
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(false, 360.0, 800.0))
    val queue = ArrayDeque<Runnable>()
    init { d.schedule = { queue.add(it) } }
    fun drain() { repeat(100) { (queue.removeFirstOrNull() ?: return).run() }; error("fill never settled") }
    fun cls(name: String) = mapOf("className" to NNValue.Str(name))
    fun node(name: String, parent: NNElement? = null) =
        d.createElement("div", cls(name)).also { if (parent != null) d.append(it, parent) }
    val root = node("")
    val port = node("port", root)
}

private fun ScrollFixture.checkWindow() {
    val rows = List(76) { node("row", port) }
    val sibling = node("row", root)
    node("tall", sibling)
    d.setRoot(root)
    d.flush(); drain()
    val list = checkNotNull(port.virtual)
    val box = checkNotNull(port.box)
    check(list.scrollsItself && list.scroller === box && list.builtCount in 4..20)
    check(box.contentExtent[1] == 3800f && list.rowFrame(rows[70])!![1] == 3500f)
    check(!sibling.box!!.needsSync)
    val reused = sibling.box!!.reusedLayouts
    d.flush(); drain()
    check(sibling.box!!.reusedLayouts > reused)
    list.noteLiveFrame(System.nanoTime() + 300_000_000L)
    d.flush(); drain()
    check(list.builtCount == 6) { "stationary row count ${list.builtCount}" }
    d.setScrollOffset(box, null, 2500f); drain()
    check(list.builtCount > 8) // directional prefetch restored
    check(rows[50].box != null && rows[0].box == null)
    d.setProps(rows[2], cls("tall")); d.flush(); drain()
    check(list.rowFrame(rows[50])!![1] == 2530f && d.scrollOffset(box) == 2530f)
    d.buildRowAround(rows[3])
    check(rows[3].box!!.layoutFrame[1] == 180f)
    d.setProps(rows[3], cls("sticky")); d.flush(); drain()
    check(port.virtual == null && rows.all { it.box != null })
    check(d.scrollOffset(port.box!!) == 2530f)
    d.dispose()
    println("ScrollWindow: extent, reuse, scroll, anchor, reveal and fallback passed")
}

// Use the same geometry read as JS, including before the last row enters the window.
private fun checkScrollGeometry(table: NNStyleTable) {
    val failures = mutableListOf<String>()
    fun probe(name: String, expected: Double, setup: ScrollFixture.(List<NNElement>) -> Unit) {
        with(ScrollFixture(table)) {
            val rows = List(76) { node("row", port) }
            setup(rows)
            d.setRoot(root)
            fun read(): Double {
                d.flush(); drain()
                return NNFormsBridge.geometry(port, d)["scrollHeight"] as Double
            }
            val first = read()
            if (name == "up" && rows[50].box?.layoutFrame?.get(1) != 0f)
                failures.add("row 50 should be built at y=0, got ${rows[50].box?.layoutFrame?.get(1)}")
            val again = read()
            d.setScrollOffset(port.box!!, null, 3600f)
            val heights = listOf(first, again, read())
            println("ScrollWindow $name: $heights")
            if (heights.any { it != expected }) failures.add("$name expected $expected, got $heights")
            d.dispose()
        }
    }
    probe("up", 3800.0) { d.setProps(it[50], cls("up")) }
    probe("down", 4100.0) { d.setProps(it.last(), cls("down")) }
    probe("overflow", 4100.0) { node("overflow", it.last()) }
    // Chrome: a single scrollable overflow value makes the omitted axis auto.
    // Read again with a relative sibling forcing full layout, even for hidden.
    for (axis in listOf("overflowX", "overflowY")) for (value in listOf("hidden", "auto", "scroll", "clip", "visible")) {
        with(ScrollFixture(table)) {
            val rows = List(76) { node("block", port) }
            d.setProps(rows[74], mapOf("style" to NNValue.Obj(mapOf(axis to NNValue.Str(value)))))
            node("oversized", rows[74])
            d.setRoot(root)
            val width = if (value == "visible" || value == "clip" && axis == "overflowY") 600.0 else 360.0
            val height = if (value == "visible" || value == "clip" && axis == "overflowX") 4050.0 else 3800.0
            fun readSize() {
                d.flush(); drain()
                val g = NNFormsBridge.geometry(port, d)
                if (g["scrollWidth"] != width || g["scrollHeight"] != height)
                    failures.add("$axis $value expected $width x $height, got ${g["scrollWidth"]} x ${g["scrollHeight"]}")
            }
            readSize()
            // Nested auto/scroll containers require their own boxes on Android.
            if ((port.virtual != null) != (value == "hidden")) failures.add("$axis $value windowed=${port.virtual != null}")
            d.setProps(rows[0], mapOf("style" to NNValue.Obj(mapOf("position" to NNValue.Str("relative")))))
            readSize()
            check(port.virtual == null)
            d.dispose()
        }
    }
    for (axis in listOf("clipX", "clipY")) with(ScrollFixture(table)) {
        val rows = List(76) { node("row", port) }
        d.setProps(rows[74], cls(axis))
        node(if (axis == "clipX") "overflow" else "wide", rows[74])
        d.setRoot(root)
        d.flush(); drain()
        val g = NNFormsBridge.geometry(port, d)
        val size = g[if (axis == "clipX") "scrollHeight" else "scrollWidth"]
        if (size != (if (axis == "clipX") 4050.0 else 600.0)) failures.add("$axis scroll extent $size")
        if (port.virtual != null || rows[74].box == null) failures.add("$axis hid a row with an open overflow axis")
        d.dispose()
    }
    probe("fraction", 3819.0) { rows -> rows.forEach { d.setProps(it, cls("fraction")) } }
    check(failures.isEmpty()) { failures.joinToString() }

    // 50.5 CSS px is exactly 101 device pixels. Clipped content can stay windowed
    // until a change on an unbuilt row exposes its overflow.
    with(ScrollFixture(table)) {
        val rows = List(76) { node("clipped", port).also { node("overflow", it) } }
        d.setRoot(root)
        d.flush(); drain()
        check(port.virtual != null && rows.last().box == null && port.box!!.contentExtent[1] == 3838f)
        d.setProps(rows.last(), cls("row"))
        d.flush(); drain()
        check(port.virtual == null && port.box!!.contentExtent[1] == 4137.5f)
        d.dispose()
    }
}

// native-tabbar-hook: the app's own code on the tab bar (modules/NNTabBarCustomizing),
// nn-core's half. On a compact window an app with a hook gets the bar's items (NNTabRail.tabBar), the markup staying the
// bar; while the app shows a bar of its own the markup is hidden (and back after); from 600 dp the rail has the same items
// (shownAsRail). Without a hook a compact window has none. Also tab-switch-transitions (-
// transitions.md): the bar's `--native-tabbar-transition` and box in the transaction (main: app/NNTabSwitch). Usage: as
// A11yLeftovers.kt

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "nav": [[3, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0)).also { it.schedule = { } }
    fun s(v: String) = NNValue.Str(v)
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    val tabs = listOf("/", "/two").map { href ->
        el("a", mapOf("href" to s(href), "data-nn-tab" to s(href)) + (if (href == "/two") mapOf("aria-current" to s("page")) else emptyMap()), listOf(d.createText("T$href")))
    }
    val action = el("button", mapOf("data-nn-tab-action" to s("")), listOf(d.createText("New")))
    val bar = el("nav", mapOf("data-nn-primitive" to s("tab-bar"), "className" to s("native-tabbar")), tabs + action)
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(el("main"), bar)))))
    d.rail.baseWidth = 412.0
    d.rail.decide()
    check(d.rail.tabBar() == null && !bar.isHidden) { "no hook: no spec on a compact window" }

    d.rail.customized = true
    d.rail.decide()
    val spec = d.rail.tabBar()
    check(spec?.rail?.items?.map { Triple(it.href, it.label, it.current) } ==
        listOf(Triple("/", "T/", false), Triple("/two", "T/two", true), Triple(null, "New", false))) { "the items: ${spec?.rail?.items?.map { listOf(it.href, it.label, it.current) }}" }
    check(spec?.shownAsRail == false && !bar.isHidden && d.rail.spec() == null) { "compact: the markup stays the bar, no rail" }
    d.rail.decide()
    check(d.rail.tabBar() === spec) { "the same object while nothing changed" }
    // a segment swap under the bar's layout (NNScreen.markTab): the shown page's tab is selected, what didSelect gets
    fun selected(): List<String?> { d.rail.decide(); return d.rail.tabBar()?.rail?.items.orEmpty().filter { it.current }.map { it.href } }
    d.rail.mark("/?q=1")
    check(selected() == listOf<String?>("/") && tabs[0].props["data-active"] != null && tabs[1].props["data-active"] == null) { "mark /: ${selected()}" }
    d.rail.mark("/two/detail")
    check(selected() == listOf<String?>("/two")) { "mark /two/detail: ${selected()}" }
    d.rail.mark("/outside")
    check(selected() == listOf<String?>("/two")) { "a page of no tab keeps the tab it came from: ${selected()}" }
    d.setProps(bar, mapOf("data-nn-navigation-style" to s("web")))
    d.rail.mark("/outside")
    check(selected().isEmpty()) { "navigationStyle web: none, as usePathname(): ${selected()}" }
    d.setProps(bar, mapOf("data-nn-navigation-style" to null))
    d.rail.mark("/two")
    check(selected() == listOf<String?>("/two")) { "mark /two: ${selected()}" }
    d.rail.ownBar = true
    check(d.rail.decide() && bar.isHidden) { "a bar of the app's own hides the markup" }
    check(d.rail.bar == null) { "its items are no Tab stops of the document" }
    d.rail.ownBar = false
    check(d.rail.decide() && !bar.isHidden) { "and back" }
    d.rail.allowed = true; d.rail.baseWidth = 840.0
    d.rail.decide()
    check(d.rail.tabBar()?.shownAsRail == true && d.rail.spec() === d.rail.tabBar()?.rail && bar.isHidden) { "the rail: the same items" }
    bar.style?.let { }
    d.setProps(bar, mapOf("className" to s("")))
    d.rail.allowed = false; d.rail.decide()
    check(d.rail.tabBar() == null) { "no system tab bar (no native-tabbar): none" }

    // --native-tabbar-transition: declared (a stylesheet's class), else the utility class, else fade; the bar's box
    // while it shows (none while the rail shows it); the same object while unchanged
    val t2 = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
        "nav": [[2, "", {"display": "block", "height": 80}]]}, "classes": {"slide": [[3, "", {"--native-tabbar-transition": "slide"}]],
        "system": [[4, "", {"--native-tabbar": "system"}]], "sidebar": [[5, "", {"--native-tabbar": "sidebar"}]],
        "wide": [[6, "w>=720", {"--native-tabbar": "system"}]]}}""".toByteArray())
    val d2 = NNDocument(t2, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0)).also { it.schedule = { } }
    var sent: dev.nextnative.dom.NNTabTransition? = null
    d2.onTransaction = { sent = it.tabTransition }
    val bar2 = d2.createElement("nav", mapOf("data-nn-primitive" to s("tab-bar"), "className" to s("native-tabbar")))
    d2.setRoot(d2.createElement("html").also { h -> d2.append(d2.createElement("body").also { b -> d2.append(bar2, b) }, h) })
    d2.flush()
    val fade = sent
    check(fade?.style == "fade" && fade.bar != null && fade.bar === bar2.box) { "default fade, the bar's box: ${fade?.style} ${fade?.bar}" }
    d2.setProps(bar2, mapOf("aria-label" to s("Tabs"))); d2.flush()
    check(sent === fade) { "the same object while unchanged" }
    for ((cls, want) in listOf("native-tabbar slide" to "slide", "native-tabbar native-tabbar-transition-none" to "none",
                               "native-tabbar native-tabbar-transition-slide" to "slide", "native-tabbar native-tabbar-transition-fade" to "fade")) {
        d2.setProps(bar2, mapOf("className" to s(cls))); d2.flush()
        check(sent?.style == want) { "$cls: ${sent?.style} (want $want)" }
    }
    d2.rail.allowed = true; d2.rail.baseWidth = 840.0; d2.setProps(bar2, mapOf("className" to s("native-tabbar slide"))); d2.flush()
    check(sent?.style == "slide" && sent?.bar == null) { "the rail shows the bar: no box (${sent?.bar})" }

    // At the same wide window size, the declared value wins over the utility class fallback.
    for ((mode, width) in listOf("sidebar" to 840.0, "system" to 760.0)) {
        d2.setProps(bar2, mapOf("className" to s("native-tabbar $mode"))); d2.flush()
        check(d2.rail.shown == (mode == "system") && bar2.isHidden == d2.rail.shown && d2.env.width == width) {
            "--native-tabbar: $mode at 840 dp: rail=${d2.rail.shown}, hidden=${bar2.isHidden}, width=${d2.env.width}"
        }
    }

    // A media query first requests the system bar on unfold. The same markup returns on fold.
    d2.setProps(bar2, mapOf("className" to s("wide")))
    for (width in listOf(412.0, 840.0, 412.0, 840.0)) {
        val wide = width == 840.0
        d2.rail.allowed = wide
        d2.rail.baseWidth = width
        d2.env = d2.env.copy(width = width)
        d2.flush()
        check(d2.rail.shown == wide && bar2.isHidden == wide && d2.env.width == (if (wide) 760.0 else 412.0)) {
            "width-dependent tab bar at $width dp: rail=${d2.rail.shown}, hidden=${bar2.isHidden}, width=${d2.env.width}"
        }
    }

    // segment-transition-switch: `--native-segment-transition` of a swapped segment (app/NNSegmentSlide.declaredMotion,
    // iOS NNSegmentTransition.declaredMotion; DOM `sts`): inherited from html, a class, the declared value over a class
    val t3 = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"div": [[0, "", {"display": "block"}]]},
        "classes": {"still": [[1, "", {"--native-segment-transition": "none"}]], "slid": [[2, "", {"--native-segment-transition": " slide "}]]}}""".toByteArray())
    val d3 = NNDocument(t3, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0)).also { it.schedule = { } }
    fun div(cls: String, vararg kids: NNElement) = d3.createElement("div", if (cls.isEmpty()) emptyMap() else mapOf("className" to s(cls))).also { e -> kids.forEach { d3.append(it, e) } }
    val seg = List(4) { div("") }
    d3.setRoot(div("still", div("", seg[0]), div("native-segment-transition-fade", seg[1]), div("slid native-segment-transition-fade", seg[2])))
    d3.flush()
    val loose = div("p-4 native-segment-transition-fade", div("", seg[3]))
    val read = seg.map { dev.nextnative.app.NNSegmentSlide.declaredMotion(it, t3) } + dev.nextnative.app.NNSegmentSlide.declaredMotion(div(""), t3) +
        dev.nextnative.app.NNSegmentSlide.declaredMotion(null, t3)
    check(read == listOf("none", "fade", "slide", "fade", "auto", "auto") && loose.parent == null) { "--native-segment-transition read as $read" }
    val whole = floatArrayOf(0f, 0f, 412f, 900f)
    val middle = floatArrayOf(0f, 64f, 412f, 744f)
    fun motion(r: FloatArray?, element: NNElement = div("")) =
        dev.nextnative.app.NNSegmentSlide.motion(element, t3, r?.let { NNFormsBridge.SegmentLayout(it, false) }, 900f)
    check(motion(whole) == "slide" && motion(null) == "slide") { "wrapper-only routes still slide" }
    check(motion(middle) == "swap" && motion(floatArrayOf(0f, 0f, 412f, 820f)) == "swap" &&
        motion(whole + floatArrayOf(64f, 412f)) == "swap") { "shared bars or column swap in place" }
    check(motion(middle, seg[2]) == "slide" && motion(middle, seg[0]) == "none") { "explicit motion wins" }
    // Cork C-208. Scroll a catalogue past its header. The slide band now fills the viewport, but Back must
    // still follow the same swap entry instead of previewing a partly restored catalogue.
    fun scrolledMotion(header: Map<String, NNValue>?, cls: String = ""): String {
        val doc = NNDocument(t3, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0)).also { it.schedule = { } }
        fun block(style: Map<String, NNValue>) = doc.createElement("div", mapOf("style" to NNValue.Obj(style)))
        val root = doc.createElement("div", mapOf("className" to s(cls)))
        if (header != null) doc.append(block(header), root)
        val segment = block(emptyMap())
        doc.append(block(mapOf("height" to s("3000px"))), segment)
        doc.append(segment, root)
        doc.setRoot(root)
        doc.flush()
        NNFormsBridge.scrollPage(doc, 610f)
        val layout = NNFormsBridge.segmentLayout(doc, segment)
        check(doc.pageScrollTop() == 610f && layout?.rect?.contentEquals(whole) == true) {
            "expected the full band after scrolling to 610, got ${doc.pageScrollTop()} and ${layout?.rect?.contentToString()}"
        }
        return dev.nextnative.app.NNSegmentSlide.motion(segment, t3, layout, 900f)
    }
    val header = mapOf("height" to s("104px"))
    check(scrolledMotion(header) == "swap") { "scrolling past a shared header cannot enable a page preview" }
    check(scrolledMotion(header, "slid") == "slide") { "a declared slide still wins with shared content" }
    check(scrolledMotion(null) == "slide") { "a wrapper alone still slides when scrolled" }
    check(scrolledMotion(header + ("visibility" to s("hidden"))) == "slide") { "an invisible header is not shared chrome" }
    check(scrolledMotion(header + mapOf("position" to s("fixed"), "left" to s("412px"), "width" to s("412px"))) == "slide") {
        "an offscreen drawer should not turn a full slide into a swap"
    }
    // A cached slide preview can contain only section dividers while its client cards are parked.
    run {
        val doc = NNDocument(t3, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0)).also { it.schedule = { } }
        fun height(n: Int) = mapOf("style" to NNValue.Obj(mapOf("height" to s("${n}px"))))
        val root = doc.createElement("div", emptyMap())
        val cards = doc.createElement("div", height(580))
        doc.append(cards, root)
        doc.append(doc.createElement("div", height(80)), root)
        doc.append(doc.createElement("div", height(1400)), root)
        doc.setRoot(root)
        doc.flush()
        NNFormsBridge.scrollPage(doc, 610f)
        fun grow(to: Int) { doc.setProps(cards, height(to)); doc.flush() }
        doc.restoringPreview = true
        grow(600)
        check(doc.pageScrollTop() == 610f) { "a preview divider must not anchor Back during activation" }
        doc.restorePreviewScroll(610f)
        doc.restoringPreview = false
        grow(630)
        check(doc.pageScrollTop() == 640f) { "later changes still anchor: ${doc.pageScrollTop()}" }
        NNFormsBridge.scrollPage(doc, 2300f)
        check(doc.pageScrollTop() < 2300f) { "a preview missing cards clamps an offset below its bottom" }
        doc.restoringPreview = true
        grow(1820)
        doc.restorePreviewScroll(2300f)
        doc.restoringPreview = false
        check(doc.pageScrollTop() == 2300f) { "Back should recover a clamped position: ${doc.pageScrollTop()}" }
    }
    // Product data can finish streaming while a predictive swipe has put the catalogue back in the document.
    run {
        val catalogue = dev.nextnative.app.NNScreen.Documents(listOf("/catalogue"), 0)
        val product = catalogue.pushing("/product", "/product")
        val entry = product.render
        check(product.acceptsAnswer("/product", entry, "/product", null)) { "the loading product accepts its stream" }
        check(!product.acceptsAnswer("/product", entry, "/product", "/catalogue")) { "a product stream must not patch the catalogue preview" }
        check(product.acceptsAnswer("/product", entry, "/product", "/product")) { "cancelling Back restores the product and its answer" }
        check(!product.at(0).acceptsAnswer("/product", entry, "/catalogue", null)) { "committing Back keeps the catalogue" }
        val again = product.pushing("/other", "/other").pushing("/product", "/product")
        check(!again.acceptsAnswer("/product", entry, "/product", null)) { "a second visit must not take the first visit's answer" }
    }
    val backMotions = listOf(motion(whole), motion(middle), motion(middle, seg[2]), motion(middle, seg[0]), "fade", null)
    check(backMotions.map { dev.nextnative.app.NNSegmentSlide.previewsBack(it) } ==
        listOf(true, false, true, false, false, false)) { "only slides should preview predictive Back: $backMotions" }
    check(backMotions.map { dev.nextnative.app.NNSegmentSlide.animatesTraversal(it) } ==
        listOf(true, false, true, false, true, false)) { "a committed Back should leave swaps in place: $backMotions" }
    // Predictive Back must leave the page alone while Back belongs to the HTML top layer.
    val layer = d3.topLayer
    // Cork leaves the cart drawer in the DOM with its ARIA attributes even when it slides offscreen.
    // Only a close request registered with the top layer may take Back here.
    val drawer = d3.createElement("div", mapOf("role" to s("dialog"), "aria-modal" to s("true"),
        "style" to NNValue.Obj(mapOf("position" to s("fixed"), "transform" to s("translateX(100%)")))))
    d3.append(drawer, d3.root!!)
    d3.flush()
    check(!layer.closeable && !layer.closeRequest()) { "an offscreen ARIA drawer must not consume Back" }
    val dialog = d3.createElement("dialog", emptyMap())
    val popover = d3.createElement("div", mapOf("popover" to s("auto")))
    d3.append(dialog, d3.root!!)
    d3.append(popover, d3.root!!)
    layer.showModal(dialog)
    check(layer.closeable && layer.isOpen(dialog) && layer.closeRequest() && !layer.closeable) { "Back should close the dialog first" }
    layer.showPopover(popover)
    check(layer.closeable && layer.isOpen(popover) && layer.closeRequest() && !layer.closeable) { "Back should close the popover first" }
    // with the utilities a class's rule may lose the cascade: `native-segment-transition-fade md:native-segment-transition-none`
    // (md active) under html's none computes none, read none (was fade: the class won over the value its parent has)
    val t4 = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"div": [[0, "", {"display": "block"}]]},
        "classes": {"native-segment-transition-none": [[1, "", {"--native-segment-transition": "none"}]],
                    "native-segment-transition-fade": [[2, "", {"--native-segment-transition": "fade"}]],
                    "md:native-segment-transition-none": [[3, "", {"--native-segment-transition": "none"}]]}}""".toByteArray())
    val d4 = NNDocument(t4, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0)).also { it.schedule = { } }
    fun div4(cls: String, vararg kids: NNElement) = d4.createElement("div", if (cls.isEmpty()) emptyMap() else mapOf("className" to s(cls))).also { e -> kids.forEach { d4.append(it, e) } }
    val seg4 = List(2) { div4("") }
    val lost = div4("native-segment-transition-fade md:native-segment-transition-none", seg4[0])
    d4.setRoot(div4("native-segment-transition-none", div4("", lost), div4("native-segment-transition-fade", seg4[1])))
    d4.flush()
    val read4 = seg4.map { dev.nextnative.app.NNSegmentSlide.declaredMotion(it, t4) }
    check(lost.style?.native?.get("--native-segment-transition") == "none" && read4 == listOf("none", "fade")) {
        "--native-segment-transition with the utilities read as $read4, computed ${lost.style?.native?.get("--native-segment-transition")} (want none fade, none)" }

    // ios-backswipe-fixes: a segment slide reaching the page's top / bottom edge takes the status / navigation bar band
    // (NNSegmentSlide.edges; MAIN: the slide began below the status bar and ended at the segment, so the incoming page's
    // band showed under the leaving page)
    val edges = listOf(NNSegmentSlideEdges(141, 2716), NNSegmentSlideEdges(309, 2400), NNSegmentSlideEdges(142, 2715))
    check(edges == listOf(listOf(0, 2856), listOf(309, 2400), listOf(0, 2856))) { "segment slide band: $edges (want [0, 2856], [309, 2400], [0, 2856])" }

    println("tab bar hook: ${checked - failures.size}/$checked")
    failures.forEach { println("FAILED: $it") }
    if (failures.isNotEmpty()) exitProcess(1)
}

/** The slide's band for a page with a 141 px status bar and a 140 px navigation bar on a 2856 px screen. */
private fun NNSegmentSlideEdges(top: Int, bottom: Int) = dev.nextnative.app.NNSegmentSlide.edges(top, bottom, 141, 140, 2856).toList()

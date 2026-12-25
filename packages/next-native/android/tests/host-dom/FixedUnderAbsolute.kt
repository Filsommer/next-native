// welcome-close-zindex: in a full-screen or transparent route an absolute box
// with a z-index above a fixed box's is mounted in the top layer over it (NNPositioning.raiseInSheets), as CSS 2.1 Appendix
// E orders them: Halo's welcome, the cards z 32 / 34 / 36 in a relative stage and the fixed panel z 33 growing from the
// first card. Not (the fix round) one that content left in the route paints over, nor under a newer sheet, nor in an
// ordinary page: its sticky header z 50 and the tab bar slot are under the fixed layer. Usage: java … FixedUnderAbsoluteKt
// (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNStacking
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNRoutePresentation
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL fixed-under-absolute: $what") } }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]],
        "nav": [[3, "", {"display": "block"}]], "a": [[4, "", {"display": "block"}]]}}""".toByteArray())
    fun st(vararg kv: Pair<String, Any>): Map<String, NNValue> =
        mapOf("style" to NNValue.Obj(kv.associate { (k, v) -> k to (if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble())) }))
    val none = listOf(false, false, false)
    /** `panelZ`: the fixed panel's z-index; `inCard`: what the last card holds; `stage`: the stage's style; `header`: a box
     *  before the stage; `route`: presented so over a page, null: an ordinary page. */
    class Page(panelZ: Int, inCard: Map<String, NNValue>? = null, stage: Map<String, NNValue> = st("position" to "relative", "height" to 400), panelFirst: Boolean = false, tall: Int = 0, stripZ: Int = 40,
               header: Map<String, NNValue>? = null, route: NNRoutePresentation.Style? = NNRoutePresentation.Style.FULL_SCREEN_MODAL) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
        fun el(props: Map<String, NNValue>, vararg kids: NNElement, tag: String = "div"): NNElement { val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e }
        fun card(z: Int, top: Int, vararg kids: NNElement) = el(st("position" to "absolute", "left" to 24, "right" to 24, "top" to top, "height" to 188, "zIndex" to z), *kids)
        val cards: List<NNElement>
        val strip: NNElement
        val panel: NNElement
        val main: NNElement
        init {
            d.schedule = { pending.add(it) }
            cards = listOf(card(32, 0), card(34, 100), if (inCard == null) card(36, 200) else card(36, 200, el(inCard)))
            strip = el(st("position" to "fixed", "left" to 0, "top" to 0, "width" to "100%", "height" to 24, "zIndex" to stripZ))
            panel = el(st("position" to "fixed", "left" to 0, "top" to 0, "width" to "100%", "height" to 874, "zIndex" to panelZ))
            val head = listOfNotNull(if (panelFirst) panel else null, header?.let { el(it) }, el(st("height" to 200)), el(stage, *cards.toTypedArray()), el(st("height" to tall)))
            main = el(st("position" to "relative"), *head.toTypedArray())
            if (route == null) d.setRoot(el(emptyMap(), el(emptyMap(), strip, main, tag = "body"), tag = "html"))
            else { // an intercepted route in a modal slot, presented over the page
                d.sheets.presentation = NNRoutePresentation(route)
                fun seg(name: String, slot: String, depth: Int, vararg kids: NNElement) =
                    el(mapOf("slot" to NNValue.Str(slot), "depth" to NNValue.Number(depth.toDouble()), "segment" to NNValue.Str(name)), *kids, tag = "nn-segment")
                val slot = seg("(__SLOT__)", "modal", 1, seg("(.)welcome", "children", 2, seg("__PAGE__", "children", 3, strip, main)))
                d.setRoot(el(emptyMap(), el(emptyMap(), el(st("height" to 300)), slot, tag = "body"), tag = "html"))
            }
            flush()
            if (!panelFirst) { d.append(panel, main); flush() } // a card was tapped
        }
        val topRoot get() = d.positioning.topRoot
        fun raised() = cards.map { it.box!!.paintHost === topRoot || it.box!!.paintHost === d.positioning.fixedRoot }
        /** A drawer presented as a sheet. */
        fun drawer(open: Boolean): NNElement {
            val popup = el(mapOf("\$nnPart" to NNValue.Str("popup"), "role" to NNValue.Str("dialog")), el(st("height" to 100)))
            return el(mapOf("kind" to NNValue.Str("drawer"), "for" to NNValue.Str("sheet"), "open" to NNValue.Bool(open), "modal" to NNValue.Bool(false)),
                el(mapOf("\$nnPart" to NNValue.Str("positioner")), popup), tag = "nn-overlay")
        }
    }
    // Halo's welcome is a full-screen route: its fixed boxes are in the top layer, over the sheet that shows its content
    for (style in listOf(NNRoutePresentation.Style.FULL_SCREEN_MODAL, NNRoutePresentation.Style.TRANSPARENT_MODAL)) {
        val r = Page(33, tall = 2000, route = style)
        val top = r.d.positioning.top.map { it.owner }
        check(top == listOf(r.strip, r.panel), "$style: the route's fixed boxes are in the top layer: ${top.size}")
        check(r.raised() == listOf(false, true, true), "$style: the z-34 and z-36 cards are over its panel z 33: ${r.raised()}")
        val kids = r.d.positioning.topChildren(NNStacking.mountChildren(r.topRoot)).map { it.owner }
        check(kids == listOf(r.strip, r.cards[1], r.cards[2], r.panel), "$style: the top layer's boxes in document order: ${kids.map { it?.id }}")
        check(r.cards[2].box!!.hostOffset.toList() == listOf(0, 600), "$style: offset by its parent's origin in the route: ${r.cards[2].box!!.hostOffset.toList()}")
        val sheet = r.d.sheets.specs().first { it.route }.root
        val specs = r.d.positioning.stickySpecs()
        check(specs.size == 2 && specs.all { it.raised && it.sheetRoot === sheet && it.top == null && it.bottom == null && it.left == null && it.right == null },
            "$style: the route's scroll offset alone moves them: ${specs.map { "${it.sheetRoot === sheet} ${it.top}" }}")
        val sent = ArrayList<List<dev.nextnative.dom.NNStickySpec>>()
        r.d.onTransaction = { sent.add(it.sticky) }
        r.d.remove(r.panel); r.flush() // the panel landed
        check(r.raised() == none && r.d.positioning.raised.isEmpty() && r.cards.all { it.box!!.paintHost === sheet && sheet.guests.count { g -> g === it.box } == 1 },
            "$style: without the panel every card is back in the route, once")
        check(sent.isNotEmpty() && sent[0].size == 2 && sent[0].all { !it.raised && it.sheetRoot == null } && r.d.positioning.stickySpecs().isEmpty(),
            "$style: main takes their shift off once: ${sent.map { it.size }}")
    }
    fun expect(want: List<Boolean>, p: Page, what: String) = p.raised().let { check(it == want, "$what: $it") }
    expect(listOf(true, true, true), Page(33, tall = 2000, stripZ = 30), "a route that scrolls a z-32 card under a fixed z-30 strip: over it too")
    expect(none, Page(37), "a panel z 37 is over every card")
    expect(listOf(false, false, true), Page(34), "an equal z-index later in the document: the panel is over it")
    expect(listOf(false, true, true), Page(34, panelFirst = true), "an equal z-index earlier in the document: the card is over it")
    expect(none, Page(33, stage = st("position" to "relative", "height" to 400, "overflowX" to "hidden", "overflowY" to "hidden")), "cards in a clip stay in it")
    expect(none, Page(33, stage = st("position" to "relative", "height" to 400, "zIndex" to 1)), "cards in a z-1 context are under the panel")
    // the fix round: content left in the route is under the top layer, so a box it paints over stays with it
    expect(none, Page(33, inCard = st("position" to "sticky", "top" to 0, "height" to 20)), "a z-36 card holding a sticky box stays in the route, so the z-34 one under it too")
    val sticky = st("position" to "sticky", "top" to 0, "height" to 60, "zIndex" to 50)
    expect(none, Page(33, tall = 2000, header = sticky), "under a sticky z-50 header")
    expect(listOf(false, true, true), Page(33, tall = 2000, header = st("position" to "sticky", "top" to 0, "height" to 60, "zIndex" to 5)), "over a sticky z-5 header")
    expect(none, Page(33, header = st("position" to "relative", "height" to 450, "marginBottom" to -450, "zIndex" to 50)), "under a relative z-50 box lying over the cards")
    expect(listOf(false, true, true), Page(33, header = st("position" to "relative", "height" to 60, "zIndex" to 50)), "a relative z-50 header scrolls with the cards and never meets them")
    val under = Page(33)
    val drawer = under.drawer(open = false)
    under.d.append(drawer, under.main); under.flush()
    expect(listOf(false, true, true), under, "a closed drawer")
    under.d.setProps(drawer, mapOf("open" to NNValue.Bool(true))); under.d.pendingDialog = null; under.flush()
    check(under.d.sheets.isSheet(drawer), "the drawer is presented as a sheet")
    expect(none, under, "under a newer sheet")

    val modal = Page(33)
    val dialog = modal.el(mapOf("popover" to NNValue.Str("manual")), modal.el(st("height" to 100)))
    modal.d.append(dialog, modal.main); modal.flush()
    modal.d.topLayer.showPopover(dialog); modal.flush()
    check(modal.d.positioning.top.any { it.owner === dialog }, "the popover is in the top layer")
    expect(none, modal, "under a popover: it has no z-index, and is over the route")

    // an ordinary page: nothing is raised over what stays in the page or over the tab bar slot
    expect(none, Page(33, tall = 2000, route = null), "a page's absolute boxes stay in it")
    for (header in listOf(sticky, st("position" to "relative", "height" to 60, "zIndex" to 50), null)) {
        val p = Page(60)
        val badge = p.el(st("position" to "absolute", "top" to 0, "left" to 0, "width" to 80, "height" to 40, "zIndex" to 20))
        val head = if (header != null) p.el(header) else // an absolute header holding a sticky box
            p.el(st("position" to "absolute", "top" to 0, "left" to 0, "width" to 402, "height" to 60, "zIndex" to 50), p.el(st("position" to "sticky", "top" to 0, "height" to 20)))
        val fab = p.el(st("position" to "fixed", "bottom" to 0, "left" to 0, "width" to 80, "height" to 56, "zIndex" to 10))
        p.d.setRoot(p.el(emptyMap(), p.el(emptyMap(), head, p.el(st("height" to 900)), p.el(st("position" to "relative", "height" to 300), badge), p.el(st("height" to 2000)), fab, tag = "body"), tag = "html"))
        p.flush()
        check(badge.box!!.paintHost !== p.d.positioning.fixedRoot && head.box!!.paintHost !== p.d.positioning.fixedRoot, "page: a z-20 badge over a fixed z-10 button stays under the z-50 header ($header)")
    }
    for (own in listOf(true, false)) { // the tab bar hook: the app's own bar, or an accessory over the markup's
        val p = Page(60)
        val badge = p.el(st("position" to "absolute", "top" to 0, "left" to 0, "width" to 80, "height" to 40, "zIndex" to 20))
        val head = p.el(st("position" to "fixed", "top" to 0, "left" to 0, "width" to 402, "height" to 56, "zIndex" to 10))
        val nav = p.el(mapOf("data-nn-primitive" to NNValue.Str("tab-bar"), "className" to NNValue.Str("native-tabbar")) + st("position" to "fixed", "bottom" to 0, "left" to 0, "width" to 402, "height" to 56, "zIndex" to 50),
            *listOf("/", "/two").map { h -> p.el(mapOf("href" to NNValue.Str(h), "data-nn-tab" to NNValue.Str(h)), tag = "a") }.toTypedArray(), tag = "nav")
        p.d.setRoot(p.el(emptyMap(), p.el(emptyMap(), head, p.el(st("height" to 900)), p.el(st("position" to "relative", "height" to 300), badge), p.el(st("height" to 2000)), nav, tag = "body"), tag = "html"))
        p.d.rail.baseWidth = 402.0; p.d.rail.customized = true; p.d.rail.ownBar = own; p.d.rail.decide()
        p.flush()
        check(badge.box!!.paintHost !== p.d.positioning.fixedRoot, "page: a z-20 badge over a fixed z-10 header stays under the tab bar slot (own bar $own)")
    }
    if (failures > 0) exitProcess(1)
    println("fixed-under-absolute: ok")
}

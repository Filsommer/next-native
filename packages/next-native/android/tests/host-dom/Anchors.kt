// css-anchor-positioning: the Android twin of the DOM suite's "CSS anchor positioning" block. The style table is the
// converter's output for (regenerate it from there).
// anchor() / anchor-size() insets and sizes, position-area, anchor-center, position-try-fallbacks (flip-block, an
// @position-try rule), @container anchored(fallback), position-visibility (no-overflow; anchor-visible with the anchor
// clipped away, shown once an inner scroll brings it in), anchor-scope, a popover's invoker as its implicit anchor, an anchored box in a grid, a var() in
// an anchor-size() width. MAIN ignores the anchor properties: the boxes sit at their static positions.
// Usage: java … AnchorsKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{"html":[[0,"",{"display":"block"}]],"body":[[1,"",{"display":"block","margin":0}]],"div":[[2,"",{"display":"block"}]]},"classes":{"cb":[[305,"",{"position":"relative","width":400,"height":300}]],"a1":[[306,"",{"anchorName":"--a1","position":"absolute","left":50,"top":40,"width":100,"height":30}]],"t1":[[307,"",{"position":"absolute","positionAnchor":"--a1","top":"anchor(bottom)","left":"anchor(left)","width":60,"height":20}]],"t2":[[308,"",{"position":"absolute","positionAnchor":"--a1","top":"anchor(top)","left":"calc(anchor(right) + 5px)","width":"anchor-size(width)","height":10}]],"t3":[[309,"",{"position":"absolute","positionAnchor":"--a1","positionArea":"bottom","width":40,"height":10}]],"t5":[[310,"",{"position":"absolute","positionAnchor":"--a1","justifySelf":"anchor-center","top":"anchor(bottom)","width":20,"height":10}]],"a4":[[311,"",{"anchorName":"--a4","position":"absolute","left":10,"top":260,"width":50,"height":30}]],"t4":[[312,"",{"position":"absolute","positionAnchor":"--a4","top":"anchor(bottom)","left":"anchor(left)","width":40,"height":50,"positionTryFallbacks":"flip-block","containerType":"anchored"}]],"c4":[[313,"",{"width":5,"height":5}],[314,"@anchored=flip-block",{"width":7}]],"t7":[[315,"",{"position":"absolute","positionAnchor":"--a4","top":"anchor(bottom)","left":"anchor(left)","width":10,"height":50,"positionVisibility":"no-overflow"}]],"t8":[[316,"",{"position":"absolute","positionAnchor":"--a4","top":"anchor(bottom)","left":"anchor(right)","width":30,"height":50,"positionTryFallbacks":"--above"}]],"sc":[[317,"",{"overflow":"hidden","width":100,"height":50}]],"a6":[[318,"",{"anchorName":"--a6","marginTop":200,"width":10,"height":10}]],"t6":[[319,"",{"position":"absolute","positionAnchor":"--a6","top":"anchor(bottom)","left":"anchor(left)","width":10,"height":10}]],"li":[[320,"",{"anchorScope":"--ia","height":40}]],"ia":[[321,"",{"anchorName":"--ia","marginLeft":20,"width":30,"height":20}]],"it":[[322,"",{"position":"absolute","positionAnchor":"--ia","top":"anchor(top)","left":"anchor(right)","width":10,"height":10}]],"pop":[[323,"",{"position":"fixed","positionArea":"bottom span-right","width":50,"height":20,"margin":0}]],"scy":[[324,"",{"overflow":"auto","width":100,"height":50}]],"a9":[[325,"",{"anchorName":"--a9","marginTop":200,"width":10,"height":10}]],"fill":[[326,"",{"height":300}]],"t9":[[327,"",{"position":"absolute","positionAnchor":"--a9","top":"anchor(bottom)","left":"anchor(left)","width":10,"height":10}]],"gr":[[328,"",{"position":"relative","display":"grid","justifyItems":"center","width":200,"height":50}]],"ga":[[329,"",{"anchorName":"--ga","width":20,"height":20}]],"gt":[[330,"",{"position":"absolute","positionAnchor":"--ga","left":"anchor(right)","top":"anchor(bottom)","width":10,"height":10}]],"tv":[[333,"",{"position":"absolute","positionAnchor":"--ga","top":0,"left":0,"width":{"${'$'}css":"calc(anchor-size(width) * var(--m,1))"},"height":10,"--m":"2"}]],"tv-other":[[331,"",{"--m":"3"}]],"fh":[[334,"",{"height":60}]],"fa":[[335,"",{"anchorName":"--fa","marginLeft":100,"width":80,"height":30}]],"fb":[[336,"",{"position":"absolute","positionAnchor":"--fa","positionArea":"bottom","width":40,"height":20}]],"ft":[[337,"",{"position":"absolute","positionAnchor":"--fa","positionArea":"top","width":40,"height":20}]],"fn":[[338,"",{"position":"absolute","top":"anchor(--nowhere bottom)","left":0,"width":10,"height":10}]],"ma":[[339,"",{"anchorName":"--ma","position":"absolute","left":40,"top":220,"width":60,"height":30}]],"mt":[[340,"",{"position":"absolute","positionAnchor":"--ma","positionArea":"bottom span-right","positionTryFallbacks":"flip-block"}]],"mu":[[341,"",{"position":"absolute","positionAnchor":"--ma","positionArea":"bottom span-right"}]],"mc":[[342,"",{"width":90,"height":120}]],"ka":[[343,"",{"anchorName":"--ka","position":"absolute","left":340,"top":255,"width":60,"height":30}]],"ks":[[344,"",{"position":"absolute","positionAnchor":"--ka","positionArea":"bottom right","width":120,"height":70}]]},"positionTry":{"--above":{"top":"auto","bottom":"anchor(top)","left":"anchor(left)"}}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var k = 0; while (pending.isNotEmpty() && k++ < 100) pending.removeFirst().run() }
    fun el(cls: String, vararg kids: NNElement, extra: Map<String, NNValue> = emptyMap()): NNElement {
        val e = d.createElement("div", mapOf("className" to NNValue.Str(cls)) + extra); for (k in kids) d.append(k, e); return e
    }
    val a1 = el("a1"); val t1 = el("t1"); val t2 = el("t2"); val t3 = el("t3"); val t5 = el("t5")
    val pop = el("pop", extra = mapOf("popover" to NNValue.Str("manual")))
    val c4 = el("c4"); val t4 = el("t4", c4); val t7 = el("t7"); val t8 = el("t8")
    val t6 = el("t6")
    val ia1 = el("ia"); val it1 = el("it"); val ia2 = el("ia"); val it2 = el("it")
    val scy = el("scy", el("a9"), el("fill")); val t9 = el("t9")
    val gt = el("gt"); val tv = el("tv")
    val fb = el("fb"); val ft = el("ft"); val fn = el("fn")
    val mt = el("mt", el("mc")); val mu = el("mu", el("mc")); val ks = el("ks")
    val body = d.createElement("body", emptyMap())
    for (cb in listOf(el("cb", a1, t1, t2, t3, t5, pop), el("cb", el("a4"), t4, t7, t8), el("cb", el("sc", el("a6")), t6),
        el("cb", el("li", ia1, it1), el("li", ia2, it2)), el("cb", scy, t9), el("gr", el("ga"), gt, tv),
        el("cb", el("fh"), el("fa"), fb, ft, fn), el("cb", el("ma"), mt, mu), el("cb", el("ka"), ks))) d.append(cb, body)
    val html = d.createElement("html", emptyMap()); d.append(body, html)
    d.setRoot(html)
    flush()
    d.topLayer.showPopover(pop, a1)
    flush()
    var failed = 0
    fun frame(e: NNElement) = e.box!!.layoutFrame.let { "${it[0]},${it[1]} ${it[2]}x${it[3]}" }
    fun at(name: String, e: NNElement, x: Float, y: Float, w: Float? = null, h: Float? = null) {
        val f = e.box!!.layoutFrame
        if (abs(f[0] - x) > 0.5f || abs(f[1] - y) > 0.5f || (w != null && abs(f[2] - w) > 0.5f) || (h != null && abs(f[3] - h) > 0.5f)) { println("FAIL anchors $name: ${frame(e)} (want $x,$y${w?.let { " width $it" } ?: ""}${h?.let { " height $it" } ?: ""})"); failed++ }
    }
    fun hidden(name: String, e: NNElement, want: Boolean) {
        if (e.box!!.anchorHidden != want) { println("FAIL anchors $name: hidden ${e.box!!.anchorHidden} (want $want)"); failed++ }
    }
    at("top: anchor(bottom); left: anchor(left)", t1, 50f, 70f)
    at("left: calc(anchor(right) + 5px); width: anchor-size(width)", t2, 155f, 40f, 100f)
    at("position-area: bottom (anchor-centred below)", t3, 80f, 70f)
    at("justify-self: anchor-center", t5, 90f, 70f)
    at("position-try-fallbacks: flip-block (no room below: above)", t4, 10f, 210f)
    at("@container anchored(fallback: flip-block)", c4, 0f, 0f, 7f)
    at("an @position-try rule (--above)", t8, 10f, 210f)
    hidden("position-visibility: no-overflow, no option fits", t7, true)
    hidden("anchor-visible: the anchor clipped away by overflow: hidden", t6, true)
    at("anchor-scope: the first item's own anchor (unscoped: the last one's, 40 lower)", it1, 50f, 0f)
    at("anchor-scope: the second item's own anchor (in its item)", it2, 50f, 0f)
    at("in a grid (justify-items: center): placed, not at the centred static position", gt, 110f, 20f)
    at("a var() in an anchor-size() width (a runtime template)", tv, 0f, 0f, 40f)
    at("a popover's invoker as its implicit anchor (position-area: bottom span-right)", pop, 50f, 70f)
    // css-anchor-positioning-fix (Chrome 158's boxes; MAIN in brackets): an in-flow anchor under a heading
    at("an in-flow anchor: position-area: bottom (MAIN 120,180: lower by its static position)", fb, 120f, 90f)
    at("an in-flow anchor: position-area: top (MAIN 120,130)", ft, 120f, 40f)
    at("anchor() finds no anchor: the static position (MAIN 0,0)", fn, 0f, 90f)
    at("a content-sized menu too tall below: flip-block (MAIN 40,250 90x50, squashed)", mt, 40f, 100f, 90f, 120f)
    at("a content-sized menu too tall below, no fallback: shifted up into its containing block (MAIN 40,250 90x50)", mu, 40f, 180f, 90f, 120f)
    at("a box past a corner anchor shifted back into its containing block (MAIN 400,285)", ks, 280f, 230f)
    // a page scroll places only the boxes it can move: the fixed popover and the boxes anchored inside .sc and .scy (the
    // popover closed first: open, its move lays the page out again, a full pass; closed it has no invoker to follow)
    d.topLayer.hidePopover(pop)
    flush()
    d.setVisibleRect(10.0, 810.0)
    if (d.anchors.lastPlaced != 3) { println("FAIL anchors: a page scroll placed ${d.anchors.lastPlaced} boxes (want 3; MAIN all 20)"); failed++ }
    d.setVisibleRect(0.0, 800.0)
    hidden("anchor-visible: the anchor scrolled out of its scroller", t9, true)
    d.setScrollOffset(scy.box!!, null, 180f)
    flush()
    hidden("anchor-visible: scrolled into view", t9, false)
    at("scroll compensation: below the scrolled anchor", t9, 0f, 30f)
    if (failed > 0) exitProcess(1)
    println("Anchors: ok")
}

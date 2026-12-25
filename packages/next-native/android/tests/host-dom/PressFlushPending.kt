// contrarian-review-merge-2 (dom) through the Kotlin runtime's
// NNDocument on the host JVM: the twin of ios/Tests/DOM's block "press-flush-pending". An outside commit (track 8) skips
// setPressed's / setHovered's flush when the press restyles nothing and no flush is pending. Each case here must come
// out as a flush on every press gave it: a layout change waiting for its flush, a press that restyles only an
// ancestor's descendant (`.wrap:active .lbl`), a hover that restyles a later sibling (`.peer:hover ~ .sib`), a press
// starting a transition (`.btn:active`), a touch outside a focused button (blur: `:focus` goes), an ancestor's
// `:has(:active)` (group-has-[:active]), and a press inside a subtree not styled yet. Usage: java … PressFlushPendingKt (yoga-fixtures/run.sh)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "local": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
       "span": [[1, "", {"display": "block", "height": 10}]], "button": [[1, "", {"display": "block", "height": 20}]]},
     "classes": {"h10": [[2, "", {"height": 10}]], "h30": [[3, "", {"height": 30}]], "wrap": [], "peer": [], "card2": [],
       "lbl": [[4, "", {"opacity": 1}], [5, "", {"opacity": 0.5}, {"r": [" ", {"c": ["wrap"], "s": ["active"]}]}]],
       "sib": [[6, "", {"opacity": 1}], [7, "", {"opacity": 0.5}, {"r": ["~", {"c": ["peer"], "s": ["hover"], "q": ".peer:hover"}]}]],
       "btn": [[8, "", {"opacity": 1, "transitionProperty": ["opacity"], "transitionDuration": [0.2]}], [9, "active", {"opacity": 0.5}]],
       "fb": [[10, "", {"opacity": 1}], [11, "focus", {"opacity": 0.5}]],
       "hasg": [], "hasx": [[12, "", {"opacity": 1}], [13, "", {"opacity": 0.5}, {"r": [" ", {"c": ["hasg"], "h": [" ", {"s": ["active"]}]}]}]]}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // setPressed flushes itself; a scheduled flush stays pending (flushScheduled) until one runs
    fun e(tag: String, cls: String = "", kids: List<NNElement> = emptyList()): NNElement {
        val el = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, el); return el
    }
    fun op(el: NNElement) = el.style?.get(NNProp.opacity)?.number
    val plain = e("span"); val grows = e("span", "h10")
    val lbl = e("span", "lbl"); val inWrap = e("span"); val wrap = e("div", "wrap", listOf(e("div", "", listOf(inWrap)), e("div", "", listOf(lbl))))
    val peer = e("span", "peer"); val sib = e("span", "sib"); val between = e("span")
    val btn = e("button", "btn")
    val fb = e("button", "fb")
    val inHas = e("span"); val hasx = e("span", "hasx"); val hasa = e("div", "hasg", listOf(e("div", "", listOf(inHas)), hasx))
    val body = e("body", "", listOf(plain, grows, wrap, peer, between, sib, btn, fb, hasa))
    d.setRoot(e("html", "", listOf(body)))
    d.flush()
    // (0) a press that restyles nothing with nothing pending: the flushes it runs (the outside change: none; MAIN: one)
    val f0 = d.flushes; d.setPressed(plain, true); d.setPressed(plain, false)
    println("press-flush-pending: a plain press + release ran ${d.flushes - f0} flushes")
    // (1) a layout change waiting for its flush, then a press restyling nothing: laid out by the press
    d.setProps(grows, mapOf("className" to NNValue.Str("h30")))
    d.setPressed(plain, true)
    check(grows.box?.layoutFrame?.get(3) == 30f) { "(1) a pending height change after a plain press: ${grows.box?.layoutFrame?.get(3)} (want 30)" }
    d.setPressed(plain, false)
    // (2) `.wrap:active .lbl`: pressing inside the wrap restyles its label
    d.setPressed(inWrap, true); val l1 = op(lbl); d.setPressed(inWrap, false); val l2 = op(lbl)
    check(l1 == 0.5 && l2 == 1.0) { "(2) `.wrap:active .lbl` pressed $l1, released $l2 (want 0.5, 1.0)" }
    // (3) `.peer:hover ~ .sib`: a mouse over the peer restyles the later sibling
    d.setHovered(peer); val s1 = op(sib); d.setHovered(null); val s2 = op(sib)
    check(s1 == 0.5 && s2 == 1.0) { "(3) `.peer:hover ~ .sib` hovered $s1, left $s2 (want 0.5, 1.0)" }
    // (4) a press starting a transition (`.btn:active` opacity, 0.2 s): the pressed style is applied
    d.setPressed(btn, true); val b1 = op(btn); d.setPressed(btn, false); val b2 = op(btn)
    check(b1 == 0.5 && b2 == 1.0) { "(4) `.btn:active` with a transition pressed $b1, released $b2 (want 0.5, 1.0)" }
    // (5) a touch outside a focused button blurs it: its :focus style goes
    // (NNFocus.focus warms the web islands: android.os.Looper, a stub on the JVM; its states as NNFocus.set gives them)
    d.focusedElement = fb; d.setState(NNElementState.focus, true, fb); d.flush(); val fc1 = op(fb)
    d.setPressed(plain, true); val fc2 = op(fb); d.setPressed(plain, false)
    check(fc1 == 0.5 && fc2 == 1.0 && d.focusedElement == null) { "(5) focused $fc1, after a touch outside $fc2, focused ${d.focusedElement?.tag} (want 0.5, 1.0, none)" }
    // (6) an ancestor's `:has(:active)`
    d.setPressed(inHas, true); val h1 = op(hasx); d.setPressed(inHas, false); val h2 = op(hasx)
    check(h1 == 0.5 && h2 == 1.0) { "(6) `.hasg:has(:active) .hasx` (group-has-[:active]) pressed $h1, released $h2 (want 0.5, 1.0)" }
    // (7) a press inside a subtree inserted since the last flush (not styled yet): styled and laid out by the press
    val fresh = e("span", "h30"); val holder = e("div", "", listOf(fresh)); d.append(holder, body)
    d.setPressed(fresh, true)
    check(fresh.style != null && fresh.box?.layoutFrame?.get(3) == 30f) { "(7) a fresh subtree pressed before its flush: styled ${fresh.style != null}, height ${fresh.box?.layoutFrame?.get(3)} (want 30)" }
    d.setPressed(fresh, false)
    // A local :active color or opacity uses the paint pass. A size change or a pending
    // attribute batch must still resolve both the earlier change and the press.
    val local = NNDocument(NNStyleTable("""
      {"v":1,"rem":16,"inherited":[],"local":[],
       "tags":{"*":[[1,"focus-visible",{"opacity":0.75}]],
               "html":[[1,"",{"display":"block"}]],"body":[[1,"",{"display":"block"}]],
               "button":[[1,"",{"display":"block","opacity":1,"height":20}],[2,"active",{"opacity":0.5}]],
               "div":[[1,"",{"display":"block","opacity":1,"height":10}],[2,"active",{"height":30}]]},
       "classes":{"dim":[[3,"",{"opacity":0.25}]]}}
    """.toByteArray()), NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    local.schedule = { }
    val root = local.createElement("html"); val page = local.createElement("body")
    val paint = local.createElement("button"); val resize = local.createElement("div")
    local.append(paint, page); local.append(resize, page); local.append(page, root)
    local.setRoot(root); local.flush()
    val visits = local.styleVisits
    local.setPressed(paint, true)
    check(op(paint) == 0.5 && local.styleVisits == visits) { "a local press walked the document or missed opacity" }
    local.setPressed(paint, false)
    check(op(paint) == 1.0 && local.styleVisits == visits) { "a local release walked the document or missed opacity" }
    local.setPressed(resize, true)
    check(resize.box?.layoutFrame?.get(3) == 30f) { "a press changing height skipped layout" }
    local.setPressed(resize, false)
    local.setProps(resize, mapOf("className" to NNValue.Str("dim")))
    local.setPressed(paint, true)
    check(op(resize) == 0.25 && op(paint) == 0.5 && resize.box?.layoutFrame?.get(3) == 10f) { "pending paint and press" }
    if (failures.isEmpty()) println("press-flush-pending: $checked checks passed")
    else { println("press-flush-pending: ${failures.size} of $checked checks failed"); failures.forEach { println("  FAIL $it") }; exitProcess(1) }
}

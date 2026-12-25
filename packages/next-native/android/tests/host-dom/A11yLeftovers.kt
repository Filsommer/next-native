// a11y-leftovers-android: (2) the navigation rail's items are Tab stops at the
// tab bar markup's place (it is hidden while the rail shows it) and the rail's spec marks the focused one; (4) a live
// region's changes wait while aria-busy is true on it or around it, then what changed is said at once (Chrome). MAIN:
// no rail stop, the region speaks while busy. Usage: java … A11yLeftoversKt (libnn on java.library.path;
// yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump)

import dev.nextnative.app.NNAccessibilityProvider
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.dom.NNLiveRegions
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
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    fun doc() = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 840.0, height = 1200.0)).also { it.schedule = { } } // never flushed
    fun s(v: String) = NNValue.Str(v)

    // (2) the rail
    val d = doc()
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    val tabs = listOf("/", "/busy", "/third").map { href -> el("a", mapOf("href" to s(href), "data-nn-tab" to s(href)), listOf(d.createText(href))) }
    val action = el("button", mapOf("data-nn-tab-action" to s("")), listOf(d.createText("New")))
    val bar = el("nav", mapOf("data-nn-primitive" to s("tab-bar"), "className" to s("native-tabbar")), tabs + action)
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(el("main"), bar)))))
    d.rail.allowed = true
    d.rail.baseWidth = 840.0
    d.rail.decide()
    check(bar.isHidden && d.rail.shown) { "the rail shows (bar hidden ${bar.isHidden}, shown ${d.rail.shown})" }
    val order = NNFocus.order(d)
    check(order == tabs + action) { "the rail's items are Tab stops at the bar's place: ${order.map { it.props["data-nn-tab"]?.string ?: it.tag }} (want / /busy /third button; MAIN: none)" }
    d.focusedElement = tabs[1] // (NNFocus.focus itself reaches android.os: the emulator's Tab walk takes that path)
    val spec = d.rail.spec()
    check(spec?.items?.map { it.focused } == listOf(false, true, false, false)) { "the rail's spec marks the focused item: ${spec?.items?.map { it.focused }}" }
    d.rail.allowed = false; d.rail.decide()
    check(NNFocus.order(d).none { it in tabs }) { "no rail: the hidden-bar stops go (the markup bar is the bar again)" }

    // (4) aria-busy
    val l = doc()
    fun le(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = l.createElement(tag, props); for (k in kids) l.append(k, e); return e
    }
    val a = le("div", mapOf("role" to s("status")))
    val bRegion = le("div", mapOf("aria-live" to s("polite")))
    val section = le("section", kids = listOf(bRegion))
    val c = le("div", mapOf("aria-live" to s("polite")))
    l.setRoot(le("html", kids = listOf(le("body", kids = listOf(a, section, c)))))
    fun said(): List<String> { val out = NNLiveRegions.log.toList(); NNLiveRegions.log.clear(); return out }
    NNLiveRegions.update(l, true); said()
    fun add(region: NNElement, t: String) { l.append(le("p", kids = listOf(l.createText(t))), region); NNLiveRegions.update(l, true) }
    l.setProps(a, mapOf("aria-busy" to s("true"))); NNLiveRegions.update(l, true)
    add(a, "Alpha one"); add(a, "Alpha two")
    val whileBusy = said()
    l.setProps(a, mapOf("aria-busy" to s("false"))); NNLiveRegions.update(l, true)
    val cleared = said()
    check(whileBusy.isEmpty() && cleared == listOf("polite: Alpha one Alpha two")) { "busy region: while busy $whileBusy, cleared $cleared (want [], [polite: Alpha one Alpha two]; MAIN: each line while busy)" }
    l.setProps(section, mapOf("aria-busy" to s("true"))); NNLiveRegions.update(l, true)
    add(bRegion, "Bravo one")
    val aroundBusy = said()
    l.setProps(section, mapOf("aria-busy" to null)); NNLiveRegions.update(l, true)
    check(aroundBusy.isEmpty() && said() == listOf("polite: Bravo one")) { "busy around the region: while busy $aroundBusy (want [])" }
    add(c, "Delta one")
    check(said() == listOf("polite: Delta one")) { "a region without aria-busy speaks at once" }

    // the host's children (a11y-leftovers-android-fix; skeptic §1): the page node holds the page roots, fixed / top-layer
    // roots sit before or after it; with no page root (only an open modal <dialog>, focus in an aria-modal, a page in one
    // position: fixed shell) every root is a child. MAIN (aafdc225): no children at all, TalkBack read an empty screen.
    val page = NNAccessibilityProvider.PAGE_ID
    fun host(roots: IntArray, fixed: Set<Int>) = NNAccessibilityProvider.hostChildren(roots, fixed).toList()
    check(host(intArrayOf(9), setOf(9)) == listOf(9)) { "only a top-layer dialog: ${host(intArrayOf(9), setOf(9))} (want [9]; MAIN: [])" }
    check(host(intArrayOf(4, 8), setOf(4, 8)) == listOf(4, 8)) { "a fixed shell + the fixed bar: ${host(intArrayOf(4, 8), setOf(4, 8))} (want [4, 8]; MAIN: [])" }
    check(host(intArrayOf(1, 2, 3, 4), setOf(1, 4)) == listOf(1, page, 4)) { "header, page, bar: ${host(intArrayOf(1, 2, 3, 4), setOf(1, 4))}" }
    check(host(intArrayOf(2, 3), emptySet()) == listOf(page)) { "page only: ${host(intArrayOf(2, 3), emptySet())}" }

    for (f in failures) println("FAIL a11y-leftovers: $f")
    println("a11y-leftovers: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

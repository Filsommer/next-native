// A host element a Server Component passes to a client component in a prop other than `children` (shadcn's
// `<Button render={<a href="/" />}>`, Base UI's render prop) crosses as the element itself, `{"$nnEl": {tag, props}}`,
// so the island can clone it with its className and children as on the web; a slot drew an empty `<a>` beside the
// part's children. Text children cross as strings, nested host elements as
// elements; a tree with a client component or inner HTML in it stays a native slot. The table's
// unknown classes leave out markers that are no typos (Tailwind's `group/button`, next-themes' `light`). The twin of the
// DOM suite's chatbot-template-compat block.
// Page fields and the keyboard: centeredScroll, Chrome's center-if-needed for the page's scroll (the template's composer
// in an h-svh page shows whole above the keyboard).
// Usage: java … ChatbotTemplateCompatKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.app.NNScreen
import dev.nextnative.app.centeredScroll
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

/** A screen that is only its document: NNScreen's own constructor needs a Context's main looper, the host JVM has none. */
private fun screenOnly(d: NNDocument): NNScreen {
    val unsafe = Class.forName("sun.misc.Unsafe")
    val instance = unsafe.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null)
    val screen = unsafe.getMethod("allocateInstance", Class::class.java).invoke(instance, NNScreen::class.java) as NNScreen
    NNScreen::class.java.getDeclaredField("document").also { it.isAccessible = true }.set(screen, d)
    return screen
}

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "main": [[3, "", {"display": "block"}]]},
        "classes": {"px-3": [[4, "", {"padding-left": "12px"}]]},
        "descendants": {"card": [[5, "", {"color": "#f00"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    val rsc = """1:I["[project]/app/part.tsx [app-client] (ecmascript)",["/c.js"],"Part"]""" + "\n" +
        """2:I["[project]/app/inner.tsx [app-client] (ecmascript)",["/c.js"],"Inner"]""" + "\n" +
        """0:{"f":[[["",{}],[["$","main",null,{"children":["$","${'$'}L1",null,{""" +
        """"render":["$","a",null,{"href":"/"}],""" +
        """"label":["$","a","k",{"href":"/x","className":"px-3","children":["Go ",["$","b",null,{"children":"home"}]]}],""" +
        """"withClient":["$","div",null,{"children":["$","${'$'}L2",null,{}]}],""" +
        """"withHtml":["$","span",null,{"dangerouslySetInnerHTML":{"__html":"<em>i</em>"}}],""" +
        """"two":[["$","i",null,{}],["$","i",null,{}]],""" +
        """"children":"New Chat"}]}],{},null,false,null],null,false]],"q":"","i":true,"S":false,"h":null,"b":"x"}""" + "\n"
    val parser = FlightStreamParser(null)
    parser.feed(rsc.toByteArray())
    parser.finish()
    val rendered = NNTreeRenderer(d).render(parser.snapshot().tree)
    d.setRoot(rendered.root)
    val islands = NNIslandScreen(2, screenOnly(d), true)
    val button = rendered.islands.firstOrNull { it.island?.client?.exportName == "Part" }
    if (button == null) check(false) { "the fixture renders the Part island" }
    else {
        val props = islands.islandProps(button)
        fun el(k: String) = (props[k] as? Map<*, *>)?.get("\$nnEl") as? Map<*, *>
        fun slot(k: String) = (props[k] as? Map<*, *>)?.get("\$nnSlot") != null
        val render = el("render")
        check(render?.get("tag") == "a" && (render["props"] as? Map<*, *>)?.get("href") == "/" &&
            (render["props"] as? Map<*, *>)?.containsKey("children") == false) { "render={<a href=\"/\" />} crosses as the element (MAIN: a slot): ${props["render"]}" }
        val label = el("label")
        val kids = (label?.get("props") as? Map<*, *>)?.get("children") as? List<*>
        val b = (kids?.getOrNull(1) as? Map<*, *>)?.get("\$nnEl") as? Map<*, *>
        check(label?.get("tag") == "a" && label["key"] == "k" && (label["props"] as? Map<*, *>)?.get("className") == "px-3" &&
            kids?.getOrNull(0) == "Go " && b?.get("tag") == "b" && (b["props"] as? Map<*, *>)?.get("children") == "home") {
            "a host element with text and a nested element crosses whole, key kept: ${props["label"]}" }
        val two = (props["two"] as? List<*>)?.map { ((it as? Map<*, *>)?.get("\$nnEl") as? Map<*, *>)?.get("tag") }
        check(slot("withClient") && slot("withHtml") && two == listOf("i", "i")) {
            "a client component or inner HTML inside stay native slots, an array of elements is elements: ${props["withClient"]} ${props["withHtml"]} ${props["two"]}" }
    }
    val unknown = table.rules("div", "px-3 group group/button peer/x light dark card typo-x").unknownClasses
    check(unknown == listOf("typo-x")) { "only the typo is unknown, not markers nor an ancestor class (MAIN: group group/button peer/x light dark): $unknown" }
    // the template on a Pixel 9 Pro (px): the textarea at 2378…2546 of a 2856 screen, the status bar 0…145, the keyboard
    // from 1838 up, the page's range what the keyboard covers (an h-svh page fits): Chrome scrolls all of it (the
    // composer's model picker row above the keyboard; the smallest scroll, 708, left it under the keyboard)
    check(centeredScroll(2378, 2546, 145, 1838, 0, 870) == 870) { "a composer low in a page that fits scrolls the whole range: ${centeredScroll(2378, 2546, 145, 1838, 0, 870)}" }
    // a field far down a long page: centered between the status bar and the keyboard
    check(centeredScroll(3000, 3100, 145, 1838, 0, 5000) == 3050 - (145 + 1838) / 2) { "a field in a long page is centered: ${centeredScroll(3000, 3100, 145, 1838, 0, 5000)}" }
    // a field above the top: back down, not below 0
    check(centeredScroll(-300, -200, 145, 1838, 100, 5000) == 0) { "a field above the top scrolls back, clamped at 0: ${centeredScroll(-300, -200, 145, 1838, 100, 5000)}" }
    // keyboard-gap-regression: a composer padded by env(safe-area-inset-bottom) (126 px of three-button bar, 36 px of its
    // own padding left with the keyboard up) over an 870 px keyboard move: its pill (780 px of travel, 90 less) waits and
    // then keeps its 36 px to the keyboard on every frame, opening and closing; an edge that moves with the viewport, and
    // a small one of its own, keep the keyboard's fraction
    val m = dev.nextnative.render.NNKeyboardMotion()
    m.total = 870; m.slack = 126
    val opening = (0..10).map { i -> val f = i / 10f; val pill = 780 * m.own(f, -780); val want = maxOf(0f, 870 * f - 90); Math.abs(pill - want) }
    check(opening.max() < 0.5f && m.own(0.4f, -870) == 0.4f && m.own(0.4f, 100) == 0.4f && m.own(1f, -780) == 1f) { "the glued composer, opening: off by $opening px" }
    m.total = -870
    val closing = (0..10).map { i -> val f = i / 10f; val pill = 780 * (1 - m.own(f, 780)); val want = maxOf(0f, 870 * (1 - f) - 90); Math.abs(pill - want) }
    check(closing.max() < 0.5f && m.own(1f, 780) == 1f) { "the glued composer, closing: off by $closing px" }
    // pan mode: the page pans with the keyboard, the composer's 90 px of the strip go first: it stays still until then
    m.panned = true; m.total = 870
    val panned = listOf(m.own(0f, 90), m.own(0.1f, 90), m.own(0.5f, 90))
    m.total = -870
    check(Math.abs(panned[1] - 87f / 90) < 0.01f && panned[0] == 0f && panned[2] == 1f && m.own(0.5f, -90) == 0f && m.own(1f, -90) == 1f) { "pan mode's strip: $panned" }
    // (a bar at `bottom: env(keyboard-inset-height)` rides the keyboard itself: its gap kept as with resizes-content)
    check(m.own(0.5f, 780) == 435f / 780) { "pan mode's own bar: ${m.own(0.5f, 780)}" }
    println("ChatbotTemplateCompat: ${checked - failures.size}/$checked passed")
    failures.forEach { println("  FAIL $it") }
    if (failures.isNotEmpty()) exitProcess(1)
}

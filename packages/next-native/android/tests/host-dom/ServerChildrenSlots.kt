// A client component's server children reach JS one slot per React child (`{"$nnSlot", key}` in an array) when two or
// more render something, so `Children.toArray` / `map` / `count` see each child as on the web: the big-lists lab's
// `/ll/dnd/server` (100 server rows, each a fragment, in a client Reorder wrapper) drew every row's pieces in one row
// natively on MAIN, where all of them were one slot. A keyed fragment is one child;
// unkeyed children are keyed by their place; a child that renders nothing gets no slot; one child stays one slot; a
// JS reload puts the children back in order; the lone rendering child of an array is one slot keyed by its place, so
// React keeps it when another child renders (reorder-followups-skeptic). The twin of the DOM suite's server-children-slots block.
// Usage: java … ServerChildrenSlotsKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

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
        "body": [[1, "", {"display": "block"}]], "main": [[3, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    fun row(k: String) = """["$","${'$'}Sreact.fragment","$k",{"children":[["$","i",null,{}],["$","b",null,{"children":"$k"}]]}]"""
    val rsc = """1:I["[project]/app/part.tsx [app-client] (ecmascript)",["/c.js"],"Part"]""" + "\n" +
        """0:{"f":[[["",{}],[["$","main",null,{"children":[""" +
        """["$","${'$'}L1","list",{"children":[${row("a")},${row("b")},null,${row("c")}]}],""" +
        """["$","${'$'}L1","plain",{"children":[["$","p",null,{"children":"x"}],["$","p",null,{"children":"y"}]]}],""" +
        """["$","${'$'}L1","one",{"children":["$","p",null,{"children":"z"}]}],""" +
        """["$","${'$'}L1","late",{"children":[["$","p",null,{"children":"w"}],["$","${'$'}Sreact.suspense",null,{"children":"${'$'}L9"}]]}],""" +
        """["$","${'$'}L1","cond",{"children":[false,["$","p",null,{"children":"v"}]]}],""" +
        """["$","${'$'}L1","text",{"children":"Apple"}]""" +
        """]}],{},null,false,null],null,false]],"q":"","i":true,"S":false,"h":null,"b":"x"}""" + "\n"
    val parser = FlightStreamParser(null)
    parser.feed(rsc.toByteArray())
    parser.finish()
    val rendered = NNTreeRenderer(d).render(parser.snapshot().tree)
    d.setRoot(rendered.root)
    val islands = NNIslandScreen(2, screenOnly(d), true)
    fun tags(el: NNElement?) = el?.children?.map { if (it.isText) "#" else it.tag } ?: emptyList()
    val list = rendered.islands.getOrNull(0); val plain = rendered.islands.getOrNull(1); val one = rendered.islands.getOrNull(2)
    if (list == null || plain == null || one == null) return run { println("ServerChildrenSlots: FAIL the fixture renders three Part islands"); exitProcess(1) }
    check(list.island?.props?.containsKey("\$nnKids") == false) { "the groups stay native: ${list.island?.props?.keys}" }
    val slots = islands.islandProps(list)["children"] as? List<*>
    val keys = slots?.map { (it as? Map<*, *>)?.get("key") }
    val holders = slots?.map { s -> ((s as? Map<*, *>)?.get("\$nnSlot") as? Double)?.let { d.element(it.toInt()) } }
    check(keys == listOf("a", "b", "c") && holders?.all { tags(it) == listOf("i", "b") } == true) {
        "three keyed fragments are three slots of 2 elements each, the null none (MAIN: one slot of 6): $slots ${holders?.map { tags(it) }}" }
    val plainSlots = islands.islandProps(plain)["children"] as? List<*>
    check(plainSlots?.map { (it as? Map<*, *>)?.get("key") } == listOf("0", "1")) { "unkeyed children are keyed by their place: $plainSlots" }
    val oneSlot = islands.islandProps(one)["children"] as? Map<*, *>
    check(oneSlot?.get("\$nnSlot") != null && oneSlot["key"] == null) { "one child stays one slot, unkeyed: $oneSlot" }
    for ((i, key) in listOf(3 to "0", 4 to "1")) {
        val lone = rendered.islands.getOrNull(i)?.let { islands.islandProps(it)["children"] as? Map<*, *> }
        check(lone?.get("\$nnSlot") != null && lone["key"] == key) {
            "the lone rendering child of an array is one slot keyed $key, its place (MAIN: unkeyed, remounted when a second renders): $lone" }
    }
    // ui-sdk-real-core: one text alone is the string, as on the web (UI SDK's SelectItemText labels its item with it,
    // else the value: "apple"); MAIN: a slot
    val text = rendered.islands.getOrNull(5)
    val apple = text?.let { islands.islandProps(it)["children"] }
    check(apple == "Apple") { "one text alone is the string (MAIN: a slot): $apple" }
    islands.reset() // a JS reload: the server children back in their placeholders, in order
    check(tags(list) == listOf("i", "b", "i", "b", "i", "b") && list.children.filter { it.tag == "b" }.map { it.children.firstOrNull()?.text } == listOf("a", "b", "c")) {
        "a reload puts the children back in order: ${tags(list)} ${list.children.filter { it.tag == "b" }.map { it.children.firstOrNull()?.text }}" }
    check(text?.children?.firstOrNull()?.text == "Apple") { "a reload puts the lone text back: ${tags(text)}" }
    println("ServerChildrenSlots: ${checked - failures.size}/$checked passed")
    failures.forEach { println("  FAIL $it") }
    if (failures.isNotEmpty()) exitProcess(1)
}

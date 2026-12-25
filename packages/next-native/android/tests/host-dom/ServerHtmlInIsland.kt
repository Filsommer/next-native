// A server element with dangerouslySetInnerHTML among a web island's server children crosses with the prop alone
// (NNIslandScreen.serverTree / webNodes): with the nodes native parsed from the string as `children` too, React DOM on the
// island's page throws #60 and the whole island is blank. The twin of the DOM
// suite's island-server-html block, its payload: a plain element, one in a nested island's children, one in a nested
// island's prop, a virtual list's rows; `{ __html: null }` with children keeps the children, as React DOM's client does.
// Usage: java … ServerHtmlInIslandKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNImageConfig
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

/** A screen that is only its document: NNScreen's own constructor needs a Context's main looper, the host JVM has none. */
private fun screenOf(d: NNDocument): NNScreen {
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
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "section": [[3, "", {"display": "block"}]],
        "main": [[4, "", {"display": "block"}]], "pre": [[5, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    val rows = (1..150).joinToString(",") { """["$","div","r$it",{"className":"row","dangerouslySetInnerHTML":{"__html":"<b>Row</b> $it"}}]""" }
    val rsc = """1:I["[project]/app/shell.tsx [app-client] (ecmascript)",["/c.js"],"Shell"]""" + "\n" +
        """2:I["[project]/app/inner.tsx [app-client] (ecmascript)",["/c.js"],"Inner"]""" + "\n" +
        """3:I["[project]/node_modules/next/dist/client/image-component.js [app-client] (ecmascript)",["/c.js"],"default"]""" + "\n" +
        """0:{"f":[[["",{}],[["$","main",null,{"children":["$","${'$'}L1",null,{"children":["$","section",null,{"children":[""" +
        """["$","${'$'}L3",null,{"id":"logo","src":"/logo.png","priority":true,"fill":true,"unoptimized":true,"alt":"Logo","loading":"eager","fetchPriority":"high"}],""" +
        """["$","${'$'}L3",null,{"id":"hero","src":"/hero.png","preload":true,"fill":false,"unoptimized":false,"alt":"Hero","width":32,"height":16}],""" +
        """["$","img",null,{"id":"raw","src":"/raw.png","fill":"blue","loading":"lazy"}],""" +
        """["$","pre",null,{"id":"plain","dangerouslySetInnerHTML":{"__html":"  <b>shiki</b> &amp; code\n  <i>x</i> "}}],""" +
        """["$","${'$'}L2",null,{"icon":["$","span",null,{"id":"in-prop","dangerouslySetInnerHTML":{"__html":"<em>i</em>"}}],""" +
        """"children":["$","div",null,{"id":"nested","dangerouslySetInnerHTML":{"__html":"<p>n</p>"}}]}],""" +
        """["$","div",null,{"id":"null-html","dangerouslySetInnerHTML":{"__html":null},"children":["$","p",null,{"children":"kept"}]}],""" +
        """["$","section",null,{"id":"long-list","children":[$rows]}]""" +
        """]}]}]}],{},null,false,null],null,false]],"q":"","i":true,"S":false,"h":null,"b":"x"}""" + "\n"
    val parser = FlightStreamParser(null)
    parser.feed(rsc.toByteArray())
    parser.finish()
    d.images = NNImageConfig(listOf(64.0), listOf(32.0), "/_next/image", "default", false, null, false)
    val rendered = NNTreeRenderer(d).render(parser.snapshot().tree)
    d.setRoot(rendered.root)
    val islands = NNIslandScreen(2, screenOf(d), true)
    fun all(e: NNElement): List<NNElement> = listOf(e) + e.children.flatMap { all(it) }
    fun byId(id: String) = d.root?.let { r -> all(r).firstOrNull { it.props["id"] == NNValue.Str(id) } }
    val shell = rendered.islands.firstOrNull { it.island?.client?.exportName == "Shell" }
    val plain = byId("plain"); val list = byId("long-list")
    if (shell == null || plain == null || list == null) check(false) { "the fixture renders an island, the pre and the list" }
    else {
        check(plain.children.isNotEmpty() && list.virtual != null) { "natively the string's nodes are the pre's children (${plain.children.size}) and the list is virtual (${list.virtual != null})" }
        val holder = ((islands.islandProps(shell)["children"] as? Map<*, *>)?.get("\$nnSlot") as? Double)?.toInt() ?: 0
        val images = HashMap<String, Map<*, *>>()
        val strings = ArrayList<String>(); val both = ArrayList<String>(); var kept: Any? = null
        fun walk(v: Any?) {
            if (v is List<*>) v.forEach { walk(it) }
            if (v !is Map<*, *>) return
            val el = v["\$nnEl"] as? Map<*, *>
            val p = el?.get("props") as? Map<*, *>
            if (el?.get("tag") == "img" && p != null) (p["id"] as? String)?.let { images[it] = p }
            (p?.get("dangerouslySetInnerHTML") as? Map<*, *>)?.let { html ->
                val s = html["__html"] as? String
                if (s != null) { strings.add(s); if (p.containsKey("children")) both.add("${el["tag"]}") } else kept = p["children"]
            }
            v.values.forEach { walk(it) }
        }
        walk(islands.serverTree(holder))
        // Server-rendered next/image becomes a plain img for React DOM. Its options stay off the host.
        val logo = images["logo"]; val hero = images["hero"]
        check(listOf("priority", "preload", "fill", "unoptimized").all { logo?.get(it) == null && hero?.get(it) == null }) {
            "next/image options leaked into img props: $images"
        }
        check(logo?.get("src") == "/logo.png" && logo["alt"] == "Logo" && logo["loading"] == "eager" &&
            logo["fetchPriority"] == "high" && (logo["style"] as? Map<*, *>)?.get("position") == "absolute" && hero?.get("srcSet") != null) {
            "keep image attributes, fill style and source selection: $images"
        }
        check(images["raw"]?.get("fill") == "blue" && images["raw"]?.get("loading") == "lazy") { "raw img props pass through: $images" }
        check(strings.size == 153 && both.isEmpty()) { "${strings.size} elements cross with dangerouslySetInnerHTML (153), ${both.size} with children too (0; before the fix: all): ${both.take(4)}" }
        check("  <b>shiki</b> &amp; code\n  <i>x</i> " in strings && "<em>i</em>" in strings) { "the server's string crosses as it was (whitespace, entity): ${strings.take(3)}" }
        check("$kept".contains("kept")) { "{ __html: null } with children keeps its children: $kept" }
    }
    if (failures.isEmpty()) println("ServerHtmlInIsland: all $checked checks passed")
    else { failures.forEach { println("FAIL: $it") }; println("ServerHtmlInIsland: ${failures.size} of $checked failed"); exitProcess(1) }
}

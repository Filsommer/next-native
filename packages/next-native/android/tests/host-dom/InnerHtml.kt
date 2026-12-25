// Reading innerHTML / outerHTML serializes the native tree as HTML (dom/NNHTMLSerializer) as Chrome's DOM gives it after
// React DOM rendered the same props (src/compiler/test-fixtures/inner-html-chrome.json: Chrome 158 + React 19.3,
//), each case as an island's commit (positive ids) and as a server
// payload's elements (Flight). The twin of the DOM suite's inner-html-getter block.
// Usage: java … InnerHtmlKt <inner-html-chrome.json> (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNHTMLSerializer
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNJSON
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

/** A screen that is only its document: NNScreen's own constructor needs a Context's main looper, the host JVM has none. */
private fun screenOf(d: NNDocument): NNScreen {
    val unsafe = Class.forName("sun.misc.Unsafe")
    val instance = unsafe.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null)
    val screen = unsafe.getMethod("allocateInstance", Class::class.java).invoke(instance, NNScreen::class.java) as NNScreen
    NNScreen::class.java.getDeclaredField("document").also { it.isAccessible = true }.set(screen, d)
    return screen
}

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val fixture = NNJSON.asObject(NNJSON.parse(File(args[0]).readText())) ?: emptyMap()
    val cases = (fixture["cases"] as? List<*>)?.mapNotNull { NNJSON.asObject(it) } ?: emptyList()
    check(cases.size >= 30) { "inner-html: the fixture's cases (${cases.size})" }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {}}""".toByteArray())
    fun document() = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0)).also { it.schedule = { } }
    var skipped = 0
    for (c in cases) {
        val name = c["name"] as? String ?: "?"
        // a <video> makes its NNMedia, whose player needs Android's main Looper (a stub on the host JVM): the DOM suite's
        // block and the emulator probe cover it
        if ((c["commit"] as? String ?: "").contains("\"video\"")) { skipped += 1; continue }
        val want = c["outer"] as? String ?: ""
        val wantInner = c["inner"] as? String ?: ""
        // an island's commit
        val d = document()
        NNIslandScreen(2, screenOf(d), true).apply((c["commit"] as? String ?: "").toByteArray())
        val el = d.element(9001)
        if (el == null) check(false) { "inner-html $name: the island's commit made no element" } else {
            val outer = NNHTMLSerializer.outer(el, null)
            val inner = NNHTMLSerializer.inner(el, null)
            check(outer == want && inner == wantInner) { "inner-html $name (island): $outer\n    Chrome: $want\n    inner: $inner" }
        }
        // a server payload's elements (serverOuter: Chrome's without what the native tree leaves out, the fixture's serverWhy)
        val d2 = document()
        val parser = FlightStreamParser(null)
        parser.feed((c["rsc"] as? String ?: "").toByteArray())
        parser.finish()
        d2.setRoot(NNTreeRenderer(d2).render(parser.snapshot().tree).root)
        val el2 = d2.element("nn-case")?.children?.firstOrNull { !it.isText }
        if (el2 == null) check(false) { "inner-html $name: the payload rendered no element" } else {
            val outer = NNHTMLSerializer.outer(el2, null)
            val inner = NNHTMLSerializer.inner(el2, null)
            val w = c["serverOuter"] as? String ?: want
            val wi = c["serverInner"] as? String ?: wantInner
            check(outer == w && inner == wi) { "inner-html $name (server): $outer\n    Chrome: $w\n    inner: $inner" }
        }
    }
    // the root layout's <html> / <body>: Chrome keeps them as the server's HTML wrote them (React's server style text,
    // `name:value;…`), the root layout never rendering again on the client (the probe's /probe, Chrome 158)
    val root = "0:{\"f\":[[[\"\",{}],[[\"$\",\"html\",null,{\"lang\":\"en\",\"className\":\"probe\",\"children\":[\"$\",\"body\",null,{\"style\":{\"margin\":0,\"fontFamily\":\"system-ui\",\"fontSize\":16},\"children\":[\"$\",\"p\",null,{\"style\":{\"margin\":0},\"children\":\"x\"}]}]}],{},null,false,null],null,false]],\"q\":\"\",\"i\":true,\"S\":false,\"h\":null,\"b\":\"x\"}\n"
    val d3 = document()
    val p3 = FlightStreamParser(null)
    p3.feed(root.toByteArray()); p3.finish()
    d3.setRoot(NNTreeRenderer(d3).render(p3.snapshot().tree).root)
    val html = d3.root
    val body = html?.children?.firstOrNull { it.tag == "body" }
    if (html == null || body == null) check(false) { "inner-html: the root payload rendered no <html> / <body>" } else {
        val got = NNHTMLSerializer.startTag(html) + NNHTMLSerializer.outer(body, null)
        check(got.startsWith("<html lang=\"en\" class=\"probe\"") && got.endsWith("<body style=\"margin:0;font-family:system-ui;font-size:16px\"><p style=\"margin: 0px;\">x</p></body>")) {
            "inner-html: the root layout's <html> / <body> as the server wrote them (a page element as React DOM's client): $got" }
    }
    for (f in failures) println("FAIL $f")
    println(if (failures.isEmpty()) "inner-html: $checked checks passed ($skipped <video> case left to the DOM suite)" else "inner-html: ${failures.size} of $checked failed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

// edge-backswipe-frame (ledger E-248) through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// "a colour change above text without decoration lines" block. A box with no text-decoration line decorates nothing, so a
// change of its decoration colour (`currentcolor`: its `color`) leaves the text below it as it is; lines that do change
// still reach it. Edge's back swipe /login → landing gives <body> the landing's colour again: MAIN laid out the landing's
// text once more as the swipe began. (No text runs on the host, whose sync clears textDirty: decorationsChanged is called
// with <body>'s styles before and after each change, and the rows' textDirty read.) Usage: java … UndecoratedColorChangeKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": ["color"], "tags": {"html": [[1, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]},
        "classes": {"own": [[2, "", {"color": "#222222"}]], "u": [[3, "", {"textDecorationLine": "underline"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun color(c: String) = NNValue.Obj(mapOf("color" to NNValue.Str(c)))
    val html = d.createElement("html"); val body = d.createElement("body", mapOf("style" to color("#0000ff")))
    val rows = (0 until 20).map { d.createElement("div", mapOf("className" to NNValue.Str("own"))).also { r -> d.append(r, body) } }
    d.append(body, html)
    d.setRoot(html); flush()
    // <body>'s styles before and after each change, given to decorationsChanged as its restyle does (the flush's sync
    // would clear textDirty again here)
    fun dirtied(change: Map<String, NNValue?>): Int {
        rows.forEach { it.box?.textDirty = false }
        val old = body.style
        d.setProps(body, change); flush()
        rows.forEach { it.box?.textDirty = false }
        d.decorationsChanged(body, old, body.style!!)
        return rows.count { it.box?.textDirty == true }
    }
    val recoloured = dirtied(mapOf("style" to color("#ff0000"))) // (Edge: the landing's <body> colour back)
    val underlined = dirtied(mapOf("className" to NNValue.Str("u"))) // an underline: its rows draw it
    val lineRecoloured = dirtied(mapOf("className" to NNValue.Str("u"), "style" to color("#00ff00"))) // and its colour
    val boxed = rows.all { it.box != null }
    if (boxed && recoloured == 0 && underlined == 20 && lineRecoloured == 20) {
        println("undecorated colour change: 4 checks pass")
    } else {
        println("FAIL a colour change above text without decoration lines: rows boxed $boxed, text dirtied $recoloured of 20 (0; MAIN: 20); " +
            "an underline added: $underlined (20); its colour changed: $lineRecoloured (20)")
        exitProcess(1)
    }
}

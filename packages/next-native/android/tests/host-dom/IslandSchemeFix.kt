// The route's color-scheme meta reaches a web island as <html>'s inline style only while the root's computed
// color-scheme is `normal`: the twin of ios/Tests/DOM's nda-color-scheme-icons-fix block (islandRootAttributes;
//). Chrome 157: the app's `:root { color-scheme: light }` beats the meta, and
// the island page applies that sheet itself (an inline style there would beat it). Usage: java … IslandSchemeFixKt
// (libnn on java.library.path; yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import dev.nextnative.web.islandRootAttributes
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    NNElement.rootAttributes = emptyMap()
    fun islandAttrs(htmlDecls: String): String {
        val table = NNStyleTable(("""{"v": 1, "rem": 16, "inherited": ["colorScheme"], "tags": {"html": [[1, "", {"display": "block"$htmlDecls}]],""" +
            """ "body": [[1, "", {"display": "block"}]]}}""").toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = true, width = 402.0, height = 874.0))
        d.schedule = { }
        val root = d.createElement("html", emptyMap())
        d.append(d.createElement("body", emptyMap()), root)
        d.setRoot(root)
        d.flush()
        return islandRootAttributes(root, "light dark")["style"] ?: "none"
    }
    val seen = listOf(islandAttrs(""), islandAttrs(""", "colorScheme": "light""""), islandAttrs(""", "colorScheme": "dark""""))
    val ok = seen == listOf("color-scheme: light dark", "none", "none")
    if (!ok) println("FAIL nda-color-scheme-icons-fix: the meta to an island only for a `normal` root (CSS :root light / dark: the island's sheet): $seen (MAIN: the meta on all three)")
    println("nda-color-scheme-icons-fix: ${if (ok) 1 else 0}/1 passed")
    exitProcess(if (ok) 0 else 1)
}

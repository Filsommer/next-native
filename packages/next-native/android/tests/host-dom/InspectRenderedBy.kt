// island-terminology fix through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// island-terminology block. The inspector's renderedBy names a web island's <nn-web> host a web island (Highlight's
// word), though React in JS created it (a positive id); a client component's element and a server one keep theirs.
// MAIN: "client component (React in Hermes, native views)". Usage: java … InspectRenderedByKt (yoga-fixtures/run.sh).

import dev.nextnative.automation.NNInspect
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {}, "classes": {}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val web = d.createElement("nn-web", mapOf("module" to NNValue.Str("[project]/components/chart.tsx"), "props" to NNValue.Str("{}")), id = 7)
    val button = d.createElement("button", emptyMap(), id = 8)
    val server = d.createElement("div")
    val said = listOf(web, button, server).map { NNInspect.element(it)["renderedBy"] }
    val want = listOf("web island (WebView)", "client component (React in Hermes, native views)", "server component (Flight payload)")
    if (said != want) { println("InspectRenderedBy: renderedBy of a web island's host, a client component's button, a server div: $said, $want expected"); exitProcess(1) }
    println("InspectRenderedBy: web island, client component, server component")
}

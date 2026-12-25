// halo-font-picker: what scripts put on <html> is kept for the next launch's first frame
// (js/NNRootTheme), of the same deployment only; what no script writes again goes when the launch settles. The Swift twin:
// ios/Tests/DOM/main.swift "hfp".
// Usage: java … RootThemeKt (yoga-fixtures/run.sh compiles it with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.js.NNLaunchSnapshot
import dev.nextnative.js.NNRootTheme
import dev.nextnative.js.serverScriptBoot
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNHeadItem
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

fun main() {
    val root = File(System.getProperty("java.io.tmpdir"), "nn-root-theme-${java.util.UUID.randomUUID()}")
    NNLaunchSnapshot.dir = root
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL RootTheme: $what") } }
    fun launch(key: String) { // a new process: no theme on <html>
        NNRootTheme.reset()
        NNDocument.setRootTheme("html data-font", ""); NNDocument.setRootTheme("class", "")
        NNRootTheme.restore(key)
    }
    launch("A")
    NNDocument.setRootTheme("html data-font", "=outfit")
    NNDocument.setRootTheme("body data-scroll-locked", "=1")
    NNDocument.setRootTheme("class", "dark x")
    NNDocument.setRootTheme("body data-scroll-locked", "")
    launch("A")
    check(NNElement.rootAttributes["data-font"] == "outfit" && NNElement.rootClasses == listOf("dark", "x") && NNElement.bodyAttributes.isEmpty(),
        "the next launch's <html>: ${NNElement.rootAttributes} ${NNElement.rootClasses} ${NNElement.bodyAttributes}")
    NNDocument.setRootTheme("html data-font", "=outfit") // the launch's script
    NNRootTheme.settle()
    check(NNElement.rootAttributes["data-font"] == "outfit" && NNElement.rootClasses.isEmpty(), "settled: ${NNElement.rootAttributes} ${NNElement.rootClasses}")
    launch("B")
    check(NNElement.rootAttributes["data-font"] == null, "another deployment starts plain: ${NNElement.rootAttributes}")
    launch("A")
    check(NNElement.rootAttributes["data-font"] == "outfit", "the deployment's theme is still there: ${NNElement.rootAttributes}")
    // the fix round: a launch screen that runs no JavaScript shows none of it (nothing there would write it again), one
    // with a script or a client component does; the file stays. (NNScreen.render calls it: no main looper here)
    NNYogaNative.load(3f)
    val d = NNDocument(NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {}, "classes": {}}""".toByteArray()), NNFonts(emptyMap(), null, "", 3f),
        NNStyleEnv(dark = false, width = 402.0, height = 874.0)).also { it.schedule = { } }
    fun el(tag: String, vararg children: NNNode) = NNNode.Element(tag, null, emptyMap(), children.toList())
    // A server-only document has no first client render to start JS or retire the previous boot.
    val props = mapOf("data-nscript" to NNValue.Str("beforeInteractive"), "src" to NNValue.Str("/start.js"))
    val head = listOf(NNHeadItem(NNNode.Element("script", null, props, emptyList()), false, 0))
    check(serverScriptBoot(emptyList(), running = false, restoringPreview = false, committed = false) == null,
        "a scriptless launch stays JS-free")
    check(serverScriptBoot(emptyList(), running = false, restoringPreview = false, committed = false, instrumentation = true) == false,
        "instrumentation starts the engine on a server-only page without running document scripts")
    check(serverScriptBoot(emptyList(), running = false, restoringPreview = true, committed = false, instrumentation = true) == null,
        "instrumentation waits for a committed document")
    check(serverScriptBoot(head, running = false, restoringPreview = false, committed = false) == true,
        "the first script after a server-only launch or restart starts JS")
    check(serverScriptBoot(emptyList(), running = true, restoringPreview = false, committed = false) == false,
        "a scriptless destination retires a pending load")
    check(serverScriptBoot(head, running = true, restoringPreview = true, committed = false) == null,
        "a Back preview does not run the previous document's scripts")
    check(serverScriptBoot(head, running = true, restoringPreview = true, committed = true) == true,
        "committing Back checks the restored head before the slide ends")
    check(serverScriptBoot(emptyList(), running = true, restoringPreview = true, committed = true) == false,
        "committing Back retires a pending load on a scriptless page")
    fun shown(script: String?, island: Boolean): String? {
        val content = if (island) NNNode.Client(NNClientRef("1", "m", "default", null), null, emptyMap(), emptyList()) else el("p", NNNode.Text("x"))
        val rendered = NNTreeRenderer(d).render(listOf(el("html", el("body", content))))
        NNRootTheme.launchRuns(rendered.islands, if (script == null) emptyList() else listOf(NNHeadItem(el("script", NNNode.Text(script)), false, 0)))
        d.setRoot(rendered.root)
        return NNElement.rootAttributes["data-font"]
    }
    launch("A")
    NNDocument.setRootTheme("html data-font", "=outfit")
    launch("A")
    val none = shown(null, false)
    val inline = shown("document.documentElement.dataset.font = 'outfit'", false)
    val island = shown(null, true)
    check(none == null && inline == "outfit" && island == "outfit", "the launch screen's <html>: without JavaScript $none, with a script $inline, with an island $island")
    shown(null, false)
    check(File(root, "root-theme").readText().contains("outfit"), "a launch without JavaScript keeps the file")
    NNDocument.setRootTheme("html data-font", "=inter") // (a later page's script)
    check(shown(null, false) == "inter", "what a script of this launch wrote stays")
    NNDocument.setRootTheme("html data-font", "")
    NNRootTheme.reset()
    root.deleteRecursively()
    if (failures > 0) exitProcess(1)
    println("RootTheme: <html>'s script-set theme comes back in the next launch's first frame")
}

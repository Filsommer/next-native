// halo-launch-snapshot-default fix (skeptic mustFix): the launch screen out
// of sight keeps no render. On Android another tab or a pushed page is a separate screen: the launch screen is parked
// (NNNavigator.syncParked -> NNIslands.parkScreen: its islands' effects clean up, Next's hidden <Activity>), so what it
// shows is not re-rendered: an edit on Holdings / Settings (Halo's usePortfolio subscribes in a parked effect) left it
// showing the old portfolio. Before the fix NNIslands.keepLaunchRender wrote that render at onPause / onStop; now the
// file goes, as iOS does when its one screen shows another route. Shown again, it keeps its render.
// Usage: java … LaunchSnapshotParkedKt (yoga-fixtures/run.sh compiles it with the runtime).

import android.content.res.AssetManager
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNIslandRef
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.js.NNLaunchSnapshot
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNClientRef
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val root = File(System.getProperty("java.io.tmpdir"), "nn-launch-snapshot-parked-${java.util.UUID.randomUUID()}").also { it.mkdirs() }
    File(root, "styles.json").writeText("""{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {}, "classes": {}}""")
    File(root, "manifest.json").writeText("""{"v":2,"mode":"release","deployment":"A","initialRoute":"/","launchSnapshot":true,"styles":"styles.json"}""")
    val unsafe = Class.forName("sun.misc.Unsafe").let { c -> c.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null) as sun.misc.Unsafe }
    val bundle = NNBundle(unsafe.allocateInstance(AssetManager::class.java) as AssetManager, 3f, dir = root) // (no asset is read: `dir`)
    // the launch screen without its views (NNScreen's init needs the main looper): its bundle, route and document
    val d = NNDocument(bundle.styles, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0)).also { it.schedule = { } }
    val screen = unsafe.allocateInstance(NNScreen::class.java) as NNScreen
    for ((name, value) in listOf("bundle" to bundle, "route" to "/", "document" to d))
        NNScreen::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(screen, value)
    val island = d.createElement("nn-island", emptyMap())
    d.setIsland(NNIslandRef(NNClientRef("42", "[project]/app/portfolio.tsx", "Portfolio", null), emptyMap()), island)
    val total = d.createElement("div", emptyMap()).also { d.append(d.createText("€12,345"), it) }
    d.append(total, island)
    val body = d.createElement("body", emptyMap()).also { d.append(island, it) }
    d.setRoot(d.createElement("html", emptyMap()).also { d.append(body, it) })
    NNLaunchSnapshot.dir = root
    val file = File(root, "launch-snapshot")
    val s = NNIslandScreen(1, screen, true)

    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL LaunchSnapshotParked: $what") } }
    NNLaunchSnapshot.keep(s)
    check(file.exists() && file.readText().contains("€12,345"), "the launch screen on screen keeps its render: ${file.exists()}")
    s.parkedDepth = 0 // another tab (NNNavigator.syncParked: depth 0, no segment shared with the tab's page)
    NNLaunchSnapshot.keep(s)
    check(!file.exists(), "the launch screen parked in another tab: its render is kept (stale, not re-rendered there)")
    NNLaunchSnapshot.keep(s.also { it.parkedDepth = null })
    s.parkedDepth = 1 // under a pushed page that shares its layout (depth 1: the page segment's effects parked)
    NNLaunchSnapshot.keep(s)
    check(!file.exists(), "the launch screen under a pushed page: its render is kept")
    s.parkedDepth = null // back on screen
    NNLaunchSnapshot.keep(s)
    check(file.exists(), "the launch screen shown again keeps its render")
    NNLaunchSnapshot.keep(null)
    check(!file.exists(), "a freed launch screen: the file stays")
    root.deleteRecursively()
    if (failures > 0) exitProcess(1)
    println("LaunchSnapshotParked: the launch screen keeps its render only while it is not parked")
}

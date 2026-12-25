// vela-eap-rerun: what a layout's island portals into document.body
// (`createPortal(banner, document.body)`, TARGET ":body": Vela EAP's cookie banner) goes into the <body> of the tree a
// re-render builds, as #modal-root's content does. Before, only page elements with an id attribute were parked: the banner
// went with the old tree and React never puts portal content back (Android: no banner from the launch on, after the
// landing's in-place ?lang=en render). iOS: ios/Tests/DOM/main.swift (vela-eap-rerun).
// Usage: java … BodyPortalRerenderKt (yoga-fixtures/run.sh compiles it with the runtime).

import android.content.res.AssetManager
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val root = File(System.getProperty("java.io.tmpdir"), "nn-body-portal-${java.util.UUID.randomUUID()}").also { it.mkdirs() }
    File(root, "styles.json").writeText("""{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {}, "classes": {}}""")
    File(root, "manifest.json").writeText("""{"v":2,"mode":"release","deployment":"A","initialRoute":"/","styles":"styles.json"}""")
    val unsafe = Class.forName("sun.misc.Unsafe").let { c -> c.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null) as sun.misc.Unsafe }
    val bundle = NNBundle(unsafe.allocateInstance(AssetManager::class.java) as AssetManager, 3f, dir = root)
    val d = NNDocument(bundle.styles, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0)).also { it.schedule = { } }
    val screen = unsafe.allocateInstance(NNScreen::class.java) as NNScreen
    for ((name, value) in listOf("bundle" to bundle, "route" to "/", "document" to d))
        NNScreen::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(screen, value)
    fun tree(): NNElement {
        val body = d.createElement("body", emptyMap())
        d.append(d.createElement("main", emptyMap()), body)
        d.setRoot(d.createElement("html", emptyMap()).also { d.append(body, it) })
        return body
    }
    val s = NNIslandScreen(1, screen, true)
    val body = tree()
    s.apply("""[10, 7301, ":body", 1, 7302, "div", {"className": "banner"}, 3, 7301, 7302]""".toByteArray())
    val first = d.element(7302)?.parent === body
    // a full re-render (a navigation in place): the new tree's <body>
    s.park()
    val body2 = tree()
    s.beginRender(emptyList())
    val second = d.element(7302)?.parent === body2 && body2.children.lastOrNull()?.id == 7302
    // a patch (NNScreen.renderPatch): parked out of the comparison, then back
    s.parkPortals()
    val parked = d.element(7302)?.parent !== body2
    s.rehomePortals()
    val back = d.element(7302)?.parent === body2
    // vela-eap-rerun fix: an islands reload (reset, then the new JS renders the banner again) leaves one banner in
    // <body>. Before, reset freed island containers' and the parking element's JS children only: the old banner stayed,
    // dead (its handlers gone with the old JS) and blocking taps under the new one.
    s.reset()
    s.apply("""[10, 7401, ":body", 1, 7402, "div", {"className": "banner"}, 3, 7401, 7402]""".toByteArray())
    val banners = body2.children.filter { it.props["className"] == NNValue.Str("banner") }.map { it.id }
    val one = banners == listOf(7402) && d.element(7302) == null
    if (first && second && parked && back && one) { println("BodyPortalRerender: pass"); return }
    println("BodyPortalRerender: FAIL: content portalled into document.body: in <body> $first, in the re-rendered tree's <body> $second " +
        "(${d.element(7302)?.parent?.tag}), parked for a patch $parked, back after it $back, banners after an islands reload $banners " +
        "(old one in the document ${d.element(7302) != null})")
    exitProcess(1)
}

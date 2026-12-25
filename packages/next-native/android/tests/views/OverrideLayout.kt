// A Lottie load can install an override after its box already has a frame.
// The player must fill that box immediately, even if its dimensions never change.
import android.content.Context
import android.os.Looper
import android.view.View
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.modules.NNProps
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNOverride
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"tags":{},"classes":{}}""".toByteArray())
    val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
    val box = NNBoxView(context, false, 1f)
    box.setFrame(0, 0, 160, 120, null)
    val player = View(context)
    val component = NNOverride(doc.createElement("div", emptyMap()), doc, { _, _ -> player }, NNProps(emptyMap()))
    box.setOverride(component.spec)
    check(player.width == 160 && player.height == 120) { "player ${player.width} x ${player.height}" }
    println("Override in an existing frame: passed")
    exitProcess(0)
}

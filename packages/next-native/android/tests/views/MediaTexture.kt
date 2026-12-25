// reels-clone (fix 4): a <video>'s view holds a TextureView only while a player is bound.
// A TextureView keeps a hardware layer of its size and its SurfaceTexture every buffer the decoder queued; a feed kept
// both for every clip scrolled past (846 MB of Graphics after 10 clips on the Redmi, killed by lmkd). Run by views.sh
// on a device or emulator. Before reels-clone: the TextureView was added at init and stayed (no player: 1, released: 1).

import android.content.Context
import android.os.Looper
import android.view.TextureView
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNMedia
import dev.nextnative.render.NNMediaPlayer
import dev.nextnative.render.NNMediaView
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }

    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"video": [[0, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0))
    val media = d.createElement("video").media!!
    val view = NNMediaView(context, media)
    fun textures() = (0 until view.childCount).count { view.getChildAt(it) is TextureView }
    check(textures() == 0) { "no player yet: ${textures()} TextureView, want 0" }

    // a player as the cap hands one out (not started: no source is opened), then released as the cap takes it
    val player = NNMediaPlayer(media, "https://example.invalid/clip.mp4", true, 1f)
    NNMedia::class.java.getDeclaredField("player").apply { isAccessible = true }.set(media, player)
    view.bind()
    check(textures() == 1) { "a player bound: ${textures()} TextureView, want 1" }
    NNMedia::class.java.getDeclaredField("player").apply { isAccessible = true }.set(media, null)
    player.release(keepFrame = true)
    check(textures() == 0) { "its player released: ${textures()} TextureView, want 0" }

    if (failures.isEmpty()) println("MediaTexture: $checked/$checked ok") else { failures.forEach { println("FAIL $it") }; println("MediaTexture: ${checked - failures.size}/$checked") }
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

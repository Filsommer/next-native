// radix-base-shim-gaps fix (the skeptic's mustFix): an <img> box that grows while its smaller decode is in flight keeps
// the decode for its new size. Base UI's Avatar renders its loading <img> at 1 x 1 px, so a 3 px decode starts; the box
// grows to 96 px and a 96 px decode starts; when the 3 px one lands last, MAIN took it (no size check in
// NNBoxView.requestDecode's callback, unlike iOS NNImageView's decodedPixels) and the avatar stayed a blurred blob
// (4 of 9 cold runs on emulator-5582). Here the 3 px decode is held in NNImages' in-flight table and answered after the
// 96 px one, as the late thread did. Run by views.sh on a device or emulator. MAIN: the view shows the 3 px bitmap.

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.util.Base64
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNImages
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val main = Handler(Looper.getMainLooper())
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    fun done(): Nothing {
        if (failures.isEmpty()) println("ImageDecodeSize: $checked/$checked ok") else { failures.forEach { println("FAIL $it") }; println("ImageDecodeSize: ${checked - failures.size}/$checked") }
        exitProcess(if (failures.isEmpty()) 0 else 1)
    }

    // a 200 x 200 picture as a data: URI (decoded on NNImages' io threads, as a file)
    val png = java.io.ByteArrayOutputStream().also { Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.RED) }.compress(Bitmap.CompressFormat.PNG, 100, it) }
    val source = "data:image/png;base64," + Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP)
    @Suppress("UNCHECKED_CAST")
    val inFlight = NNImages::class.java.getDeclaredField("inFlight").apply { isAccessible = true }.get(NNImages) as HashMap<String, ArrayList<(Bitmap) -> Unit>>
    val bitmapField = NNBoxView::class.java.getDeclaredField("bitmap").apply { isAccessible = true }
    val view = NNBoxView(context, false, 3f)
    fun shown() = bitmapField.get(view) as Bitmap?

    // the 3 px decode: held (its key in flight, nothing dispatched) until the 96 px one has landed
    val small = "3|3|$source"
    inFlight[small] = ArrayList()
    view.setFrame(0, 0, 3, 3, null)
    view.setReplaced(null, null, source, null)
    check(inFlight[small]?.size == 1) { "the harness: the 1 px box asked for a 3 px decode (${inFlight[small]?.size} waiting)" }
    view.setFrame(0, 0, 96, 96, null)
    var tries = 0
    fun afterLarge() {
        if (shown() == null && tries++ < 200) { main.postDelayed(::afterLarge, 25); return }
        check(shown()?.width == 96) { "the harness: the grown box shows its 96 px decode (${shown()?.width})" }
        // the late small decode lands
        val tiny = Bitmap.createBitmap(3, 3, Bitmap.Config.ARGB_8888)
        inFlight.remove(small)?.forEach { it(tiny) }
        check(shown()?.width == 96) { "a late 3 px decode after the box grew: the view keeps its 96 px picture (shows ${shown()?.width} px; MAIN 3: the blurred Avatar)" }
        done()
    }
    main.post(::afterLarge)
    Looper.loop()
}

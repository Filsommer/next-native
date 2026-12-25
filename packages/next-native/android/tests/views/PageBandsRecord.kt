// The bars' bands (render/NNBandPainter) hold an edge box's background in the root view's display list: when that box is
// invalidated (a color transition's frame, a background picture that arrived) the root records again; when another box is,
// it does not. Before vela-eap-scroll-keyboard's fix the bands kept the old color until the next transaction. Run by
// views.sh on a device or emulator (no window: the invalidation is handed on as ViewGroup does).

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import dev.nextnative.dom.NNBandLayer
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNPageBands
import dev.nextnative.render.NNBandPainter
import dev.nextnative.render.NNBoxView
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val unsafe = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
    fun box(v: NNBoxView) = (unsafe.javaClass.getMethod("allocateInstance", Class::class.java).invoke(unsafe, NNBox::class.java) as NNBox).also { it.view = v }
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: String) { checked += 1; if (!ok) failures.add(what) }

    val page = android.widget.FrameLayout(context)
    val root = NNBoxView(context, false, 1f); val edge = NNBoxView(context, false, 1f); val other = NNBoxView(context, false, 1f)
    page.addView(root); root.addView(edge); edge.addView(other)
    page.layout(0, 0, 100, 200); root.layout(0, 0, 100, 200); edge.layout(0, 0, 100, 200); other.layout(10, 10, 20, 20)
    root.bands = NNBandPainter(NNPageBands(listOf(NNBandLayer(box(edge), false, 0xFFFFFF00.toInt())), emptyList()), 20, 0, 200)
    val bitmap = Bitmap.createBitmap(100, 240, Bitmap.Config.ARGB_8888)
    /** The band's color, and that the root has recorded what there is. */
    fun band(): Int { val c = Canvas(bitmap); c.translate(0f, 20f); root.draw(c); return bitmap.getPixel(50, 5) }
    // (View.isDirty is set for any descendant; PFLAG_INVALIDATED is what records a view's display list again)
    val flags = View::class.java.getDeclaredField("mPrivateFlags").apply { isAccessible = true }
    fun invalidated(v: View): Boolean {
        band()
        flags.setInt(root, flags.getInt(root) and Int.MAX_VALUE)
        root.onDescendantInvalidated(edge, v)
        return flags.getInt(root) < 0
    }

    edge.setAnimatedBackground(0xFFFFFF00.toInt())
    check(band() == 0xFFFFFF00.toInt(), "the band is the edge box's color: ${Integer.toHexString(bitmap.getPixel(50, 5))}")
    edge.setAnimatedBackground(0xFF0000FF.toInt())
    check(band() == 0xFF0000FF.toInt(), "and the color a transition shows: ${Integer.toHexString(bitmap.getPixel(50, 5))}")
    check(invalidated(edge), "the edge box invalidated: the root records its bands again")
    check(!invalidated(other), "another box invalidated: the root keeps its recording")
    println("page bands: ${checked - failures.size}/$checked")
    failures.forEach { println("FAILED: $it") }
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

// Device-only rendering checks for bounded isolation layers (views.sh). Exercise a real Canvas and Views,
// including changes after the group has recorded its display list.
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.RectF
import android.graphics.RenderNode
import android.os.Looper
import android.view.View
import dev.nextnative.dom.NNAnimationSet
import dev.nextnative.dom.NNScrollTimeline
import dev.nextnative.dom.NNTimeline
import dev.nextnative.dom.NNTrack
import dev.nextnative.render.NNBackgroundDraw
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNPaint
import dev.nextnative.render.NNSVGNode
import dev.nextnative.render.NNVector
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    fun paint(group: Boolean = false, change: NNComputedStyle.() -> Unit = {}) =
        NNPaint.from(NNComputedStyle.initial.apply(change), isolatesBlending = group)
    val root = NNBoxView(context, false, 1f)
    val child = NNBoxView(context, false, 1f)
    val group = paint(true) { this[NNProp.backgroundColor] = NNStyleValue.Color(NNColor.black) }
    root.applyPaint(group)
    val label = paint {
        this[NNProp.backgroundColor] = NNStyleValue.Color(NNColor.white)
        this[NNProp.mixBlendMode] = NNStyleValue.Keyword("difference")
    }
    child.applyPaint(label)
    root.addView(child)
    root.layout(0, 0, 40, 40)
    child.layout(10, 10, 30, 30)
    val image = Bitmap.createBitmap(100, 100, Bitmap.Config.ARGB_8888)
    val field = NNBoxView::class.java.getDeclaredField("groupBounds0").apply { isAccessible = true }
    val eligible = NNBoxView::class.java.getDeclaredMethod("canCacheIsolation").apply { isAccessible = true }
    fun draw(compact: Boolean, what: String, cache: Boolean = compact) {
        check(eligible.invoke(root) == cache) { "$what: expected cache eligibility $cache" }
        image.eraseColor(Color.TRANSPARENT)
        root.draw(Canvas(image).apply { translate(20f, 20f) })
        val bounds = field.get(root) as RectF
        check((bounds.width() < 60f) == compact) { "$what drew with $bounds" }
    }
    draw(true, "contained group")
    check(image.getPixel(40, 40) == Color.WHITE && image.getPixel(25, 25) == Color.BLACK)
    val recording = RenderNode("blend").apply { setPosition(0, 0, 40, 40) }
    root.draw(recording.beginRecording())
    recording.endRecording()
    // Like PageBandsRecord, check PFLAG_INVALIDATED. A dirty descendant alone won't record the parent again.
    val flags = View::class.java.getDeclaredField("mPrivateFlags").apply { isAccessible = true }
    flags.setInt(root, flags.getInt(root) and Int.MAX_VALUE)
    root.onDescendantInvalidated(child, child)
    check(flags.getInt(root) < 0) { "a contained group must re-record its bounds" }
    root.applyPaint(paint())
    root.draw(recording.beginRecording())
    recording.endRecording()
    flags.setInt(root, flags.getInt(root) and Int.MAX_VALUE)
    root.onDescendantInvalidated(child, child)
    check(flags.getInt(root) >= 0) { "stale containment after the group stopped isolating" }
    root.applyPaint(group)
    child.translationX = 25f
    draw(false, "translated child")
    check(image.getPixel(69, 40) == Color.WHITE) { "translated ink cut off" }
    child.translationX = 0f
    child.layout(-12, 10, 8, 30)
    draw(true, "included visible overflow", cache = false)
    check(image.getPixel(10, 40) == Color.WHITE) { "negative offset cut off" }
    child.layout(15, 10, 48, 30)
    draw(true, "positive overflow", cache = false)
    check(image.getPixel(66, 40) == Color.WHITE)
    child.layout(10, 10, 30, 30)
    val ancestor = NNBoxView(context, false, 1f)
    ancestor.addView(root)
    ancestor.translationX = .5f
    draw(true, "subpixel ancestor", cache = false)
    ancestor.translationX = 0f
    ancestor.scaleX = 1.5f
    draw(true, "scaled ancestor", cache = false)
    ancestor.scaleX = 1f
    draw(true, "settled ancestor")
    // At pre-draw the scroll offset is still below the animation range. computeScroll can
    // move into it while drawing this same frame, after the isolation layer decision.
    fun animate(name: String, scroll: NNScrollTimeline?) {
        val clock = NNTimeline(1000.0, 0.0, 1.0, "normal", "none", false, 0, scroll)
        val start = floatArrayOf(1f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f)
        val end = start.copyOf().apply { this[2] = 8.5f }
        val track = NNTrack(NNTrack.TRANSFORM, start + end, 1, clock)
        ancestor.setAnimations(NNAnimationSet(name, listOf(name), listOf(clock), listOf(track)))
    }
    animate("before-range", NNScrollTimeline(null, true, NNStyleValue.Num(100.0), NNStyleValue.Num(200.0)))
    draw(true, "scroll ancestor before activation", cache = false)
    animate("clock", null)
    draw(true, "clock ancestor at identity")
    ancestor.setAnimations(null)
    draw(true, "removed ancestor animation")
    // A scroll-linked animation may reveal a transparent ancestor during drawing.
    // A backdrop under it must still record until the timeline is gone.
    ancestor.applyPaint(paint { this[NNProp.opacity] = NNStyleValue.Num(0.0) })
    check(ancestor.transparentForBackdrop)
    animate("scrim", NNScrollTimeline(null, true, NNStyleValue.Num(100.0), NNStyleValue.Num(200.0)))
    check(!ancestor.transparentForBackdrop)
    ancestor.setAnimations(null)
    check(ancestor.transparentForBackdrop)
    ancestor.alpha = 0.01f
    check(!ancestor.transparentForBackdrop)
    ancestor.applyPaint(paint())
    check(!ancestor.transparentForBackdrop)
    ancestor.removeView(root)
    // On the first rasterization the view holds both objects. A cache hit supplies just the bitmap.
    val icon = NNBoxView(context, false, 1f)
    root.addView(icon)
    icon.layout(24, 0, 40, 16)
    val vector = NNVector(NNSVGNode(), null, null)
    val dpi = context.resources.displayMetrics.densityDpi
    image.density = dpi
    val raster = Bitmap.createBitmap(14, 14, Bitmap.Config.ARGB_8888).apply {
        density = dpi
        eraseColor(Color.RED)
    }
    val inset = floatArrayOf(2f, 2f, 0f, 0f)
    icon.setReplaced(vector, raster, null, inset)
    draw(true, "first raster with insets")
    check(image.getPixel(59, 35) == Color.RED && image.getPixel(60, 35) == Color.TRANSPARENT)
    val fitted = image.copy(Bitmap.Config.ARGB_8888, false)
    icon.setReplaced(null, raster, null, inset)
    draw(true, "reused raster")
    check(image.sameAs(fitted))
    // Force the wide path without changing the picture, then compare the entire canvas.
    val unknown = View(context)
    root.addView(unknown)
    draw(false, "raster in an unbounded group")
    check(image.sameAs(fitted))
    root.removeView(unknown)
    root.draw(recording.beginRecording())
    recording.endRecording()
    flags.setInt(root, flags.getInt(root) and Int.MAX_VALUE)
    icon.setReplaced(null, raster, null, floatArrayOf(5f, 2f, 0f, 0f))
    root.onDescendantInvalidated(icon, icon)
    check(flags.getInt(root) < 0) { "a changed raster must invalidate the recorded bounds" }
    draw(false, "raster beyond the right edge")
    check(image.getPixel(62, 35) == Color.RED)
    icon.setReplaced(null, raster, null, floatArrayOf(0f, -3f, 0f, 0f))
    draw(false, "negative raster inset")
    check(image.getPixel(46, 17) == Color.RED)
    icon.setReplaced(null, raster, null, inset)
    image.density = dpi * 2
    draw(false, "canvas scales the raster", cache = true)
    check(image.getPixel(70, 28) == Color.RED)
    image.density = dpi
    raster.density = dpi / 2
    draw(false, "low density raster")
    check(image.getPixel(70, 28) == Color.RED)
    raster.density = Bitmap.DENSITY_NONE
    draw(true, "unscaled raster")
    check(image.sameAs(fitted))
    fitted.recycle()
    icon.setReplaced(vector, null, null, null)
    draw(false, "live vector")
    root.removeView(icon)
    raster.recycle()
    root.layout(0, 0, 193, 40)
    check(eligible.invoke(root) == false)
    root.layout(0, 0, 40, 129)
    check(eligible.invoke(root) == false)
    root.layout(0, 0, 40, 40)
    fun shadow(x: Double = 0.0, spread: Double = 0.0, blur: Double = 0.0) = paint {
        this[NNProp.backgroundColor] = NNStyleValue.Color(NNColor.white)
        this[NNProp.boxShadow] = NNStyleValue.Lst(listOf(NNStyleValue.Obj(mapOf(
            "x" to NNStyleValue.Num(x), "spread" to NNStyleValue.Num(spread), "blur" to NNStyleValue.Num(blur),
            "color" to NNStyleValue.Color(NNColor.white)))))
    }
    child.applyPaint(shadow(spread = 3.0))
    draw(true, "contained spread ring")
    check(image.getPixel(28, 40) == Color.WHITE)
    child.applyPaint(shadow(spread = 17.0))
    draw(false, "escaping spread ring")
    check(image.getPixel(16, 40) == Color.WHITE)
    child.applyPaint(shadow(blur = 3.0))
    draw(false, "blurred shadow")
    child.applyPaint(shadow(x = 26.0))
    draw(false, "shadow")
    check(image.getPixel(69, 40) == Color.WHITE) { "outer shadow cut off" }
    fun clip(x: String, margin: Int = 0) {
        // Create the clip host before sizing the group. In app_process the shell has no application
        // context for the OEM DeviceConfig lookup made by View.measure on a resize.
        root.layout(0, 0, 0, 0)
        root.applyPaint(paint(true) {
            this[NNProp.overflowX] = NNStyleValue.Keyword(x)
            this[NNProp.overflowY] = NNStyleValue.Keyword("clip")
            this[NNProp.overflowClipMargin] = NNStyleValue.Keyword("padding-box ${margin}px")
        })
        root.layout(0, 0, 40, 40)
        checkNotNull(root.contentHost).layout(0, 0, 40, 40)
    }
    clip("clip")
    draw(true, "shadow behind two-axis clip")
    check(image.getPixel(69, 40) == Color.TRANSPARENT) { "two-axis clip leaked" }
    child.translationX = 19f
    draw(true, "transformed child behind two-axis clip")
    check(image.getPixel(65, 40) == Color.TRANSPARENT && image.getPixel(52, 40) == Color.WHITE)
    clip("visible")
    draw(false, "one-axis clip")
    check(image.getPixel(65, 40) == Color.WHITE)
    clip("clip", 16)
    draw(false, "expanded clip margin")
    check(image.getPixel(65, 40) == Color.WHITE)
    child.translationX = 0f
    root.applyPaint(group)
    child.applyPaint(paint(true))
    draw(false, "nested isolation")
    child.applyPaint(label)
    root.applyGeometry(null, null, NNBackgroundDraw(emptyList()))
    draw(false, "mask")
    root.applyGeometry(null, null)
    draw(true, "effects removed")
    // The visit limit covers the entire group. Each branch fits on its own. Growing
    // either one past the remaining budget must fall back, without changing the image.
    val expected = image.copy(Bitmap.Config.ARGB_8888, false)
    fun nested(parent: NNBoxView): NNBoxView {
        val box = NNBoxView(context, false, 1f)
        parent.addView(box)
        box.layout(0, 0, 2, 2)
        return box
    }
    val branches = List(2) { nested(root).also { branch -> repeat(10) { nested(branch) } } }
    draw(true, "24 boxes across siblings")
    check(image.sameAs(expected))
    for (branch in branches) {
        val extra = nested(branch)
        draw(false, "25 boxes across siblings")
        check(image.sameAs(expected))
        branch.removeView(extra)
        draw(true, "back within the group budget")
        check(image.sameAs(expected))
    }
    for (branch in branches) root.removeView(branch)
    expected.recycle()
    root.addView(View(context))
    draw(false, "unrecognized drawing")
    println("Blend group containment and overflow passed")
    exitProcess(0)
}

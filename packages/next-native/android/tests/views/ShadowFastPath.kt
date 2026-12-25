// Device/emulator rendering check (views.sh) for Fix 1 (NNBoxView.drawOuterShadows):
// Uniform-radius outer box-shadows must use Canvas.drawRoundRect / drawRect (Skia's analytical/9-patch fast path)
// instead of Canvas.drawPath + BlurMaskFilter (which rasterizes a full-size blurred alpha mask per rotation angle),
// and skip clipOutPath when the box paints an opaque border-box background covering the interior.
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.RenderNode
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import dev.nextnative.app.NNToastLayer
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNTimeline
import dev.nextnative.dom.NNTrack
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNMediaView
import dev.nextnative.render.NNPaint
import dev.nextnative.render.NNSVGNode
import dev.nextnative.render.NNSVGPaint
import dev.nextnative.render.NNSVGShape
import dev.nextnative.render.NNVector
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import dev.nextnative.web.NNWebIsland
import dev.nextnative.web.NNWebIslandView
import kotlin.system.exitProcess

private class CountingCanvas(bitmap: Bitmap) : Canvas(bitmap) {
    var blurredPaths = 0
    var blurredRoundRects = 0
    var blurredRects = 0
    var clipOuts = 0
    val layers = mutableListOf<RectF>()

    override fun saveLayerAlpha(left: Float, top: Float, right: Float, bottom: Float, alpha: Int): Int {
        layers.add(RectF(left, top, right, bottom))
        return super.saveLayerAlpha(left, top, right, bottom, alpha)
    }

    override fun saveLayer(bounds: RectF?, paint: Paint?): Int {
        layers.add(RectF(bounds ?: RectF(0f, 0f, width.toFloat(), height.toFloat())))
        return super.saveLayer(bounds, paint)
    }

    override fun clipOutPath(path: Path): Boolean {
        clipOuts++
        return super.clipOutPath(path)
    }

    override fun drawPath(path: Path, paint: Paint) {
        if (paint.maskFilter != null) blurredPaths++
        super.drawPath(path, paint)
    }

    override fun drawRoundRect(left: Float, top: Float, right: Float, bottom: Float, rx: Float, ry: Float, paint: Paint) {
        if (paint.maskFilter != null) blurredRoundRects++
        super.drawRoundRect(left, top, right, bottom, rx, ry, paint)
    }

    override fun drawRect(left: Float, top: Float, right: Float, bottom: Float, paint: Paint) {
        if (paint.maskFilter != null) blurredRects++
        super.drawRect(left, top, right, bottom, paint)
    }
}

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    var failures = 0
    fun check(ok: Boolean, msg: () -> String) {
        if (!ok) {
            failures++
            println("FAIL: ${msg()}")
        }
    }

    val shadow = NNStyleValue.Obj(mapOf(
        "x" to NNStyleValue.Num(0.0),
        "y" to NNStyleValue.Num(14.0),
        "blur" to NNStyleValue.Num(34.0),
        "spread" to NNStyleValue.Num(-10.0),
        "color" to NNStyleValue.Color(NNColor(0.1, 0.08, 0.24, 0.28)),
    ))
    fun makeBox(bg: NNColor?, radii: List<Double>): NNBoxView {
        val style = NNComputedStyle.initial.apply {
            if (bg != null) this[NNProp.backgroundColor] = NNStyleValue.Color(bg)
            this[NNProp.borderTopLeftRadius] = NNStyleValue.Num(radii[0])
            this[NNProp.borderTopRightRadius] = NNStyleValue.Num(radii[1])
            this[NNProp.borderBottomRightRadius] = NNStyleValue.Num(radii[2])
            this[NNProp.borderBottomLeftRadius] = NNStyleValue.Num(radii[3])
            this[NNProp.boxShadow] = NNStyleValue.Lst(listOf(shadow))
        }
        return NNBoxView(context, false, 3f).apply {
            applyPaint(NNPaint.from(style))
            layout(0, 0, 300, 200)
        }
    }

    // 1) Opaque card with uniform rounded-[30px]: must hit drawRoundRect fast path, 0 drawPath, 0 clipOutPath.
    run {
        val bmp = Bitmap.createBitmap(420, 320, Bitmap.Config.ARGB_8888)
        val c = CountingCanvas(bmp).apply { translate(60f, 60f) }
        val card = makeBox(NNColor(0.85, 0.96, 0.90, 1.0), listOf(30.0, 30.0, 30.0, 30.0))
        card.draw(c)
        check(c.blurredRoundRects == 1 && c.blurredPaths == 0) {
            "opaque uniform card must use drawRoundRect fast path (roundRects=${c.blurredRoundRects}, paths=${c.blurredPaths})"
        }
        check(c.clipOuts == 0) {
            "opaque border-box card should skip clipOutPath (clipOuts=${c.clipOuts})"
        }
        // Interior pixel must still be opaque card fill, and shadow below card must be non-transparent.
        val inside = bmp.getPixel(210, 160)
        val below = bmp.getPixel(210, 275)
        check(Color.alpha(inside) == 255) { "interior must remain opaque" }
        check(Color.alpha(below) > 0) { "outer shadow below card must still paint" }
    }

    // Visible overflow is allowed, but ordinary translucent rows still fit the HWUI layer.
    run {
        val child = NNBoxView(context, false, 1f)
        val row = NNBoxView(context, false, 1f).apply {
            addView(child)
            layout(0, 0, 300, 24)
            alpha = 0.5f
        }
        child.layout(40, 0, 240, 24)
        val node = RenderNode("row").apply { setPosition(0, 0, 300, 24) }
        row.draw(node.beginRecording())
        node.endRecording()
        check(row.hasOverlappingRendering() && !row.drawsOwnAlpha) { "contained row must use HWUI group opacity" }
        // As in BlendGroup, a dirty child alone won't re-record its parent's display list.
        val flags = View::class.java.getDeclaredField("mPrivateFlags").apply { isAccessible = true }
        flags.setInt(row, flags.getInt(row) and Int.MAX_VALUE)
        row.onDescendantInvalidated(child, child)
        check(flags.getInt(row) < 0) { "a contained row must reconsider changed child ink" }
        child.translationX = 75f
        check(row.drawsOwnAlpha) { "a translated child needs room beyond the row" }
        child.translationX = 0f
        check(!row.drawsOwnAlpha) { "the settled row must return to HWUI" }
    }

    // A translated group and a nested shrinking bar both fit in the original group.
    // The animation matrix is applied outside the group's own display list.
    run {
        val c = CountingCanvas(Bitmap.createBitmap(420, 320, Bitmap.Config.ARGB_8888))
        val bar = NNBoxView(context, false, 1f).apply {
            layout(0, 0, 120, 20)
            animationMatrix = Matrix().apply { setScale(0.75f, 1f) }
        }
        val host = NNBoxView(context, false, 1f).apply {
            addView(bar)
            layout(0, 0, 180, 24)
        }
        val row = NNBoxView(context, false, 1f).apply {
            addView(host)
            layout(0, 0, 300, 32)
            animationMatrix = Matrix().apply { setTranslate(0f, 8f) }
            alpha = 0.5f
        }
        row.draw(c)
        check(c.layers.all { it.width() <= row.width + 4f && it.height() <= row.height + 4f }) {
            "contained fade requested ${c.layers}"
        }
        // A later child transform may still cross the edge.
        bar.animationMatrix = Matrix().apply { setTranslate(290f, 0f) }
        row.onDescendantInvalidated(host, bar)
        check(row.drawsOwnAlpha) { "moving ink outside the group needs explicit compositing" }
        c.layers.clear()
        row.draw(c)
        check(c.layers.first().right in 410f..412f) { "moving bar: ${c.layers}" }

        // Two fades. The bar now extends to x = -20 and y = 120 in both groups.
        host.alpha = 0.5f
        bar.animationMatrix = Matrix().apply { setRotate(90f) }
        c.layers.clear()
        row.draw(c)
        check(c.layers.size == 2 && c.layers.all { it.left in -23f..-19f && it.bottom in 119f..123f } &&
            c.layers.first().right <= 302f && c.layers.last().right <= 182f) { "nested rotation: ${c.layers}" }
    }

    // A hardware canvas may admit textures many screens tall. Exercise the choice of
    // surface without allocating one, including when a group's bounds grow mid-fade.
    run {
        val c = object : Canvas(Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)) {
            var node: RenderNode? = null
            var layer: RectF? = null
            override fun isHardwareAccelerated() = true
            override fun getMaximumBitmapWidth() = 16384
            override fun getMaximumBitmapHeight() = 16384
            override fun drawRenderNode(renderNode: RenderNode) { node = renderNode }
            override fun saveLayer(bounds: RectF?, paint: Paint?): Int {
                layer = bounds?.let { RectF(it) }
                return save()
            }
        }
        val card = makeBox(NNColor(1.0, 1.0, 1.0, 1.0), List(4) { 0.0 })
        val clock = NNTimeline(1800.0, 0.0, 1.0, "normal", "none", false, 0)
        card.transitions[NNTrack.OPACITY] = NNTrack(NNTrack.OPACITY, floatArrayOf(1f, 0.25f), 1, clock)
        card.alpha = 0.5f
        card.draw(c)
        check(c.node?.alpha == 0.5f && c.layer == null) { "small animated shadow lost its reusable surface" }
        val screen = context.resources.displayMetrics
        for ((w, h) in listOf(screen.widthPixels to screen.heightPixels * 2, screen.widthPixels * 2 to screen.heightPixels)) {
            c.node = null
            c.layer = null
            card.layout(0, 0, w, h)
            card.draw(c)
            check(c.node == null && c.layer?.let { it.left < 0 && it.right > w && it.bottom > h } == true) {
                "oversized ${w}x$h fade must save the full shadow, got node=${c.node != null} layer=${c.layer}"
            }
        }
    }

    // The blend containment budget must not become a screen-sized fade or truncate
    // a late child's overflow. The outer transform is applied after compositing.
    run {
        val row = NNBoxView(context, false, 1f)
        repeat(30) { i ->
            val box = NNBoxView(context, false, 1f)
            row.addView(box)
            box.layout(0, 0, 10, 10)
            if (i == 29) box.translationX = 155f
        }
        row.layout(0, 0, 100, 30)
        row.translationX = 500f
        row.alpha = 0.5f
        val c = CountingCanvas(Bitmap.createBitmap(200, 80, Bitmap.Config.ARGB_8888))
        row.draw(c)
        check(c.layers.first().right in 165f..167f) { "late child: ${c.layers}" }
    }

    // Both native viewports extend beyond the fading parent. A web island can also
    // unclip its WebView for ink outsets. The shell's system context has no Chromium.
    run {
        NNYogaNative.load(1f)
        val table = NNStyleTable("""{"v":1,"rem":16,"tags":{}}""".toByteArray())
        val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
        val web = NNWebIslandView(context, NNWebIsland(doc.createElement("nn-web"), doc))
        val video = NNMediaView(context, doc.createElement("video").media!!)
        web.clipChildren = false
        web.addView(View(context).apply { layout(-5, 0, 58, 40) })
        video.addView(android.view.TextureView(context))
        val shape = NNSVGShape(Path().apply { addRect(0f, 0f, 45f, 12f, Path.Direction.CW) })
        shape.fill = NNSVGPaint.Solid(Color.RED)
        val icon = NNBoxView(context, false, 1f)
        icon.setReplaced(NNVector(NNSVGNode(shape), null, null), null, null, null)
        val glow = NNBoxView(context, false, 1f).apply {
            applyPaint(NNPaint.from(NNComputedStyle.initial.apply {
                this[NNProp.backgroundColor] = NNStyleValue.Color(NNColor.white)
                this[NNProp.boxShadow] = NNStyleValue.Lst(listOf(shadow))
                this[NNProp.filter] = NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(
                    NNStyleValue.Keyword("blur"), NNStyleValue.Num(4.0)))))
            }))
        }
        fun layer(child: View, what: String): RectF {
            val row = NNBoxView(context, false, 1f).apply {
                addView(child)
                layout(0, 0, 100, 30)
                alpha = 0.5f
            }
            child.layout(80, 10, 120, 50)
            val bmp = Bitmap.createBitmap(240, 180, Bitmap.Config.ARGB_8888)
            val c = CountingCanvas(bmp)
            row.draw(c)
            val bounds = c.layers.first()
            check(bounds.contains(0f, 0f, 120f, 50f) && bounds.width() < 200 && bounds.height() <= 150) {
                "$what: $bounds"
            }
            if (child === icon) check(Color.alpha(bmp.getPixel(123, 15)) in 126..129) { "SVG overflow was clipped" }
            return bounds
        }
        check(layer(web, "web island").right in 138f..140f) { "missing web island overflow" }
        check(layer(video, "video").right <= 122f) { "oversized video" }
        check(layer(icon, "live SVG").right >= 125f) { "SVG did not include its path" }
        // Bottom 50 + offset 14 + spread (−10) + 1.5 × 34 shadow + 3 × 4 blur.
        check(layer(glow, "blur and shadow").bottom in 117f..119f) { "missing shadow or blur extent" }
    }

    // Group opacity covers the fill and shadow together, including a child's ink beyond a short parent.
    run {
        val bmp = Bitmap.createBitmap(420, 320, Bitmap.Config.ARGB_8888)
        val c = CountingCanvas(bmp).apply { translate(60f, 60f) }
        val card = makeBox(NNColor(1.0, 1.0, 1.0, 1.0), List(4) { 12.0 })
        card.alpha = 0.5f
        card.draw(c)
        check(Color.alpha(bmp.getPixel(210, 160)) in 126..129 && Color.alpha(bmp.getPixel(210, 275)) in 1..127) {
            "a translucent card must composite its fill and exterior shadow once"
        }
        bmp.eraseColor(Color.TRANSPARENT)
        card.alpha = 1f
        val track = NNBoxView(context, false, 3f).apply {
            addView(card)
            layout(0, 0, 300, 10)
            alpha = 0.5f
        }
        track.draw(c)
        check(Color.alpha(bmp.getPixel(210, 160)) in 126..129 && Color.alpha(bmp.getPixel(210, 275)) in 1..127) {
            "the layer of a translucent parent must include the child and its shadow"
        }

        // The animated slot is a framework ViewGroup, independent of the card's CSS opacity.
        track.removeView(card)
        val layer = NNToastLayer(context).apply { layout(0, 0, 420, 320) }
        val slot = NNToastLayer::class.java.declaredClasses.single { it.simpleName == "Slot" }
            .getDeclaredConstructor(NNToastLayer::class.java, String::class.java)
            .apply { isAccessible = true }.newInstance(layer, "fade") as ViewGroup
        slot.addView(card)
        slot.layout(0, 0, 300, 200)
        slot.alpha = 0.5f
        bmp.eraseColor(Color.TRANSPARENT)
        c.layers.clear()
        slot.draw(c)
        check(c.layers.first().width() < 600f && c.layers.first().height() < 500f) { "toast: ${c.layers}" }
        check(Color.alpha(bmp.getPixel(210, 160)) in 126..129 && Color.alpha(bmp.getPixel(210, 275)) in 1..127) {
            "a fading slot must keep the outer shadow"
        }

        // The animator reuses one scratch matrix across the backdrop and the centered dialog.
        val scratch = Matrix()
        card.animationMatrix = scratch
        scratch.setTranslate(-150f, -100f)
        check(card.shownMatrix?.isIdentity == true) { "backdrop inherited the next view's transform" }
    }

    // 2) Translucent card with uniform radius: must STILL clipOutPath (so shadow doesn't bleed through) AND use drawRoundRect.
    run {
        val bmp = Bitmap.createBitmap(420, 320, Bitmap.Config.ARGB_8888)
        val c = CountingCanvas(bmp).apply { translate(60f, 60f) }
        val card = makeBox(NNColor(1.0, 1.0, 1.0, 0.5), listOf(30.0, 30.0, 30.0, 30.0))
        card.draw(c)
        check(c.blurredRoundRects == 1 && c.blurredPaths == 0) {
            "translucent uniform card must still use drawRoundRect (roundRects=${c.blurredRoundRects}, paths=${c.blurredPaths})"
        }
        check(c.clipOuts == 1) { "translucent card must still clipOutPath (clipOuts=${c.clipOuts})" }
    }

    // 3) Mixed per-corner radii: falls back to drawPath.
    run {
        val bmp = Bitmap.createBitmap(420, 320, Bitmap.Config.ARGB_8888)
        val c = CountingCanvas(bmp).apply { translate(60f, 60f) }
        val card = makeBox(NNColor(1.0, 1.0, 1.0, 1.0), listOf(30.0, 0.0, 30.0, 0.0))
        card.draw(c)
        check(c.blurredPaths == 1 && c.blurredRoundRects == 0) {
            "mixed-radii card must fall back to drawPath (paths=${c.blurredPaths}, roundRects=${c.blurredRoundRects})"
        }
    }

    // 4) Sharp-corner opaque card (radius 0): uses drawRect fast path, 0 clipOutPath.
    run {
        val bmp = Bitmap.createBitmap(420, 320, Bitmap.Config.ARGB_8888)
        val c = CountingCanvas(bmp).apply { translate(60f, 60f) }
        val card = makeBox(NNColor(1.0, 1.0, 1.0, 1.0), listOf(0.0, 0.0, 0.0, 0.0))
        card.draw(c)
        check(c.blurredRects == 1 && c.blurredPaths == 0 && c.clipOuts == 0) {
            "sharp opaque card must use drawRect with 0 clipOuts (rects=${c.blurredRects}, paths=${c.blurredPaths}, clipOuts=${c.clipOuts})"
        }
    }

    if (failures > 0) {
        println("ShadowFastPath: $failures failed")
        exitProcess(1)
    }
    println("ShadowFastPath: OK")
}

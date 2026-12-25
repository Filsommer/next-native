// The Kotlin SVG engine on a device (android/tests/svg.sh runs it with app_process: android.graphics without an APK):
// draws every SVG file of ios/Tests/SVG/cases (NNSVGXML → NNSVGFile's cascade → NNSVGBuilder → NNVector), as
// `<img src="x.svg">` does, at `scale` into <out>/<name>.png, for compare.py against headless Chrome's pictures of the
// same files (ios/Tests/SVG/chrome.mjs) — the twin of ios/Tests/SVG/main.swift, with the same structure checks.

package dev.nextnative.tests

import dev.nextnative.forms.statesMayChange
import android.graphics.Bitmap
import android.graphics.Canvas
import dev.nextnative.dom.NNSVG
import dev.nextnative.dom.NNSVGBuilder
import dev.nextnative.dom.NNSVGFile
import dev.nextnative.dom.NNSVGXML
import dev.nextnative.render.NNSVGFilterPrimitive
import dev.nextnative.render.NNSVGFilterLayer
import dev.nextnative.render.NNSVGNode
import dev.nextnative.render.NNSVGPaint
import dev.nextnative.render.NNSVGShape
import dev.nextnative.render.NNVector
import dev.nextnative.render.NNColors
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import java.io.File
import java.io.FileOutputStream
import kotlin.math.abs
import kotlin.math.ceil

private var failures = 0
private fun check(ok: Boolean, message: () -> String) {
    if (!ok) { failures++; println("FAIL: ${message()}") }
}

private val env = NNStyleEnv(dark = false, width = 402.0, height = 874.0)

private fun drawing(svg: String, w: Float = 100f, h: Float = 100f): NNVector {
    val root = NNSVGXML.parse(svg)!!
    val file = NNSVGFile(root, null, env)
    return NNSVGBuilder(root, null, NNColorMatrix.identity, { file.style(it) }, { e, p, _ -> file.restyle(e, p) }).build(w, h)
}

private fun shapes(n: NNSVGNode): List<NNSVGShape> = (n.shape?.let { listOf(it) } ?: emptyList()) + n.children.flatMap { shapes(it) }

private fun solid(p: NNSVGPaint?): Int? = (p as? NNSVGPaint.Solid)?.argb

private fun filterLayerChecks() {
    val svg = """<svg viewBox="0 0 100 100"><defs><filter id="f"><feDropShadow dx="3" dy="2" stdDeviation="3"/></filter></defs>
        <rect x="20" y="20" width="60" height="60" stroke="red" stroke-width="8" vector-effect="non-scaling-stroke" filter="url(#f)"/></svg>"""
    fun render(v: NNVector, size: Float, scale: Float, time: Double = Double.NaN): Bitmap {
        val b = Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        c.scale(scale, scale)
        v.draw(c, 0f, 0f, size, size, time = time)
        return b
    }
    val v = drawing(svg)
    val cache = NNSVGFilterLayer.cache
    val first = render(v, 100f, 2f)
    val second = render(v, 100f, 2f)
    val hits = cache.hitCount()
    val third = render(v, 100f, 2f)
    check(cache.hitCount() == hits + 1 && first.sameAs(second) && first.sameAs(third)) { "static filtered layer reused without changing pixels" }
    render(v, 100f, 2f, time = 1.0)
    val scaled = render(v, 200f, 1f) // same filter grid, different non-scaling stroke
    check(!first.sameAs(scaled) && scaled.sameAs(render(drawing(svg), 200f, 1f))) { "filter cache accounts for the stroke viewport" }
    val resized = render(v, 100f, 1f)
    check(resized.sameAs(render(drawing(svg), 100f, 1f)) && cache.hitCount() == hits + 1) { "no reuse for a timed draw or changed grid" }
}

fun main(args: Array<String>) {
    if (args.size < 2) { println("usage: SvgTests <cases dir> <out dir> [scale]"); System.exit(2) }
    // --script-vars: only the document check of custom properties set by script (script-custom-properties)
    if (args.contains("--script-vars")) { dev.nextnative.layout.NNYogaNative.load(2f); scriptVarChecks(); rootSchemeChecks(); pageSchemeChecks(); formValidityChecks(); requiredStandInChecks(); validityFlagChecks(); System.exit(0) }
    defaultTypeface()
    // --sec: only the hostile-file checks (secChecks; the full run's app_process is killed at 38-font-face on the pool
    // emulators, before it gets there)
    if (args.contains("--sec")) { secChecks(); println(if (failures == 0) "SVG sec (Kotlin): all checks passed" else "SVG sec (Kotlin): $failures failures"); System.exit(if (failures == 0) 0 else 1) }
    val casesDir = File(args[0])
    val outDir = File(args[1])
    val scale = args.getOrNull(2)?.toFloatOrNull() ?: 2f
    outDir.mkdirs()
    // --checks: the checks without drawing the case files (the full run's app_process is killed on the pool's Android 37 images)
    val files = when {
        args.contains("--text-font") -> listOf(File(casesDir, "13-text.svg"))
        args.contains("--checks") -> emptyList()
        else -> casesDir.listFiles()?.filter { it.name.endsWith(".svg") }?.sortedBy { it.name } ?: emptyList()
    }
    val timings = ArrayList<String>()
    for (f in files) {
        val t0 = System.nanoTime()
        val root = NNSVGXML.parse(f.readText())
        if (root == null) { check(false) { "${f.name}: no <svg>" }; continue }
        val file = NNSVGFile(root, null, env)
        val size = NNSVG.intrinsicSize(root, Float.POSITIVE_INFINITY)
        // a file with its own @font-face draws with it (NNSVGFile.fonts); the others with the default paint, as before
        val fonts = if (file.sheet.fontFaces.isEmpty()) null else file.fonts(dev.nextnative.text.NNFonts(emptyMap(), null, "nn", 1f))
        val v = NNSVGBuilder(root, fonts, NNColorMatrix.identity, { file.style(it) }, { e, p, _ -> file.restyle(e, p) }).build(size[0], size[1])
        val w = ceil(size[0] * scale - 0.01).toInt()
        val h = ceil(size[1] * scale - 0.01).toInt()
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        c.scale(scale, scale)
        v.draw(c, 0f, 0f, size[0], size[1])
        timings.add("${f.name} ${"%.2f".format((System.nanoTime() - t0) / 1e6)} ms")
        FileOutputStream(File(outDir, f.name.removeSuffix(".svg") + ".png")).use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
    println(timings.joinToString("\n"))
    if (args.contains("--text-font")) { check(failures == 0); return }

    // one blurred layer: the graph at σ 8 pixels of its grid, the bitmap at σ 16; a small blur and a shadow under its sharp
    // source at the device's; a drawing over 16 M pixels is smaller, not left out (vela-eap-scroll-keyboard; iOS: main.swift)
    fun soft(graph: String, size: Float = 1000f, region: String = "x='0' y='0' width='1000' height='1000'"): Float = drawing("<svg width='1000' height='1000' viewBox='0 0 1000 1000'><filter id='f' $region filterUnits='userSpaceOnUse'>$graph</filter><g filter='url(#f)'><rect width='500' height='500'/></g></svg>")
        .rasterScale(size, size, 3f)
    val layer = soft("<feFlood flood-opacity='0' result='b'/><feBlend in='SourceGraphic' in2='b'/><feGaussianBlur stdDeviation='100'/>")
    val smallBlur = soft("<feGaussianBlur stdDeviation='4'/>")
    val large = soft("<feGaussianBlur stdDeviation='4'/>", 2000f)
    val under = soft("<feGaussianBlur stdDeviation='100' result='s'/><feMerge><feMergeNode in='s'/><feMergeNode in='SourceGraphic'/></feMerge>")
    // a region whose edge cuts the blur inside the viewport: the device's resolution (the cut stays sharp)
    val cut = soft("<feGaussianBlur stdDeviation='100'/>", region = "x='100' y='0' width='900' height='1000'")
    check(cut == 1f) { "rasterScale: a blur cut by its region inside the viewport $cut (want 1)" }
    check(kotlin.math.abs(layer - 16f / 300) < 1e-4f && smallBlur == 1f && under == 1f && kotlin.math.abs(large - 4f / 6) < 1e-4f) {
        "rasterScale: a layer blur $layer (want ${16f / 300}), σ 4 $smallBlur, a shadow under its source $under (want 1), 6000 px $large (want ${4f / 6})" }

    // flood-color, flood-opacity and color-interpolation-filters are properties: a rule, a style attribute, inherited
    fun primitives(n: NNSVGNode): List<NNSVGFilterPrimitive> = n.filters.flatMap { it.primitives } + n.children.flatMap { primitives(it) }
    val fp = primitives(drawing("""<svg><style>.fl{flood-color:#16a34a;flood-opacity:.5}</style><defs><filter id="a"><feFlood class="fl"/></filter><filter id="b" style="color-interpolation-filters:sRGB"><feFlood style="flood-color:#2563eb"/></filter><g color-interpolation-filters="sRGB"><filter id="c"><feGaussianBlur/></filter></g><filter id="d"><feGaussianBlur/></filter></defs><rect width="10" height="10" filter="url(#a)"/><rect width="10" height="10" filter="url(#b)"/><rect width="10" height="10" filter="url(#c)"/><rect width="10" height="10" filter="url(#d)"/></svg>""").root)
    check(fp.size == 4 && fp[0].color == NNColor.fromCss("#16a34a")!!.copy(a = 0.5) && fp[1].color == NNColor.fromCss("#2563eb")) {
        "filters: flood-color/-opacity from a rule and a style attribute"
    }
    check(fp.map { it.linear } == listOf(true, false, false, true)) { "filters: color-interpolation-filters from a style attribute and an ancestor, got ${fp.map { it.linear }}" }

    // The blend's straight red is exactly 0.5. Rounding down one float turns the entire discrete transfer black.
    run {
        val v = drawing(File(casesDir, "43-blend-discrete.svg").readText(), 64f, 64f)
        val bitmap = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.scale(2f, 2f)
        v.draw(canvas, 0f, 0f, 64f, 64f)
        val pixels = IntArray(128 * 128)
        bitmap.getPixels(pixels, 0, 128, 0, 0, 128, 128)
        val wrong = pixels.count { it != 0xccff0000.toInt() }
        check(wrong == 0) { "normal blend at discrete cutoff: $wrong pixels differed from #ccff0000" }
    }
    // clip content: a <use>'s x/y is part of its transform, after its own clip-path (Chrome cuts the circle at 97.5)
    fun clipBox(n: NNSVGNode): android.graphics.RectF? {
        if (n.clips.isEmpty()) return n.children.firstNotNullOfOrNull { clipBox(it) }
        val r = android.graphics.RectF(); val b = android.graphics.RectF()
        n.clips.forEachIndexed { i, p -> p.computeBounds(b, true); if (i == 0) r.set(b) else r.union(b) }
        return r
    }
    val ub = clipBox(drawing("""<svg width="200" height="200"><defs><circle id="d" cx="30" cy="30" r="30"/><clipPath id="inner"><rect width="200" height="45"/></clipPath></defs><clipPath id="c"><use href="#d" x="20" y="20" transform="scale(1.5)" clip-path="url(#inner)"/></clipPath><rect width="200" height="200" fill="green" clip-path="url(#c)"/></svg>""", 200f, 200f).root)
    check(ub != null && Math.abs(ub.top - 30f) < 0.5f && Math.abs(ub.bottom - 97.5f) < 0.5f && Math.abs(ub.right - 120f) < 0.5f) { "clip content: use x/y after its clip-path, got $ub" }

    // Keep the filter engine budget on fresh drawings too. Build outside the timer, as for the reused drawing.
    for ((name, svg, budget) in listOf(Triple("card shadow", """<svg xmlns="http://www.w3.org/2000/svg" width="390" height="240" viewBox="0 0 390 240" fill="none"><g filter="url(#f)"><rect x="15" y="10" width="360" height="200" rx="16" fill="#fff"/></g><defs><filter id="f" x="0" y="0" width="390" height="240" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/><feOffset dy="4"/><feGaussianBlur stdDeviation="8"/><feComposite in2="hardAlpha" operator="out"/><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.15 0"/><feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow"/><feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow" result="shape"/></filter></defs></svg>""", 60.0), Triple("glow", """<svg xmlns="http://www.w3.org/2000/svg" width="390" height="300" viewBox="0 0 390 300"><defs><filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="20" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs><circle cx="195" cy="150" r="70" fill="#8b5cf6" filter="url(#glow)"/></svg>""", 25.0))) {
        val root = NNSVGXML.parse(svg)!!
        val file = NNSVGFile(root, null, env)
        val size = NNSVG.intrinsicSize(root, Float.POSITIVE_INFINITY)
        // a file with its own @font-face draws with it (NNSVGFile.fonts); the others with the default paint, as before
        val fonts = if (file.sheet.fontFaces.isEmpty()) null else file.fonts(dev.nextnative.text.NNFonts(emptyMap(), null, "nn", 1f))
        fun build() = NNSVGBuilder(root, fonts, NNColorMatrix.identity, { file.style(it) }, { e, p, _ -> file.restyle(e, p) }).build(size[0], size[1])
        val drawing = build()
        for (reuse in listOf(true, false)) {
            val label = if (reuse) name else "$name uncached"
            val times = (0 until 16).map {
                val v = if (reuse) drawing else build()
                val t0 = System.nanoTime()
                val b = Bitmap.createBitmap(ceil(size[0] * 2 - 0.01).toInt(), ceil(size[1] * 2 - 0.01).toInt(), Bitmap.Config.ARGB_8888)
                val c = Canvas(b)
                c.scale(2f, 2f)
                v.draw(c, 0f, 0f, size[0], size[1])
                b.recycle()
                (System.nanoTime() - t0) / 1e6
            }.drop(6).sorted()
            println("filter time $label: ${"%.1f".format(times[5])} ms (median of 10 after 6 warm-up draws, 2x)")
            check(times[5] < budget) { "filter time $label: ${times[5].toInt()} ms, budget ${budget.toInt()}" }
        }
    }
    filterLayerChecks()

    // structure: the cascade and paints
    val s = shapes(drawing("""<svg><style>.a{fill:green}</style><rect class="a" width="10" height="10" fill="red"/><rect width="5" height="5" style="fill:blue" fill="red"/></svg>""").root)
    check(s.size == 2) { "cascade: 2 shapes, got ${s.size}" }
    check(solid(s.firstOrNull()?.fill) == NNColors.argb(NNColor.fromCss("green")!!)) { "cascade: CSS beats the presentation attribute" }
    check(solid(s.lastOrNull()?.fill) == NNColors.argb(NNColor.fromCss("blue")!!)) { "cascade: style beats the presentation attribute" }
    val g = shapes(drawing("""<svg><defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue" stop-opacity=".5"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/></svg>""").root)
    val gp = g.firstOrNull()?.fill as? NNSVGPaint.Gradient
    // (an alpha change: 8 unpremultiplied pieces, chartlib-native)
    check(gp != null && gp.g.colors.size == 9 && NNColors.alpha(gp.g.colors.first()) == 255 && NNColors.alpha(gp.g.colors.last()) == 128) { "gradient stops" }
    val u = shapes(drawing("""<svg><defs><path id="p" d="M0 0h10v10z"/></defs><use href="#p" fill="lime"/></svg>""").root)
    check(solid(u.firstOrNull()?.fill) == NNColors.argb(NNColor.fromCss("lime")!!)) { "use: the instance inherits from the use element" }
    // chartlib-native (the chart library's LineChartGradient): a non-scaling stroke's gradient is in the user space (its
    // objectBoundingBox across the whole 200 px line, Chrome), not in the viewport's units (it was red from x 100 on)
    run {
        val bm = Bitmap.createBitmap(200, 20, Bitmap.Config.ARGB_8888)
        drawing("<svg width='200' height='20' viewBox='0 0 100 100' preserveAspectRatio='none'><linearGradient id='g'><stop offset='0' stop-color='#00f'/><stop offset='1' stop-color='#f00'/></linearGradient><path d='M0 40L100 60' fill='none' stroke='url(#g)' stroke-width='8' vector-effect='non-scaling-stroke'/></svg>", 200f, 20f).draw(Canvas(bm), 0f, 0f, 200f, 20f)
        val red = listOf(50, 150).map { android.graphics.Color.red(bm.getPixel(it, 10)) }; val blue = listOf(50, 150).map { android.graphics.Color.blue(bm.getPixel(it, 10)) }
        check(abs(red[0] - 64) < 24 && abs(blue[0] - 191) < 24 && abs(red[1] - 191) < 24 && abs(blue[1] - 64) < 24) {
            "non-scaling stroke gradient: red, blue at x 50 ${red[0]}, ${blue[0]} and at 150 ${red[1]}, ${blue[1]} (Chrome ≈ 64, 191 and 191, 64)" }
    }
    // chartlib-native (the chart library's area gradients to `lime-50/10`): SVG stops interpolate unpremultiplied (Chrome
    // 158 at x 100: (128 255 128) and, Oklab for oklch() stops, (186 231 137), both at alpha 140; MAIN's premultiplied
    // HWUI interpolation and Oklab mix kept the opaque end's color: (24 255 24), (136 211 0))
    run {
        val bm = Bitmap.createBitmap(200, 40, Bitmap.Config.ARGB_8888)
        drawing("<svg width='200' height='40'><defs><linearGradient id='a'><stop offset='0' stop-color='#00ff00'/><stop offset='1' stop-color='rgb(255 255 255 / 0.1)'/></linearGradient><linearGradient id='b'><stop offset='0' stop-color='oklch(76.8% 0.233 130.85)'/><stop offset='1' stop-color='oklch(98.6% 0.031 120.757 / 0.1)'/></linearGradient></defs><rect width='200' height='20' fill='url(#a)'/><rect y='20' width='200' height='20' fill='url(#b)'/></svg>", 200f, 40f).draw(Canvas(bm), 0f, 0f, 200f, 40f)
        fun rgba(y: Int) = bm.getPixel(100, y).let { listOf(android.graphics.Color.red(it), android.graphics.Color.green(it), android.graphics.Color.blue(it), android.graphics.Color.alpha(it)) }
        val srgb = rgba(10); val ok = rgba(30)
        fun near(x: List<Int>, y: List<Int>) = x.zip(y).all { (u, v) -> abs(u - v) <= 12 }
        check(near(srgb, listOf(128, 255, 128, 140)) && near(ok, listOf(186, 231, 137, 140))) {
            "gradient stops with alpha, unpremultiplied: x 100 $srgb, $ok (Chrome [128, 255, 128, 140], [186, 231, 137, 140])" }
    }
    // chartlib-native: a client component inside an <svg> (its island and slots) is a transparent group
    val w = shapes(drawing("""<svg fill="lime"><nn-island><nn-slot><nn-slot><rect width="10" height="10"/></nn-slot></nn-slot></nn-island></svg>""").root)
    check(w.size == 1 && solid(w.firstOrNull()?.fill) == NNColors.argb(NNColor.fromCss("lime")!!)) { "wrapper tags inside an svg: 1 inheriting shape, got ${w.size}" }
    // chartlib-native: a nested svg clips to its viewport (the UA's `svg:not(:root) { overflow: hidden }`) unless a
    // sheet's `overflow: visible` (Tailwind's `overflow-visible`: the chart library's axis labels) shows it, not only the attribute
    run {
        fun clipped(n: NNSVGNode): Int = (if (n.clips.isEmpty()) 0 else 1) + n.children.sumOf { clipped(it) }
        val v = clipped(drawing("""<svg><style>.v { overflow: visible }</style><svg class="v" width="10" height="10"><rect width="20" height="20"/></svg><svg width="10" height="10"><rect width="20" height="20"/></svg></svg>""").root)
        check(v == 1) { "nested svg overflow: a class's visible shows, the default clips: 1 clipped, got $v" }
    }
    check(NNColor.fromCss("rebeccapurple") == NNColor.fromHex("#663399")) { "named colors" }
    check(NNColor.fromCss("hsl(120 100% 25%)") == NNColor(0.0, 0.5, 0.0)) { "hsl()" }
    // wpt-svg-content: a display: contents tspan generates no box, so its own text-decoration reaches nothing (the
    // ancestor's still does: css-text-decor-3 §2; WPT text-decoration-propagation-display-contents)
    fun glyphPoints(text: String, textStyle: String = ""): FloatArray = shapes(drawing("""<svg width="300" height="40"><text y="30" style="$textStyle">$text</text></svg>""", 300f, 40f).root)
        .map { it.path.approximate(0.25f) }.fold(FloatArray(0)) { a, b -> a + b }
    fun samePoints(a: FloatArray, b: FloatArray) = a.size == b.size && a.indices.all { Math.abs(a[it] - b[it]) < 0.01f }
    val plainDeco = glyphPoints("ab <tspan>cd</tspan> ef", "text-decoration: overline")
    val contentsDeco = glyphPoints("ab <tspan style=\"text-decoration: underline; display: contents\">cd</tspan> ef", "text-decoration: overline")
    val ownDeco = glyphPoints("ab <tspan style=\"text-decoration: underline\">cd</tspan> ef", "text-decoration: overline")
    check(samePoints(contentsDeco, plainDeco) && !samePoints(ownDeco, plainDeco)) { "svg text: a display: contents tspan's underline is not drawn: ${contentsDeco.size} values, without it ${plainDeco.size}, on a box ${ownDeco.size}" }
    // wpt-svg-content: a run's bidi paragraph is its `direction` (ltr), not guessed from its text: an RLE-led run lays
    // out as Chrome does (WPT text-bidi-controls-anchors-1: "\u202BStart\u202C Anchor" reads "Start Anchor")
    val plainBidi = glyphPoints("ab cd"); val rle = glyphPoints("\u202Bab\u202C cd")
    check(plainBidi.isNotEmpty() && samePoints(rle, plainBidi)) { "svg text: an RLE-led ltr run keeps its order (${rle.size} vs ${plainBidi.size} values)" }
    // wpt-paint-svg-9: a file's own @font-face (a base64 data: URL, as drawing exports embed their font) draws its text, a
    // family list too (case 38: Ahem, every glyph 1em wide; WPT text-font-face-load-image)
    run {
        val root = NNSVGXML.parse(File(casesDir, "38-font-face.svg").readText())!!
        val file = NNSVGFile(root, null, env)
        val fonts = file.fonts(dev.nextnative.text.NNFonts(emptyMap(), null, "nn", 1f))
        val v = NNSVGBuilder(root, fonts, NNColorMatrix.identity, { file.style(it) }, { e, p, _ -> file.restyle(e, p) }).build(200f, 70f)
        val boxes = shapes(v.root).map { android.graphics.RectF().also { r -> it.path.computeBounds(r, true) } }.filter { !it.isEmpty }
        val ok = boxes.size == 2 && Math.abs(boxes[0].left - 10f) < 0.5f && Math.abs(boxes[0].right - 110f) < 0.5f && Math.abs(boxes[1].right - 90f) < 0.5f
        check(ok) { "svg @font-face: the file's own face draws its text, got $boxes" }
    }
    // wpt-paint-svg-content-10: `:target` in a referenced file matches the element the reference names (WPT
    // use-external-resource-target-pseudo-002); a file without :target rules is styled once
    run {
        val sprite = NNSVGFile(NNSVGXML.parse("""<svg><style>:target{fill:green} rect:target{stroke:blue}</style><rect id="a" width="5" height="5"/><rect id="b" width="5" height="5"/></svg>""")!!, null, env)
        fun used(href: String): List<NNSVGShape> {
            val root = NNSVGXML.parse("<svg><use href=\"$href\"/></svg>")!!
            val file = NNSVGFile(root, null, env)
            return shapes(NNSVGBuilder(root, null, NNColorMatrix.identity, { file.style(it) }, { e, p, _ -> file.restyle(e, p) },
                lookupFile = { _, _ -> sprite }).build(100f, 100f).root)
        }
        val green = NNColors.argb(NNColor.fromCss("green")!!)
        val ta = used("s.svg#a"); val tb = used("s.svg#b")
        check(solid(ta.firstOrNull()?.fill) == green && solid(ta.firstOrNull()?.stroke) == NNColors.argb(NNColor.fromCss("blue")!!) && solid(tb.firstOrNull()?.fill) == green) {
            ":target in a referenced file: the referenced element matches (#a, then #b)" }
        check(sprite.targeting("a") !== sprite && sprite.targeting("a") === sprite.targeting("a")) { ":target: one styled copy per fragment" }
        val plain = NNSVGFile(NNSVGXML.parse("""<svg><style>rect{fill:red}</style><rect id="a"/></svg>""")!!, null, env)
        check(plain.targeting("a") === plain) { ":target: a file without :target rules is styled once" }
        // wpt-paint-svg-content-11: an image's URL fragment (`<img src="stack.svg#b">`, a background's url()) is its file's
        // :target ("SVG stacks"); a data: URL's `#` is the picture's own text
        check(NNSVG.urlFragment("/stack.svg#b") == "b" && NNSVG.urlFragment("/stack.svg") == null
            && NNSVG.urlFragment("data:image/svg+xml,<svg fill='#f00'/>") == null) { "image url fragment: #b; none without one or in data:" }
        val stack = NNSVGFile(sprite.root, null, env, target = NNSVG.urlFragment("/s.svg#b"))
        val stackShapes = shapes(NNSVGBuilder(sprite.root, null, NNColorMatrix.identity, { stack.style(it) }, { e, p, _ -> stack.restyle(e, p) }).build(100f, 100f).root)
        check(stackShapes.size == 2 && solid(stackShapes[0].fill) != green && solid(stackShapes[1].fill) == green) {
            "image url fragment: the file drawn with #b as its :target" }
    }
    // wpt-paint-svg-content-10: CSS mask layers on SVG content (WPT mask-origin-3): the picture over the mask-clip box,
    // laid out against the mask-origin box (default border-box: the stroke box; fill-box; view-box)
    run {
        fun layerMask(style: String): dev.nextnative.render.NNSVGMask? {
            var found: dev.nextnative.render.NNSVGMask? = null
            fun walk(n: NNSVGNode) { n.mask?.let { found = it }; n.children.forEach { walk(it) } }
            walk(drawing("<svg width=\"200\" height=\"100\"><style>rect{mask-image:linear-gradient(black,transparent);$style}</style><rect x=\"10\" y=\"20\" width=\"30\" height=\"40\" stroke=\"black\" stroke-width=\"10\"/></svg>", 200f, 100f).root)
            return found
        }
        val stroke = layerMask(""); val fill = layerMask("mask-origin:fill-box;mask-clip:fill-box"); val view = layerMask("mask-clip:view-box")
        check(stroke?.rect == android.graphics.RectF(5f, 15f, 45f, 65f) && stroke.alpha && stroke.content.picture != null) {
            "css mask layers on svg content: the stroke box by default, got ${stroke?.rect}" }
        check(fill?.rect == android.graphics.RectF(10f, 20f, 40f, 60f)) { "css mask layers: mask-clip fill-box, got ${fill?.rect}" }
        check(view?.rect == android.graphics.RectF(0f, 0f, 200f, 100f)) { "css mask layers: mask-clip view-box, got ${view?.rect}" }
        val b = fill?.content?.picture
        if (b != null) {
            val top = android.graphics.Color.alpha(b.getPixel(b.width / 2, 0)); val bottom = android.graphics.Color.alpha(b.getPixel(b.width / 2, b.height - 1))
            check(top > 240 && bottom < 15) { "css mask layers: the gradient's alpha top $top, bottom $bottom" }
        } else check(false) { "css mask layers: no picture" }
    }
    val size = NNSVG.intrinsicSize(NNSVGXML.parse("""<svg viewBox="0 0 20 10"/>""")!!, 400f)
    check(size[0] == 400f && size[1] == 200f) { "a viewBox alone fills the available width, got ${size.toList()}" }
    val none = NNSVG.intrinsicSize(NNSVGXML.parse("<svg/>")!!, 400f)
    check(none[0] == 300f && none[1] == 150f) { "300 × 150 without size" }
    secChecks()
    if (args.contains("--layout")) { layoutChecks(); referenceChecks(); rootVarChecks(); themeVarChecks() }
    println(if (failures == 0) "SVG (Kotlin): all checks passed (${files.size} files drawn)" else "SVG (Kotlin): $failures failures")
    System.exit(if (failures == 0) 0 else 1)
}

/** app_process has no zygote and the shell may not read the system's font configuration: no system font map,
 *  Typeface.DEFAULT is null and Typeface.create throws. The harness makes Roboto (the system's sans-serif) the default
 *  typeface through Typeface's hidden natives (a typeface with no fallback, set as the default: Typeface.create(null…)
 *  falls back to it; DEFAULT stays null, only the zygote may set it). */
private fun defaultTypeface() {
    try {
        android.graphics.Typeface.create(android.graphics.Typeface.DEFAULT, 400, false)
        return // a zygote-initialized process
    } catch (e: Throwable) { }
    try {
        val tf = android.graphics.Typeface::class.java
        val font = android.graphics.fonts.Font.Builder(File("/system/fonts/Roboto-Regular.ttf")).build()
        val family = android.graphics.fonts.FontFamily.Builder(font).build()
        val familyPtr = family.javaClass.getDeclaredMethod("getNativePtr").apply { isAccessible = true }.invoke(family) as Long
        val ni = tf.getDeclaredMethod("nativeCreateFromArray", LongArray::class.java, Long::class.javaPrimitiveType, Int::class.javaPrimitiveType, Int::class.javaPrimitiveType)
            .apply { isAccessible = true }.invoke(null, longArrayOf(familyPtr), 0L, -1, -1) as Long
        val ctor = tf.declaredConstructors.first { it.parameterTypes.firstOrNull() == Long::class.javaPrimitiveType }.apply { isAccessible = true }
        val roboto = (if (ctor.parameterTypes.size == 1) ctor.newInstance(ni) else ctor.newInstance(ni, null)) as android.graphics.Typeface
        tf.getDeclaredMethod("setDefault", tf).apply { isAccessible = true }.invoke(null, roboto)
    } catch (e: Throwable) { println("fonts: ${e.cause ?: e}") }
}

/** The layout rules of DOM/NNSVG's svgs, the twin of the svg checks in ios/Tests/DOM/main.swift (needs libnn.so: Yoga): an
 *  svg is sized like a replaced element (P6) — not stretched by `display: block`, 300 × 150 without a size, its width
 *  from a definite height and the viewBox's ratio — absolute units in attributes, and a box with a transform is the
 *  containing block of its absolute descendants. */
private fun layoutChecks() {
    dev.nextnative.layout.NNYogaNative.load(3f)
    val table = dev.nextnative.style.NNStyleTable("""
{"v": 1, "rem": 16, "inherited": ["color", "fill", "stroke", "colorInterpolationFilters"],
 "tags": {"*": [[0, "", {"boxSizing": "border-box", "margin": 0, "padding": 0}]], "html": [[1, "", {"display": "block"}]],
   "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]], "span": [[1, "", {"display": "inline"}]],
   "svg": [[1, "", {"display": "block", "overflow": "hidden"}]]},
 "classes": {"cell": [[10, "", {"width": 190, "height": 150, "position": "relative"}]], "h-8": [[11, "", {"height": 32}]],
   "w-auto": [[12, "", {"width": "auto"}]], "shifted": [[13, "", {"width": 70, "height": 100, "translate": {"${'$'}css": "0 0px"}}]],
   "label": [[14, "", {"position": "absolute", "left": 0, "top": 10, "width": "100%", "height": 10}]]}}
""".toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), env)
    fun el(tag: String, cls: String = "", props: Map<String, dev.nextnative.model.NNValue> = emptyMap(), children: List<dev.nextnative.dom.NNElement> = emptyList()): dev.nextnative.dom.NNElement {
        val e = doc.createElement(tag, if (cls.isEmpty()) props else props + ("className" to dev.nextnative.model.NNValue.Str(cls)))
        for (c in children) doc.append(c, e)
        return e
    }
    fun str(v: String) = dev.nextnative.model.NNValue.Str(v)
    val bare = el("svg", "", emptyMap(), listOf(el("rect", "", mapOf("width" to str("50%"), "height" to str("50%"), "fill" to str("salmon")))))
    val cm = el("svg", "", mapOf("width" to str("4cm"), "height" to str("3cm")))
    val logo = el("svg", "h-8 w-auto", mapOf("viewBox" to str("0 0 100 24"), "width" to dev.nextnative.model.NNValue.Number(100.0),
        "height" to dev.nextnative.model.NNValue.Number(24.0)))
    val label = el("div", "label")
    val column = el("div", "shifted", emptyMap(), listOf(label))
    // filter properties as React writes them on a document svg: presentation attributes of filter elements, a style object
    val fx = el("svg", "", mapOf("width" to dev.nextnative.model.NNValue.Number(20.0), "height" to dev.nextnative.model.NNValue.Number(20.0)), listOf(
        el("defs", "", emptyMap(), listOf(el("filter", "", mapOf("id" to str("fx"), "colorInterpolationFilters" to str("sRGB")), listOf(
            el("feFlood", "", mapOf("floodOpacity" to dev.nextnative.model.NNValue.Number(0.5),
                "style" to dev.nextnative.model.NNValue.Obj(mapOf("floodColor" to str("#2563eb"))))))))),
        el("rect", "", mapOf("width" to dev.nextnative.model.NNValue.Number(10.0), "height" to dev.nextnative.model.NNValue.Number(10.0), "filter" to str("url(#fx)")))))
    doc.setRoot(el("html", "", emptyMap(), listOf(el("body", "", emptyMap(), listOf(el("div", "cell", emptyMap(), listOf(bare)),
        el("div", "cell", emptyMap(), listOf(cm)), el("div", "cell", emptyMap(), listOf(logo)), el("div", "cell", emptyMap(), listOf(column)),
        el("div", "cell", emptyMap(), listOf(fx)))))))
    doc.flush()
    fun f(e: dev.nextnative.dom.NNElement) = e.box?.layoutFrame?.toList() ?: emptyList()
    check(f(bare).drop(2) == listOf(300f, 150f)) { "an svg without a size is 300 × 150 (not stretched or squeezed): ${f(bare)}" }
    check(Math.abs(f(cm)[2] - 151.18f) < 0.5f && Math.abs(f(cm)[3] - 113.39f) < 0.5f) { "width=4cm height=3cm: ${f(cm)}" }
    check(Math.abs(f(logo)[2] - 133.33f) < 0.5f && f(logo)[3] == 32f) { "h-8 w-auto: the width from the height and viewBox: ${f(logo)}" }
    check(Math.abs(f(label)[2] - 70f) < 0.5f && Math.abs(f(label)[1] - 10f) < 0.5f) { "a translated box is the containing block of an absolute child: ${f(label)}" }
    val v = dev.nextnative.dom.NNInlineSVG.drawing(doc, bare.box!!, 300f, 150f)
    val shape = v?.root?.children?.firstOrNull()?.shape
    val r = android.graphics.RectF().also { b -> shape?.path?.computeBounds(b, true) }
    check(r == android.graphics.RectF(0f, 0f, 150f, 75f)) { "rect 50% × 50% of a 300 × 150 viewport: $r" }
    fun fxPrimitives(n: NNSVGNode): List<NNSVGFilterPrimitive> = n.filters.flatMap { it.primitives } + n.children.flatMap { fxPrimitives(it) }
    val fxp = fxPrimitives(dev.nextnative.dom.NNInlineSVG.builder(fx, doc, NNColorMatrix.identity).build(20f, 20f).root)
    check(fxp.size == 1 && fxp[0].color == NNColor.fromCss("#2563eb")!!.copy(a = 0.5) && !fxp[0].linear) {
        "document svg: feFlood's floodOpacity and style floodColor, filter's colorInterpolationFilters: ${fxp.map { it.color to it.linear }}"
    }
}

/** The svg review's must-fixes, the twin of the last checks of ios/Tests/DOM/main.swift (needs libnn.so): var() in
 *  presentation attributes and in an inline style reads an ancestor's custom property; an svg drawing another svg's
 *  gradient or sprite symbol takes a new signature (the raster cache's key, the redraw) when React or the theme changes
 *  it; a tap on a shape targets the shape (its onClick, :hover) and the empty area the svg; SVG properties are allocated
 *  for SVG elements only. */
private fun referenceChecks() {
    val table = dev.nextnative.style.NNStyleTable("""
{"v": 1, "rem": 16, "inherited": ["color", "fill", "stroke", "fillOpacity", "strokeWidth", "strokeOpacity", "pointerEvents"],
 "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
   "svg": [[1, "", {"display": "block", "overflow": "hidden"}]], "stop": [[2, "", {"stopColor": {"${'$'}css": "var(--stop)"}}]]},
 "classes": {"hover-red": [[10, "hover", {"fill": "#ff0000"}]], "chart": [[11, "", {}]]}}
""".toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), env)
    fun str(v: String) = dev.nextnative.model.NNValue.Str(v)
    fun num(v: Double) = dev.nextnative.model.NNValue.Number(v)
    fun obj(vararg kv: Pair<String, dev.nextnative.model.NNValue>) = dev.nextnative.model.NNValue.Obj(mapOf(*kv))
    fun el(tag: String, props: Map<String, dev.nextnative.model.NNValue> = emptyMap(), children: List<dev.nextnative.dom.NNElement> = emptyList()): dev.nextnative.dom.NNElement {
        val e = doc.createElement(tag, props)
        for (c in children) doc.append(c, e)
        return e
    }
    val varRect = el("rect", mapOf("width" to num(10.0), "height" to num(10.0), "fill" to str("var(--c)"), "stroke" to str("var(--s, #0000ff)")))
    val inlineVarRect = el("rect", mapOf("width" to num(10.0), "height" to num(10.0), "style" to obj("fill" to str("var(--c)"))))
    val stop = el("stop", mapOf("offset" to num(0.0)))
    val defs = el("svg", mapOf("width" to num(0.0), "height" to num(0.0)), listOf(el("defs", emptyMap(), listOf(el("linearGradient", mapOf("id" to str("g")), listOf(stop))))))
    val gradientUser = el("svg", mapOf("viewBox" to str("0 0 10 10"), "width" to num(40.0), "height" to num(40.0)),
        listOf(el("rect", mapOf("width" to num(10.0), "height" to num(10.0), "fill" to str("url(#g)")))))
    val symbolPath = el("path", mapOf("d" to str("M0 0h10v10z")))
    val sprite = el("svg", mapOf("width" to num(0.0), "height" to num(0.0)), listOf(el("symbol", mapOf("id" to str("icon"), "viewBox" to str("0 0 10 10")), listOf(symbolPath))))
    val spriteUser = el("svg", mapOf("width" to num(40.0), "height" to num(40.0)), listOf(el("use", mapOf("href" to str("#icon")))))
    val hitRect = el("rect", mapOf("x" to num(0.0), "y" to num(0.0), "width" to num(50.0), "height" to num(100.0), "className" to str("hover-red"), "fill" to str("#00ff00")))
    val hitSVG = el("svg", mapOf("viewBox" to str("0 0 100 100"), "width" to num(100.0), "height" to num(100.0)), listOf(hitRect))
    val lateUser = el("svg", mapOf("viewBox" to str("0 0 10 10"), "width" to num(40.0), "height" to num(40.0)),
        listOf(el("rect", mapOf("width" to num(10.0), "height" to num(10.0), "fill" to str("url(#late)")))))
    val body = el("body", mapOf("style" to obj("--stop" to str("#00ff00"))), listOf(el("div", mapOf("style" to obj("--c" to str("#ff0000"))),
        listOf(el("svg", emptyMap(), listOf(varRect, inlineVarRect)))), defs, gradientUser, sprite, spriteUser, hitSVG, lateUser))
    doc.setRoot(el("html", emptyMap(), listOf(body)))
    doc.flush()
    val red = dev.nextnative.style.NNStyleValue.Color(NNColor(1.0, 0.0, 0.0))
    check(varRect.style?.get(NNProp.fill) == red && varRect.style?.get(NNProp.stroke) == dev.nextnative.style.NNStyleValue.Color(NNColor(0.0, 0.0, 1.0))) {
        "fill=\"var(--c)\" with --c on an ancestor, stroke with a fallback: ${varRect.style?.get(NNProp.fill)}, ${varRect.style?.get(NNProp.stroke)}" }
    check(inlineVarRect.style?.get(NNProp.fill) == red) { "style={{ fill: \"var(--c)\" }}: ${inlineVarRect.style?.get(NNProp.fill)}" }
    check(body.style?.svg == null && varRect.style?.svg != null) { "SVG properties allocated for SVG elements only" }
    check(stop.style?.get(NNProp.stopColor) == dev.nextnative.style.NNStyleValue.Color(NNColor(0.0, 1.0, 0.0))) { "stop-color from a var: ${stop.style?.get(NNProp.stopColor)}" }
    fun signature(e: dev.nextnative.dom.NNElement) = dev.nextnative.dom.NNInlineSVG.signature(e, NNColorMatrix.identity) { doc.svgElement(it) }
    val gradientBefore = signature(gradientUser)
    val spriteBefore = signature(spriteUser)
    check(gradientUser.box?.svgSignature == gradientBefore && spriteUser.box?.svgSignature == spriteBefore) { "the boxes' signatures cover the references" }
    doc.setProps(body, mapOf("style" to obj("--stop" to str("#0000ff")))) // a theme change of the shared defs
    doc.setProps(symbolPath, mapOf("d" to str("M0 0h5v5z"))) // React changes the sprite
    doc.flush()
    check(signature(gradientUser) != gradientBefore && gradientUser.box?.svgSignature == signature(gradientUser)) {
        "a gradient's stop changed in another svg: the user's signature (raster key) changes and its box took it" }
    check(signature(spriteUser) != spriteBefore && spriteUser.box?.svgSignature == signature(spriteUser)) {
        "a sprite symbol's path changed: the user's signature changes and its box took it" }
    val lateBefore = signature(lateUser)
    val lateDefs = el("div", emptyMap(), listOf(el("svg", mapOf("width" to num(0.0), "height" to num(0.0)), listOf(el("linearGradient",
        mapOf("id" to str("late")), listOf(el("stop", mapOf("offset" to num(0.0), "stopColor" to str("#ff0000")))))))))
    doc.append(lateDefs, body) // defs mounted later, in a wrapper
    doc.flush()
    check(signature(lateUser) != lateBefore && lateUser.box?.svgSignature == signature(lateUser)) {
        "a gradient mounted after its user (inside a wrapper div): the user takes the new signature" }
    doc.remove(lateDefs) // and unmounted again
    doc.flush()
    check(lateUser.box?.svgSignature == lateBefore) { "the wrapper with the gradient removed: the user redraws without it" }
    val box = hitSVG.box!!
    check(doc.elementAt(box, 20f * 3, 50f * 3) === hitRect) { "a tap on a rect targets the rect: ${doc.elementAt(box, 60f, 150f)?.tag}" }
    check(doc.elementAt(box, 80f * 3, 50f * 3) === hitSVG) { "a tap beside it targets the svg: ${doc.elementAt(box, 240f, 150f)?.tag}" }
    doc.setPressed(hitRect, true)
    check(hitRect.style?.get(NNProp.fill) == red) { "hover:fill-* on the pressed rect: ${hitRect.style?.get(NNProp.fill)}" }
    doc.setPressed(hitRect, false)
    println("layout and reference checks ran (var() from ancestors, references between svgs, hit testing)")
}

/** The svg integration review's must-fixes, the twin of the root var checks of
 *  ios/Tests/DOM/main.swift (needs libnn.so):
 *  var() naming a :root custom property in a presentation attribute (fill, stroke, stop-color, `hsl(var(--chart-1))`) or
 *  in a color or SVG inline style takes :root's light or dark value, an ancestor's override still winning (the cascade);
 *  pointerEvents as a presentation attribute. */
private fun rootVarChecks() {
    val table = dev.nextnative.style.NNStyleTable("""
{"v": 1, "rem": 16, "inherited": ["color", "fill", "stroke", "pointerEvents"],
 "vars": {"light": {"--brand": "#2563eb", "--stopA": "#e11d48", "--chart-1": "12 76% 61%", "--c2": "#2563eb", "--w": 4, "--p3": {"p3": [0.2, 0.6, 0.9, 1]}},
          "dark": {"--brand": "#f59e0b", "--stopA": "#22c55e", "--chart-1": "220 70% 50%"}},
 "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
   "svg": [[1, "", {"display": "block", "overflow": "hidden"}]]}}
""".toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), env)
    fun str(v: String) = dev.nextnative.model.NNValue.Str(v)
    fun num(v: Double) = dev.nextnative.model.NNValue.Number(v)
    fun obj(vararg kv: Pair<String, dev.nextnative.model.NNValue>) = dev.nextnative.model.NNValue.Obj(mapOf(*kv))
    fun el(tag: String, props: Map<String, dev.nextnative.model.NNValue> = emptyMap(), children: List<dev.nextnative.dom.NNElement> = emptyList()): dev.nextnative.dom.NNElement {
        val e = doc.createElement(tag, props)
        for (c in children) doc.append(c, e)
        return e
    }
    fun rect(vararg props: Pair<String, dev.nextnative.model.NNValue>) = el("rect", mapOf("width" to num(10.0), "height" to num(10.0)) + mapOf(*props))
    val rootFill = rect("fill" to str("var(--brand)"))
    val rootStroke = rect("fill" to str("none"), "stroke" to str("var(--brand)"), "strokeWidth" to str("var(--w)"))
    val rootStop = el("stop", mapOf("offset" to num(0.0), "stopColor" to str("var(--stopA)")))
    val rootHSL = rect("fill" to str("hsl(var(--chart-1))"))
    val rootInline = rect("style" to obj("fill" to str("var(--c2)")))
    val rootFallback = rect("fill" to str("var(--missing, #00ff00)"))
    val rootP3 = rect("fill" to str("var(--p3)"))
    val overriddenFill = rect("fill" to str("var(--brand)"))
    val overriddenInline = rect("style" to obj("fill" to str("var(--c2)")))
    val overriddenText = el("div", mapOf("style" to obj("color" to str("var(--c2)"))))
    val underRect = rect("width" to num(100.0), "height" to num(100.0), "fill" to str("#cccccc"))
    val peLabel = rect("width" to num(50.0), "height" to num(100.0), "fill" to str("#ff0000"), "pointerEvents" to str("none"))
    val groupedRect = rect("y" to num(50.0), "width" to num(50.0), "height" to num(50.0), "fill" to str("#ff0000"))
    val overlay = rect("x" to num(50.0), "width" to num(50.0), "height" to num(100.0), "fill" to str("none"), "pointerEvents" to str("all"))
    val peSVG = el("svg", mapOf("viewBox" to str("0 0 100 100"), "width" to num(100.0), "height" to num(100.0)),
        listOf(underRect, peLabel, el("g", mapOf("pointer-events" to str("none")), listOf(groupedRect)), overlay))
    val peEmpty = el("svg", mapOf("viewBox" to str("0 0 100 100"), "width" to num(100.0), "height" to num(100.0)),
        listOf(rect("width" to num(100.0), "height" to num(100.0), "fill" to str("#cccccc"), "pointerEvents" to str("none"))))
    doc.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(
        el("svg", emptyMap(), listOf(rootFill, rootStroke, el("linearGradient", mapOf("id" to str("rg")), listOf(rootStop)), rootHSL, rootInline, rootFallback, rootP3)),
        el("div", mapOf("style" to obj("--brand" to str("#ff0000"), "--c2" to str("#ff0000"))),
            listOf(el("svg", emptyMap(), listOf(overriddenFill, overriddenInline)), overriddenText)),
        peSVG, peEmpty)))))
    doc.flush()
    fun rgb(hex: String) = dev.nextnative.style.NNStyleValue.Color(NNColor.fromHex(hex)!!)
    fun checks(scheme: String, brand: String, stop: String, hsl: NNColor) {
        check(rootFill.style?.get(NNProp.fill) == rgb(brand)) { "$scheme: fill=\"var(--brand)\" from :root: ${rootFill.style?.get(NNProp.fill)}" }
        check(rootStroke.style?.get(NNProp.stroke) == rgb(brand) && rootStroke.style?.get(NNProp.strokeWidth)?.number == 4.0) {
            "$scheme: stroke and stroke-width from :root: ${rootStroke.style?.get(NNProp.stroke)}, ${rootStroke.style?.get(NNProp.strokeWidth)}" }
        check(rootStop.style?.get(NNProp.stopColor) == rgb(stop)) { "$scheme: stop-color from :root: ${rootStop.style?.get(NNProp.stopColor)}" }
        val c = rootHSL.style?.get(NNProp.fill)?.color
        check(c != null && Math.abs(c.r - hsl.r) + Math.abs(c.g - hsl.g) + Math.abs(c.b - hsl.b) < 0.01) { "$scheme: fill=\"hsl(var(--chart-1))\": ${rootHSL.style?.get(NNProp.fill)}" }
        check(rootInline.style?.get(NNProp.fill) == rgb("#2563eb")) { "$scheme: style={{ fill: \"var(--c2)\" }} from :root: ${rootInline.style?.get(NNProp.fill)}" }
        check(rootFallback.style?.get(NNProp.fill) == rgb("#00ff00")) { "$scheme: a var :root lacks takes its fallback: ${rootFallback.style?.get(NNProp.fill)}" }
        check(rootP3.style?.get(NNProp.fill) == dev.nextnative.style.NNStyleValue.Color(NNColor(0.2, 0.6, 0.9, 1.0, true))) {
            "$scheme: a wide-gamut :root color (oklch → p3): ${rootP3.style?.get(NNProp.fill)}" }
        for ((e, what) in listOf(overriddenFill to "fill=\"var(--brand)\"", overriddenInline to "style={{ fill: \"var(--c2)\" }}")) {
            check(e.style?.get(NNProp.fill) == rgb("#ff0000")) { "$scheme: $what under an ancestor that sets it: the ancestor's, not :root's: ${e.style?.get(NNProp.fill)}" }
        }
        check(overriddenText.style?.get(NNProp.color) == rgb("#ff0000")) { "$scheme: style={{ color: \"var(--c2)\" }} under an override: ${overriddenText.style?.get(NNProp.color)}" }
    }
    checks("light", "#2563eb", "#e11d48", NNColor.fromCss("hsl(12 76% 61%)")!!)
    doc.env = NNStyleEnv(dark = true, width = 402.0, height = 874.0) // the appearance switched live
    doc.flush()
    checks("dark", "#f59e0b", "#22c55e", NNColor.fromCss("hsl(220 70% 50%)")!!)
    val box = peSVG.box!!
    fun hit(x: Float, y: Float) = doc.elementAt(box, x * 3, y * 3)
    check(hit(20f, 20f) === underRect) { "pointerEvents=\"none\" on a label over a rect: the rect: ${hit(20f, 20f)?.tag}" }
    check(hit(20f, 80f) === underRect) { "pointer-events=\"none\" on a group: its shapes inherit it: ${hit(20f, 80f)?.tag}" }
    check(hit(80f, 50f) === overlay) { "fill=\"none\" pointerEvents=\"all\": the overlay: ${hit(80f, 50f)?.tag}" }
    check(doc.elementAt(peEmpty.box!!, 150f, 150f) === peEmpty) { "a shape with pointerEvents=\"none\" alone: the svg: ${doc.elementAt(peEmpty.box!!, 150f, 150f)?.tag}" }
    println("root var checks ran (:root vars in presentation attributes and inline styles, light and dark; pointerEvents)")
}

/** dark-vars, the twin of the class/attribute theme checks of ios/Tests/DOM/main.swift (needs
 *  libnn.so): dark mode themed on <html> (shadcn v4 + next-themes: `.dark { --x: oklch(…) }`, or `[data-theme=dark]`),
 *  switched live. The tables are what the converter emits: the theme block is the dark vars only (`.dark` has no entry:
 *  as one, its lightningcss text reached elements ahead of them and drew black), classes' custom properties per scheme
 *  (oklch text). SVG attributes, a stop, `hsl(var())`, HTML inline colors, an inline custom property on a chart container
 *  with its legend swatch (shadcn's ChartLegend: `backgroundColor: item.color`) and a class's custom property take the
 *  scheme <html> carries; lab()/lch()/oklch() text reads as colors. */
private fun themeVarChecks() {
    // the third table is what the converter emitted before (the review's case): a `.dark` entry with lightningcss's lab()
    // text, readable now
    val legacyDark = """[[179, "", {"--border": "lab(36.2 0 0 / 1)", "--chart-2": "lab(66.9756 -58.27 19.5419 / 1)", "--chart-3": "lab(72.7183 31.8672 97.9407 / 1)", "--chart-1": "220 70% 50%"}]]"""
    for ((attribute, legacy) in listOf("class" to false, "data-theme" to false, "class" to true)) {
        val table = dev.nextnative.style.NNStyleTable("""
{"v": 1, "rem": 16, "inherited": ["color", "fill", "stroke"], "local": [], "darkRoot": ["$attribute", "dark"],
 "vars": {"light": {"--border": "#cecece", "--chart-2": {"p3": [0.2071, 0.5796, 0.5367, 1]}, "--chart-3": "#104e64", "--chart-1": "12 76% 61%"},
          "dark": {"--border": "#555555", "--chart-2": {"p3": [0.2671, 0.7268, 0.5084, 1]}, "--chart-3": {"p3": [0.9399, 0.6206, 0.0585, 1]}, "--chart-1": "220 70% 50%"}},
 "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
   "svg": [[1, "", {"display": "block", "overflow": "hidden"}]]},
 "classes": {"dark": ${if (legacy) legacyDark else "[]"}, "bg-border": [[180, "light", {"backgroundColor": "#cecece"}], [180, "dark", {"backgroundColor": "#555555"}]],
   "chart-a": [[181, "light", {"--color-a": "oklch(0.398 0.07 227.392 / 1)"}], [181, "dark", {"--color-a": "oklch(0.769 0.188 70.08 / 1)"}]]}}
""".toByteArray())
        val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), env)
        fun str(v: String) = dev.nextnative.model.NNValue.Str(v)
        fun num(v: Double) = dev.nextnative.model.NNValue.Number(v)
        fun obj(vararg kv: Pair<String, dev.nextnative.model.NNValue>) = dev.nextnative.model.NNValue.Obj(mapOf(*kv))
        fun el(tag: String, props: Map<String, dev.nextnative.model.NNValue> = emptyMap(), children: List<dev.nextnative.dom.NNElement> = emptyList()): dev.nextnative.dom.NNElement {
            val e = doc.createElement(tag, props)
            for (c in children) doc.append(c, e)
            return e
        }
        fun rect(vararg props: Pair<String, dev.nextnative.model.NNValue>) = el("rect", mapOf("width" to num(10.0), "height" to num(10.0)) + mapOf(*props))
        val fill = rect("fill" to str("var(--border)"))
        val stroke = rect("fill" to str("none"), "stroke" to str("var(--chart-3)"))
        val stop = el("stop", mapOf("offset" to num(0.0), "stopColor" to str("var(--chart-3)")))
        val hsl = rect("fill" to str("hsl(var(--chart-1))"))
        val bg = el("div", mapOf("style" to obj("backgroundColor" to str("var(--border)"))))
        val currentRect = rect("fill" to str("currentColor"))
        val colored = el("div", mapOf("style" to obj("color" to str("var(--border)"))), listOf(el("svg", emptyMap(), listOf(currentRect))))
        val classBg = el("div", mapOf("className" to str("bg-border")))
        val series = rect("fill" to str("var(--color-desktop)"))
        val swatch = el("div", mapOf("style" to obj("backgroundColor" to str("var(--color-desktop)"))))
        val chart = el("div", mapOf("data-chart" to str("c1"), "style" to obj("--color-desktop" to str("var(--chart-2)"))), listOf(el("svg", emptyMap(), listOf(series)), swatch))
        val classVar = rect("fill" to str("var(--color-a)"))
        val labText = el("div", mapOf("style" to obj("backgroundColor" to str("lab(36.2% 0 0)"), "color" to str("lch(72.7183% 102.9946 71.9765)"))))
        val oklchFill = rect("fill" to str("oklch(0.45 0 0)"))
        doc.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(
            el("svg", emptyMap(), listOf(fill, stroke, el("linearGradient", mapOf("id" to str("g")), listOf(stop)), hsl, oklchFill)),
            bg, colored, classBg, chart, el("div", mapOf("className" to str("chart-a")), listOf(el("svg", emptyMap(), listOf(classVar)))), labText)))))
        doc.flush()
        fun near(v: dev.nextnative.style.NNStyleValue?, c: NNColor): Boolean {
            val x = v?.color ?: return false
            return Math.abs(x.r - c.r) < 0.004 && Math.abs(x.g - c.g) < 0.004 && Math.abs(x.b - c.b) < 0.004 && Math.abs(x.a - c.a) < 0.004 && x.displayP3 == c.displayP3
        }
        fun themeChecks(scheme: String, border: String, chart2: NNColor, chart3: NNColor, hslColor: NNColor) {
            val b = NNColor.fromHex(border)!!
            val t = "$attribute${if (legacy) " (legacy .dark entry)" else ""} $scheme"
            check(near(fill.style?.get(NNProp.fill), b)) { "$t: fill=\"var(--border)\": ${fill.style?.get(NNProp.fill)}" }
            check(near(stroke.style?.get(NNProp.stroke), chart3)) { "$t: stroke=\"var(--chart-3)\": ${stroke.style?.get(NNProp.stroke)}" }
            check(near(stop.style?.get(NNProp.stopColor), chart3)) { "$t: stopColor=\"var(--chart-3)\": ${stop.style?.get(NNProp.stopColor)}" }
            check(near(hsl.style?.get(NNProp.fill), hslColor)) { "$t: fill=\"hsl(var(--chart-1))\": ${hsl.style?.get(NNProp.fill)}" }
            check(near(bg.style?.get(NNProp.backgroundColor), b)) { "$t: style={{ backgroundColor: \"var(--border)\" }}: ${bg.style?.get(NNProp.backgroundColor)}" }
            check(near(colored.style?.get(NNProp.color), b) && currentRect.style?.get(NNProp.fill) == dev.nextnative.style.NNStyleValue.Keyword("currentColor")) {
                "$t: style={{ color: \"var(--border)\" }} (read by currentColor): ${colored.style?.get(NNProp.color)}" }
            check(near(classBg.style?.get(NNProp.backgroundColor), b)) { "$t: class bg-border: ${classBg.style?.get(NNProp.backgroundColor)}" }
            check(near(series.style?.get(NNProp.fill), chart2)) { "$t: a chart series' fill=\"var(--color-desktop)\" (the container's inline var(--chart-2)): ${series.style?.get(NNProp.fill)}" }
            check(near(swatch.style?.get(NNProp.backgroundColor), chart2)) { "$t: the legend swatch's backgroundColor: item.color: ${swatch.style?.get(NNProp.backgroundColor)}" }
            check(near(classVar.style?.get(NNProp.fill), chart3)) { "$t: a class's custom property reading a theme var: ${classVar.style?.get(NNProp.fill)}" }
        }
        val light2 = NNColor(0.2071, 0.5796, 0.5367, 1.0, true)
        val dark2 = NNColor(0.2671, 0.7268, 0.5084, 1.0, true)
        val dark3 = NNColor(0.9399, 0.6206, 0.0585, 1.0, true)
        themeChecks("light", "#cecece", light2, NNColor.fromHex("#104e64")!!, NNColor.fromCss("hsl(12 76% 61%)")!!)
        // lab() and lch() as CSS text (Next lowers oklch to them under @supports), oklch(): converted like the compiler does
        check(near(labText.style?.get(NNProp.backgroundColor), NNColor.fromHex("#555555")!!) && near(oklchFill.style?.get(NNProp.fill), NNColor.fromHex("#555555")!!)) {
            "$attribute: lab(36.2% 0 0) and oklch(0.45 0 0) are #555555: ${labText.style?.get(NNProp.backgroundColor)}, ${oklchFill.style?.get(NNProp.fill)}" }
        check(near(labText.style?.get(NNProp.color), dark3)) { "$attribute: lch(72.7183% 102.9946 71.9765) is the p3 color of oklch(0.769 0.188 70.08): ${labText.style?.get(NNProp.color)}" }
        dev.nextnative.dom.NNDocument.setRootTheme(attribute, "dark") // next-themes' toggle
        doc.flush()
        check(doc.env.dark) { "$attribute: <html> carries the dark theme" }
        themeChecks("dark", "#555555", dark2, dark3, NNColor.fromCss("hsl(220 70% 50%)")!!)
        dev.nextnative.dom.NNDocument.setRootTheme(attribute, "light")
        doc.flush()
        themeChecks("light again", "#cecece", light2, NNColor.fromHex("#104e64")!!, NNColor.fromCss("hsl(12 76% 61%)")!!)
        dev.nextnative.dom.NNDocument.setRootTheme(attribute, "")
    }
    println("theme var checks ran (class and data-theme themes on <html>, switched live; lab()/lch()/oklch() text)")
    scriptVarChecks()
    rootSchemeChecks()
    pageSchemeChecks()
    formValidityChecks()
    requiredStandInChecks()
    validityFlagChecks()
}

/** form-validity-focus, the twin of ios/Tests/DOM/main.swift's block: setCustomValidity's message comes before the
 *  built-in one (validationMessage, `:invalid`, the form's), "" clears it; a submit button's custom error makes the form
 *  invalid, a submit input's does not (Chrome bars it); the form's validation fires `invalid` (not bubbling) at every
 *  invalid candidate in tree order, offered to its ancestors with one serial (islands run the path); a number field's typed bad input submits "" (Chrome's value). */
private fun formValidityChecks() {
    val table = dev.nextnative.style.NNStyleTable(("{\"v\": 1, \"rem\": 16, \"inherited\": [], \"tags\": {\"html\": [[1, \"\", {\"display\": \"block\"}]]," +
        "\"body\": [[1, \"\", {\"display\": \"block\"}]], \"form\": [[1, \"\", {\"display\": \"block\"}]], \"input\": [[1, \"\", {\"display\": \"none\"}]]," +
        "\"button\": [[1, \"\", {\"display\": \"none\"}]]}, \"classes\": {\"iv\": [[11, \"invalid\", {\"opacity\": 0.3}], [12, \"valid\", {\"opacity\": 0.6}]]}}").toByteArray())
    // fields not displayed: the host JVM has no typefaces to measure their text with (validity does not need a box)
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), dev.nextnative.style.NNStyleEnv(false, 402.0, 874.0))
    // events at their target; `reached`: the ancestors an invalid is offered to (one serial, the field as $nnTarget)
    val events = ArrayList<String>()
    val reached = HashSet<String>()
    doc.delegate = object : dev.nextnative.dom.NNDocumentDelegate {
        override fun dispatch(document: dev.nextnative.dom.NNDocument, event: String, element: dev.nextnative.dom.NNElement, payload: Map<String, Any?>): Int {
            val atTarget = (payload["\$nnTarget"] as? Number)?.toInt() == element.id
            if ((event == "invalid" || event == "submit") && atTarget) events += "$event:${element.props["name"]?.string ?: element.tag}"
            if (event == "invalid" && !atTarget) reached += "${element.tag}:${payload["\$nnEvent"] != null}"
            return 0
        }
    }
    val str = { v: String -> dev.nextnative.model.NNValue.Str(v) }
    fun el(tag: String, props: Map<String, dev.nextnative.model.NNValue> = emptyMap(), kids: List<dev.nextnative.dom.NNElement> = emptyList()) =
        doc.createElement(tag, props).also { e -> kids.forEach { doc.append(it, e) } }
    val t = el("input", mapOf("name" to str("t"), "className" to str("iv"), "defaultValue" to str("ada")))
    val r = el("input", mapOf("name" to str("r"), "required" to dev.nextnative.model.NNValue.Bool(true)))
    val n = el("input", mapOf("name" to str("n"), "type" to str("number")))
    val sub = el("input", mapOf("name" to str("si"), "type" to str("submit")))
    val btn = el("button", mapOf("name" to str("b")))
    val form = el("form", mapOf("className" to str("iv")), listOf(t, r, n, sub, btn))
    doc.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(form)))))
    doc.flush()
    val forms = dev.nextnative.forms.NNForms
    fun msg(x: dev.nextnative.dom.NNElement) = forms.validationMessage(x, form, doc) ?: "-"
    val before = "${msg(t)} ${t.state.contains(dev.nextnative.style.NNElementState.valid)}"
    t.customValidity = "Pick another name"; forms.statesMayChange(t, doc); doc.flush()
    val custom = "${msg(t)} ${t.state.contains(dev.nextnative.style.NNElementState.invalid)} ${t.style?.get(NNProp.opacity)?.number} form:${form.state.contains(dev.nextnative.style.NNElementState.invalid)}"
    r.customValidity = "R custom"
    val rFirst = msg(r)
    sub.customValidity = "S"; btn.customValidity = "B"
    val barred = "${msg(sub)} ${msg(btn)}"
    val valid = forms.validate(form, false, doc)
    val validateEvents = events.joinToString(",")
    t.customValidity = null; r.customValidity = null; btn.customValidity = null; forms.statesMayChange(t, doc); doc.flush()
    val cleared = "${msg(t)} ${t.state.contains(dev.nextnative.style.NNElementState.valid)} ${msg(r)}"
    val c = doc.control(n)!!
    c.edited("-", 1, 1, c.eventCount + 1)
    val entries = forms.entries(form, null, doc).filter { it.name == "n" }.map { it.value }
    val nmsg = msg(n)
    println("form-validity-focus: before [$before] custom [$custom] required+custom [$rFirst] submit input / button [$barred] validate $valid [$validateEvents] cleared [$cleared] bad input entries ${entries.map { "\"$it\"" }} [$nmsg]")
    check(before == "- true" && custom == "Pick another name true 0.3 form:true" && rFirst == "R custom" && barred == "- B") {
        "custom validity: $before | $custom | $rFirst | $barred (Chrome: the custom message, :invalid, the form :invalid; before valueMissing; a submit input barred, a button not)" }
    check(!valid && validateEvents == "invalid:t,invalid:r,invalid:b" && cleared == "- true Please fill out this field.") {
        "the form's validation: $valid $validateEvents (Chrome: invalid at t, r, the button) then cleared $cleared" }
    check("form:true" in reached) { "invalid reaches the field's ancestors with one serial (a form's onInvalidCapture / capture listener): $reached" }
    check(entries == listOf("") && nmsg == "Please enter a number.") { "a number's typed bad input submits $entries [$nmsg] (Chrome: \"\", Please enter a number.)" }
}

/** ui-sdk-shim fix, the twin of ios/Tests/DOM/main.swift's block: the UI SDK shims' required controls take part in a
 *  form's validity through unnamed stand-ins (shims/ui-sdk/controls-utils.js RequiredInput): an unchecked checkbox, a
 *  select with an empty value, an unchecked radio. HTML's radio button group needs the same non-empty name, so two
 *  unnamed required radios are two groups: checking one leaves the other invalid (MAIN: one group of every unnamed
 *  radio, so a second required RadioGroup in the form passed once the first had a value). */
private fun requiredStandInChecks() {
    val table = dev.nextnative.style.NNStyleTable(("{\"v\": 1, \"rem\": 16, \"inherited\": [], \"tags\": {\"html\": [[1, \"\", {\"display\": \"block\"}]]," +
        "\"body\": [[1, \"\", {\"display\": \"block\"}]], \"form\": [[1, \"\", {\"display\": \"block\"}]], \"input\": [[1, \"\", {\"display\": \"none\"}]]," +
        "\"select\": [[1, \"\", {\"display\": \"none\"}]], \"option\": [[1, \"\", {\"display\": \"none\"}]]}}").toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), dev.nextnative.style.NNStyleEnv(false, 402.0, 874.0))
    val str = { v: String -> dev.nextnative.model.NNValue.Str(v) }
    val yes = dev.nextnative.model.NNValue.Bool(true)
    val no = dev.nextnative.model.NNValue.Bool(false)
    fun el(tag: String, props: Map<String, dev.nextnative.model.NNValue> = emptyMap(), kids: List<dev.nextnative.dom.NNElement> = emptyList()) =
        doc.createElement(tag, props).also { e -> kids.forEach { doc.append(it, e) } }
    val box = el("input", mapOf("type" to str("checkbox"), "required" to yes, "checked" to no))
    val sel = el("select", mapOf("required" to yes, "value" to str("")), listOf(el("option", mapOf("value" to str("")))))
    val r1 = el("input", mapOf("type" to str("radio"), "required" to yes, "checked" to yes))
    val r2 = el("input", mapOf("type" to str("radio"), "required" to yes, "checked" to no))
    val named1 = el("input", mapOf("type" to str("radio"), "name" to str("g"), "required" to yes, "checked" to yes))
    val named2 = el("input", mapOf("type" to str("radio"), "name" to str("g"), "required" to yes, "checked" to no))
    val form = el("form", emptyMap(), listOf(box, sel, r1, r2, named1, named2))
    doc.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(form)))))
    doc.flush()
    fun msg(x: dev.nextnative.dom.NNElement) = dev.nextnative.forms.NNForms.validationMessage(x, form, doc) ?: "-"
    val got = listOf(box, sel, r1, r2, named1, named2).joinToString(" | ") { msg(it) }
    println("ui-sdk required stand-ins: $got")
    check(got == "Please check this box if you want to proceed. | Please select an item in the list. | - | Please select one of these options. | - | -") {
        "required stand-ins: $got (Chrome: an unchecked box, an empty select, the unchecked unnamed radio invalid; a named group with one checked valid)" }
}

/** exact-rules, the twin of ios/Tests/DOM/main.swift's block: native's constraint check names the ValidityState flag it
 *  fails (NNForms.builtInError, sent with the message: forms.js validity never parses the text). */
private fun validityFlagChecks() {
    val table = dev.nextnative.style.NNStyleTable(("{\"v\": 1, \"rem\": 16, \"inherited\": [], \"tags\": {\"html\": [[1, \"\", {\"display\": \"block\"}]]," +
        "\"body\": [[1, \"\", {\"display\": \"block\"}]], \"form\": [[1, \"\", {\"display\": \"block\"}]], \"input\": [[1, \"\", {\"display\": \"none\"}]]}}").toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), dev.nextnative.style.NNStyleEnv(false, 402.0, 874.0))
    val str = { v: String -> dev.nextnative.model.NNValue.Str(v) }
    val yes = dev.nextnative.model.NNValue.Bool(true)
    fun input(type: String, value: String, more: Map<String, dev.nextnative.model.NNValue> = emptyMap()) =
        doc.createElement("input", mapOf("type" to str(type), "defaultValue" to str(value)) + more)
    val fields = listOf(input("text", "", mapOf("required" to yes)), input("checkbox", "", mapOf("required" to yes)), input("email", "ada"),
        input("url", "ada"), input("text", "abc", mapOf("pattern" to str("[0-9]+"))), input("number", ""),
        input("number", "1", mapOf("min" to str("2"))), input("number", "9", mapOf("max" to str("3"))), input("number", "3", mapOf("min" to str("0"), "step" to str("2"))),
        input("date", "2020-01-01", mapOf("min" to str("2021-01-01"))), input("text", "fine"))
    val form = doc.createElement("form", emptyMap()).also { f -> fields.forEach { doc.append(it, f) } }
    val body = doc.createElement("body", emptyMap()).also { doc.append(form, it) }
    doc.setRoot(doc.createElement("html", emptyMap()).also { doc.append(body, it) })
    doc.flush()
    val c = doc.control(fields[5])!!
    c.edited("-", 1, 1, c.eventCount + 1) // bad input comes from typing (a value set is sanitized)
    val got = fields.joinToString(" ") { dev.nextnative.forms.NNForms.builtInError(it, form, doc)?.flag ?: "-" }
    println("validity flags: $got")
    check(got == "valueMissing valueMissing typeMismatch typeMismatch patternMismatch badInput rangeUnderflow rangeOverflow stepMismatch rangeUnderflow -") {
        "validity flags from the constraint checks: $got" }
}

/** npm-sample-2-clusters, the twin of ios/Tests/DOM/main.swift's block: a script's `color-scheme` on <html>'s style
 *  (next-themes' enableColorScheme: setRootTheme "style") is <html>'s inline declaration: the canvas and the UA's
 *  CanvasText follow the used scheme, removing it restores light; an inline `colorScheme` as the converter types it. */
private fun rootSchemeChecks() {
    val table = dev.nextnative.style.NNStyleTable(("{\"v\": 1, \"rem\": 16, \"inherited\": [\"color\", \"colorScheme\"], \"lightDark\": true," +
        "\"tags\": {\"html\": [[1, \"\", {\"display\": \"block\", \"color\": {\"\$css\": \"light-dark(#000000, #ffffff)\"}}]]," +
        "\"body\": [[1, \"\", {\"display\": \"block\"}]], \"p\": [[1, \"\", {\"display\": \"block\"}]]}}").toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), dev.nextnative.style.NNStyleEnv(false, 402.0, 874.0))
    val str = { v: String -> dev.nextnative.model.NNValue.Str(v) }
    val text = doc.createElement("p", emptyMap())
    val box = doc.createElement("p", mapOf("style" to dev.nextnative.model.NNValue.Obj(linkedMapOf("colorScheme" to str("dark light")))))
    val body = doc.createElement("body", emptyMap()).also { doc.append(text, it); doc.append(box, it) }
    val html = doc.createElement("html", emptyMap()).also { doc.append(body, it) }
    doc.setRoot(html)
    doc.flush()
    fun state() = "${if (doc.defaultCanvas == NNColor.white) "white" else "dark"} ${text.style?.get(NNProp.color)?.color?.r ?: -1.0} ${html.style?.get(NNProp.colorScheme)?.keyword ?: "?"}"
    val seen = mutableListOf(state())
    for (v in listOf("color-scheme: dark", "color-scheme: light dark", "", "--x: 1; color-scheme: only dark")) {
        dev.nextnative.dom.NNDocument.setRootTheme("style", v)
        doc.flush()
        seen += state()
    }
    dev.nextnative.dom.NNDocument.setRootTheme("style", "")
    doc.flush()
    seen += state()
    check(seen == listOf("white 0.0 normal", "dark 1.0 dark", "white 0.0 light dark", "white 0.0 normal", "dark 1.0 dark", "white 0.0 normal")) {
        "a script's color-scheme on <html>: canvas, CanvasText, the root's scheme: $seen" }
    check(box.style?.get(NNProp.colorScheme)?.keyword == "light dark" && dev.nextnative.style.NNInlineStyle.colorScheme("only") == null &&
        dev.nextnative.style.NNInlineStyle.colorScheme("normal dark") == null) {
        "inline colorScheme as the converter types it: ${box.style?.get(NNProp.colorScheme)?.keyword}" }
    println("root scheme checks ran (a script's color-scheme on <html>, inline colorScheme typed)")
}

/** nda-color-scheme-icons, the twin of ios/Tests/DOM/main.swift's block: the route's `<meta name="color-scheme">`
 *  (NNStyleEnv.pageScheme) is what an element whose color-scheme is `normal` is rendered in (the canvas, CanvasText,
 *  light-dark()), its computed value staying `normal` as in Chrome 157; an own `light` and a script's on <html> win. */
private fun pageSchemeChecks() {
    val table = dev.nextnative.style.NNStyleTable(("{\"v\": 1, \"rem\": 16, \"inherited\": [\"color\", \"colorScheme\"], \"lightDark\": true," +
        "\"tags\": {\"html\": [[1, \"\", {\"display\": \"block\", \"color\": {\"\$css\": \"light-dark(#000000, #ffffff)\"}}]]," +
        "\"body\": [[1, \"\", {\"display\": \"block\"}]], \"p\": [[1, \"\", {\"display\": \"block\", \"color\": {\"\$css\": \"light-dark(#000000, #ffffff)\"}}]]}}").toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), dev.nextnative.style.NNStyleEnv(true, 402.0, 874.0))
    val text = doc.createElement("p", emptyMap())
    val light = doc.createElement("p", mapOf("style" to dev.nextnative.model.NNValue.Obj(linkedMapOf("colorScheme" to dev.nextnative.model.NNValue.Str("light")))))
    val body = doc.createElement("body", emptyMap()).also { doc.append(text, it); doc.append(light, it) }
    val html = doc.createElement("html", emptyMap()).also { doc.append(body, it) }
    doc.setRoot(html)
    doc.flush()
    fun state() = "${if (doc.defaultCanvas == NNColor.white) "white" else "dark"} ${text.style?.get(NNProp.color)?.color?.r ?: -1.0} " +
        "${light.style?.get(NNProp.color)?.color?.r ?: -1.0} ${html.style?.get(NNProp.colorScheme)?.keyword ?: "?"}"
    val seen = mutableListOf(state()) // device dark, no meta: light (Chrome without the meta)
    for ((scheme, dark) in listOf("light dark" to true, "light dark" to false, "dark" to false, "light" to true, "" to true)) {
        doc.env = doc.env.copy(pageScheme = scheme, dark = dark)
        doc.flush()
        seen += state()
    }
    doc.env = doc.env.copy(pageScheme = "dark")
    dev.nextnative.dom.NNDocument.setRootTheme("style", "color-scheme: light") // the root's own scheme wins
    doc.flush()
    seen += state()
    dev.nextnative.dom.NNDocument.setRootTheme("style", "")
    doc.flush()
    seen += state()
    check(seen == listOf("white 0.0 0.0 normal", "dark 1.0 0.0 normal", "white 0.0 0.0 normal", "dark 1.0 0.0 normal", "white 0.0 0.0 normal",
        "white 0.0 0.0 normal", "white 0.0 0.0 light", "dark 1.0 0.0 normal")) {
        "the color-scheme meta: canvas, CanvasText, an own `light`, the root's computed scheme: $seen" }
    println("page scheme checks ran (the color-scheme meta)")
}

/** script-custom-properties, the twin of ios/Tests/DOM/main.swift's block: a custom property a script sets on <html>'s
 *  style (setRootTheme "var") or an element's inline one switches the entries reading it (styles.json scriptVars) and
 *  restyles: class values, an inline var() substituted before the switch, an element's own value below it; removing it
 *  restores :root's. */
private fun scriptVarChecks() {
    val data = "{\"entries\":{\"10\":{\"backgroundColor\":{\"\$css\":\"var(--primary)\"}},\"11\":{\"paddingTop\":{\"\$css\":\"calc(var(--spacing) * 2)\"}}}}"
    val table = dev.nextnative.style.NNStyleTable(("{\"v\": 1, \"rem\": 16, \"inherited\": [\"color\"]," +
        "\"tags\": {\"html\": [[1, \"\", {\"display\": \"block\"}]], \"body\": [[1, \"\", {\"display\": \"block\"}]], \"div\": [[1, \"\", {\"display\": \"block\"}]]}," +
        "\"vars\": {\"light\": {\"--primary\": \"#171717\", \"--spacing\": \"4px\"}, \"dark\": {}}," +
        "\"classes\": {\"bg-primary\": [[10, \"\", {\"backgroundColor\": \"#171717\"}]], \"pt-2\": [[11, \"\", {\"paddingTop\": 8}]]}," +
        "\"scriptVars\": {\"names\": [\"--primary\", \"--spacing\"], \"data\": " + dev.nextnative.js.NNJSONWriter.write(data) + "}}").toByteArray())
    val doc = dev.nextnative.dom.NNDocument(table, dev.nextnative.text.NNFonts(emptyMap(), null, "", 3f), dev.nextnative.style.NNStyleEnv(false, 402.0, 874.0))
    fun el(tag: String, props: Map<String, dev.nextnative.model.NNValue> = emptyMap(), kids: List<dev.nextnative.dom.NNElement> = emptyList()) =
        doc.createElement(tag, props).also { e -> kids.forEach { doc.append(it, e) } }
    val str = { v: String -> dev.nextnative.model.NNValue.Str(v) }
    fun obj(vararg p: Pair<String, dev.nextnative.model.NNValue>) = dev.nextnative.model.NNValue.Obj(linkedMapOf(*p))
    val cls = el("div", mapOf("className" to str("bg-primary pt-2")))
    val inline = el("div", mapOf("style" to obj("background" to str("var(--primary)"))))
    val inner = el("div", mapOf("className" to str("bg-primary")))
    val box = el("div", mapOf("style" to obj("--primary" to str("#dc2626"))), listOf(inner)) // switches --primary
    val body = el("body", emptyMap(), listOf(cls, inline, box))
    val html = el("html", emptyMap(), listOf(body))
    doc.setRoot(html)
    doc.flush()
    fun hex(e: dev.nextnative.dom.NNElement): String {
        val c = e.style?.get(NNProp.backgroundColor)?.color ?: return "none"
        return String.format("#%02x%02x%02x", Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255))
    }
    val before = listOf(hex(cls), hex(inline), hex(inner))
    dev.nextnative.dom.NNDocument.setRootTheme("var --primary", "#16a34a")
    dev.nextnative.dom.NNDocument.setRootTheme("var --spacing", "10px")
    // getComputedStyle(<html> / <body>).getPropertyValue right after setProperty: the value just set (its skeptic's mustFix 3)
    val syncSet = listOf(doc.customProperty(html, "--primary"), doc.customProperty(body, "--spacing"))
    doc.flush()
    val set = listOf(hex(cls), hex(inline), hex(inner)); val pad = cls.style?.get(NNProp.paddingTop)?.number
    dev.nextnative.dom.NNDocument.setRootTheme("var --primary", "")
    dev.nextnative.dom.NNDocument.setRootTheme("var --spacing", "")
    val syncRemoved = listOf(doc.customProperty(html, "--primary"), doc.customProperty(body, "--spacing"))
    check(syncSet == listOf("#16a34a", "10px") && syncRemoved == listOf("#171717", "4px")) {
        "getPropertyValue right after setProperty / removeProperty on <html> (Chrome: the new value): $syncSet $syncRemoved" }
    doc.flush()
    val after = listOf(hex(cls), hex(inline), hex(inner))
    check(before == listOf("#171717", "#171717", "#dc2626") && set == listOf("#16a34a", "#16a34a", "#dc2626") && pad == 20.0 && after == before &&
        cls.style?.get(NNProp.paddingTop)?.number == 8.0) {
        "script custom properties: class / inline var() / element's own: $before → set on <html> $set (padding $pad) → removed $after" }
    println("script var checks ran (setRootTheme var, an inline var switching the table)")
}

/** contrarian-review-merge sec (track 6): hostile files (an `<img src>` of another site's SVG) end, legit large ones keep
 *  every part (the Swift twin: ios/Tests/SVG/main.swift's block). MAIN: 10 uses of 10 uses 9 deep never ended, an SVG
 *  showing itself overflowed the stack, σ 1e20 and a gradient 1e17 periods away spun; track 6's 2000-reference budget
 *  dropped matplotlib scatter points and polyline markers past the 2000th. */
private fun secChecks() {
    fun built(svg: String, w: Float = 200f, h: Float = 200f, selfShowing: Boolean = false, others: Map<String, String> = emptyMap()): NNVector {
        val root = NNSVGXML.parse(svg)!!
        val file = NNSVGFile(root, null, env)
        val loaded = others.mapValues { NNSVGFile(NNSVGXML.parse(it.value)!!, null, env) }
        return NNSVGBuilder(root, null, NNColorMatrix.identity, { file.style(it) }, { e, p, _ -> file.restyle(e, p) },
            lookupFile = if (selfShowing) { _, _ -> file } else { u, _ -> loaded[u] }).build(w, h)
    }
    fun count(n: NNSVGNode): Int = 1 + n.children.sumOf { count(it) }
    val uses = (1..9).joinToString("") { k -> "<g id='a$k'>" + "<use href='#a${k - 1}'/>".repeat(10) + "</g>" }
    val bomb = built("<svg width='200' height='200'><defs><rect id='a0' width='1' height='1'/>$uses</defs><use href='#a9'/></svg>")
    check(count(bomb.root) < 50_000) { "a 10^9-instance <use> chain stops at the nested-work budget: ${count(bomb.root)} nodes" }
    val mirror = built("<svg width='200' height='200'><image href='self.svg' width='100' height='100'/><image href='self.svg' x='100' width='100' height='100'/></svg>", selfShowing = true)
    check(count(mirror.root) < 50_000) { "an SVG showing itself twice ends: ${count(mirror.root)} nodes" }
    // 20 SVG images whose files are still loading, then one that is there: the loaded one is drawn (no depth left behind
    // by an image that returned early)
    val late = built("<svg width='200' height='200'>" + "<image href='missing.svg' width='1' height='1'/>".repeat(20) + "<image href='ok.svg' width='10' height='10'/></svg>",
        others = mapOf("ok.svg" to "<svg width='10' height='10'><rect width='10' height='10'/></svg>"))
    check(shapes(late.root).size == 1) { "an SVG image after 20 still loading is drawn: ${shapes(late.root).size} shapes" }
    for ((name, svg) in listOf(
        "blur σ 1e20" to "<filter id='f'><feGaussianBlur stdDeviation='1e20'/></filter><rect width='100' height='100' filter='url(#f)'/>",
        "an infinite filter region" to "<filter id='f' filterUnits='userSpaceOnUse' x='0' y='0' width='1e309' height='100'><feOffset dx='1'/></filter><rect width='100' height='100' filter='url(#f)'/>",
        "a 4 000 000 × 1 filter region" to "<filter id='f' filterUnits='userSpaceOnUse' x='0' y='0' width='4000000' height='1'><feGaussianBlur stdDeviation='2'/></filter><rect width='100' height='100' filter='url(#f)'/>",
        "a NaN channel into a transfer table" to "<filter id='f'><feColorMatrix type='matrix' values='1 0 0 0 0  0 1e39 0 0 0  0 0 1 0 0  0 0 0 1 0'/><feComponentTransfer><feFuncG type='table' tableValues='0 1'/></feComponentTransfer></filter><rect width='100' height='100' fill='red' filter='url(#f)'/>",
        "a repeating gradient 1e17 periods away" to "<linearGradient id='g' gradientUnits='userSpaceOnUse' x1='0' y1='0' x2='1' y2='0' gradientTransform='translate(-1e17 0)' spreadMethod='repeat'><stop offset='0' stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient><rect width='200' height='200' fill='url(#g)'/>",
    )) {
        val v = built("<svg width='200' height='200'>$svg</svg>")
        val b = Bitmap.createBitmap(400, 400, Bitmap.Config.ARGB_8888)
        val c = Canvas(b); c.scale(2f, 2f)
        v.draw(c, 0f, 0f, 200f, 200f) // (it returns: `name` is drawn)
        println("svg sec: $name drawn")
    }
    // legit: matplotlib's scatter plot (a <use> of one marker per point) keeps all 5000 points, a polyline's 3000 vertices keep their mid markers
    val points = (0 until 5000).joinToString("") { "<use xlink:href='#m0' x='${57.6 + (it % 100) * 3.5}' y='${41.5 + (it / 100) * 5.3}' style='fill: #1f77b4; stroke: #1f77b4'/>" }
    val scatter = built("<svg xmlns:xlink='http://www.w3.org/1999/xlink' width='460.8pt' height='345.6pt' viewBox='0 0 460.8 345.6'><g id='PathCollection_1'><defs><path id='m0' d='M 0 3 C 0.8 3 1.6 2.7 2.1 2.1 C 2.7 1.6 3 0.8 3 0 C 3 -0.8 2.7 -1.6 2.1 -2.1 C 1.6 -2.7 0.8 -3 0 -3 C -0.8 -3 -1.6 -2.7 -2.1 -2.1 C -2.7 -1.6 -3 -0.8 -3 0 C -3 0.8 -2.7 1.6 -2.1 2.1 C -1.6 2.7 -0.8 3 0 3 z' style='stroke: #1f77b4'/></defs><g clip-path='url(#p1)'>$points</g></g><defs><clipPath id='p1'><rect x='57.6' y='41.472' width='357.12' height='266.112'/></clipPath></defs></svg>", 614f, 461f)
    check(shapes(scatter.root).size == 5000) { "matplotlib scatter: 5000 points drawn, got ${shapes(scatter.root).size}" }
    // contrarian-review-merge fix (the skeptic's mustFix 2): the flat 20 000 budget cut honest drawings, now it grows 16 per
    // element of the file: 25 000 uses of one marker, a 25 000-rect group in <defs> shown by one <use>, an icon sheet of
    // 416 uses of a 60-path symbol (MAIN: 20 000, 19 999 and fewer than 24 960 drawn)
    val many = built("<svg width='400' height='400'><defs><path id='m0' d='M0 3L3 0L0 -3z'/></defs>" + (0 until 25_000).joinToString("") { "<use href='#m0' x='${it % 200}' y='${it / 200}'/>" } + "</svg>", 400f, 400f)
    check(shapes(many.root).size == 25_000) { "25 000 uses of one marker: got ${shapes(many.root).size}" }
    val group = built("<svg width='400' height='400'><defs><g id='all'>" + (0 until 25_000).joinToString("") { "<rect x='${it % 200}' y='${it / 200}' width='1' height='1'/>" } + "</g></defs><use href='#all'/></svg>", 400f, 400f)
    check(shapes(group.root).size == 25_000) { "a 25 000-rect <defs> group shown by one <use>: got ${shapes(group.root).size}" }
    val sheet = built("<svg width='400' height='400'><defs><symbol id='s'>" + (0 until 60).joinToString("") { "<path d='M$it 0h1v1z'/>" } + "</symbol></defs>" + (0 until 416).joinToString("") { "<use href='#s' x='${it % 20 * 20}' y='${it / 20 * 20}'/>" } + "</svg>", 400f, 400f)
    check(shapes(sheet.root).size == 24_960) { "an icon sheet, 416 uses of a 60-path symbol: got ${shapes(sheet.root).size}" }
    val vertices = (0 until 3000).joinToString(" ") { "${it % 200},${it / 20}" }
    val markers = built("<svg width='200' height='200'><marker id='d' markerWidth='2' markerHeight='2' refX='1' refY='1'><circle cx='1' cy='1' r='1'/></marker><polyline points='$vertices' fill='none' stroke='black' marker-mid='url(#d)'/></svg>")
    val mids = shapes(markers.root).firstOrNull()?.markers?.size ?: -1
    check(mids == 2998) { "a polyline's 2998 mid markers: got $mids" }
}

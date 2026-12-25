// Real Canvas and SVG geometry at the CSS times sampled in Chrome 159. Run with NN_VIEWS=SVGShapeMotion.
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNInlineSVG
import dev.nextnative.dom.NNLayoutAnimations
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(1f)
    checkFrames(reverse = false)
    checkFrames(reverse = true)
}

private fun checkFrames(reverse: Boolean) {
    val table = NNStyleTable("""
        {"v":1,"rem":16,"inherited":[],"tags":{"html":[[0,"",{"display":"block"}]],
          "body":[[0,"",{"display":"block"}]],"svg":[[0,"",{"display":"block"}]]},
         "classes":{
          "fade":[[1,"",{"animationName":["fade"],"animationDuration":[1],"animationTimingFunction":["linear"],
              "animationDelay":[0.25],"animationIterationCount":[2],"animationDirection":["alternate"],"animationFillMode":["both"]}]],
          "slide":[[2,"",{"animationName":["slide"],"animationDuration":[1],"animationTimingFunction":["ease-in"],"animationIterationCount":["infinite"]}]],
          "reverseFade":[[4,"",{"animationName":["fade"],"animationDuration":[1],"animationTimingFunction":["ease-in"],
              "animationDelay":[-0.25],"animationIterationCount":[1.5],"animationDirection":["alternate-reverse"],"animationFillMode":["both"]}]],
          "reverseSlide":[[5,"",{"animationName":["slide"],"animationDuration":[1],"animationTimingFunction":["ease-in"],
              "animationDelay":[0.25],"animationDirection":["reverse"]}]],
          "change":[[3,"",{"transitionProperty":["opacity"],"transitionDuration":[1],"transitionTimingFunction":["linear"]}]]},
         "keyframes":{"fade":[[0,{"opacity":0.2}],[1,{"opacity":0.8}]],
          "slide":[[0,{"transform":{"${'$'}css":"translate(0px,0px)"}}],[1,{"transform":{"${'$'}css":"translate(100px,20px)"}}]]}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun settle() {
        d.flush()
        var i = 0
        while (pending.isNotEmpty()) { check(i++ < 100); pending.removeFirst().run() }
    }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), vararg children: NNElement): NNElement =
        d.createElement(tag, props).also { p -> children.forEach { d.append(it, p) } }
    fun shape(cls: String, cy: Double) = el("circle", mapOf("className" to NNValue.Str(cls), "cx" to NNValue.Number(10.0),
        "cy" to NNValue.Number(cy), "r" to NNValue.Number(5.0), "fill" to NNValue.Str("red"), "stroke" to NNValue.Str("none")))
    val fade = shape(if (reverse) "reverseFade" else "fade", 10.0)
    val slide = shape(if (reverse) "reverseSlide" else "slide", 30.0)
    val change = shape("change", 70.0)
    val svg = el("svg", mapOf("width" to NNValue.Number(140.0), "height" to NNValue.Number(80.0)), fade, slide, change)
    NNLayoutAnimations.testClock = 100.0
    try {
        d.setRoot(el("html", emptyMap(), el("body", emptyMap(), svg)))
        settle()
        d.setProps(change, mapOf("style" to NNValue.Obj(mapOf("opacity" to NNValue.Number(0.25)))))
        settle()
        d.layoutAnimations.tick(100.0)
        settle()
        val box = checkNotNull(svg.box)
        val bitmap = Bitmap.createBitmap(140, 80, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val times = listOf(0, 125, 250, 375, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500)
        val alpha = if (reverse) listOf(.573117, .475679, .389214, .315213, .256079, .2, .256079, .389214, .389214, .389214, .389214, .389214, .389214)
                    else listOf(.2, .2, .2, .275, .35, .5, .65, .8, .65, .5, .35, .2, .2)
        val x = if (reverse) listOf(0.0, 0.0, 100.0, 80.142, 62.1862, 31.5357, 9.34647, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                else listOf(0.0, 2.59846, 9.34647, 19.2022, 31.5357, 62.1862, 0.0, 9.34647, 31.5357, 62.1862, 0.0, 9.34647, 31.5357)
        val transition = listOf(1.0, .90625, .8125, .71875, .625, .4375)
        fun opacity(shape: NNElement) = NNFormsBridge.computedStyle(shape).getValue("opacity")
        for ((i, ms) in times.withIndex()) {
            val t = 100.0 + ms / 1000.0
            NNLayoutAnimations.testClock = t
            d.layoutAnimations.tick(t)
            val drawing = checkNotNull(NNInlineSVG.drawing(d, box, 140f, 80f))
            bitmap.eraseColor(0)
            drawing.draw(canvas, 0f, 0f, 140f, 80f, time = t)
            fun pixel(y: Int, expected: Double) {
                val actual = Color.alpha(bitmap.getPixel(10, y))
                check(kotlin.math.abs(actual - expected * 255) <= 1.01) { "$ms ms at y=$y: $actual vs $expected" }
            }
            pixel(10, alpha[i])
            val target = if (!reverse && ms > 500) { if (ms == 750) .8125 else 1.0 } else transition.getOrNull(i) ?: .25
            pixel(70, target)
            val a = opacity(fade)
            val b = opacity(change)
            check(kotlin.math.abs(a.toDouble() - alpha[i]) < .00001 && b.toDouble() == target && opacity(slide) == "1") {
                "bridge at $ms ms read [$a, $b], expected [${alpha[i]}, $target]"
            }
            val bounds = checkNotNull(NNInlineSVG.drawnBounds(d, box, slide, false))
            check(kotlin.math.abs(bounds.left - 5 - x[i]) < .001 && kotlin.math.abs(bounds.top - 25 - x[i] / 5) < .001) { "$ms ms: $bounds" }
            check(Color.alpha(bitmap.getPixel(bounds.centerX().toInt(), bounds.centerY().toInt())) == 255)
            if (!reverse && ms == 500) {
                // Reverse at 500 ms and keep the frame clock monotonic.
                d.setProps(change, mapOf("style" to NNValue.Obj(mapOf("opacity" to NNValue.Number(1.0)))))
                settle()
                d.layoutAnimations.tick(100.5)
                settle()
            }
        }
        println("SVG shape motion: ${times.size} Canvas and bridge samples passed (reverse=$reverse)")
    } finally { NNLayoutAnimations.testClock = null }
}

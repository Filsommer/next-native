import dev.nextnative.text.inkBand

// Path.approximate emits (fraction, x, y) triples. Check the horizontal projection, not the
// bounding box: a diagonal only crosses part of the stripe, and a move crosses none of it.
fun main() {
    val slope = floatArrayOf(0f, 0f, 0f, 0.5f, 10f, 10f, 1f, 20f, 0f)
    check(inkBand(slope, 2f, 4f, 1f)!!.contentEquals(floatArrayOf(1f, 19f)))
    check(inkBand(slope, 11f, 12f, 1f) == null)
    val disjoint = floatArrayOf(0f, 0f, 0f, 0.5f, 8f, 0f, 0.5f, 25f, 8f, 1f, 30f, 8f)
    check(inkBand(disjoint, 2f, 4f, 1f) == null)
    check(inkBand(disjoint, 7f, 9f, 2f)!!.contentEquals(floatArrayOf(23f, 32f)))
    // Many separate rectangular contours, like a pixel font, with a thin one-pixel decoration band.
    val points = FloatArray(1000 * 15)
    for (i in 0 until 1000) {
        val x = i.toFloat()
        val y = if (i in 100..800) 2f else 0f
        val box = floatArrayOf(0f, x, 0f, 1f, x + .5f, 0f, 2f, x + .5f, y, 3f, x, y, 4f, x, 0f)
        for (k in box.indices step 3) box[k] = (4 * i + box[k]) / 4000f
        box.copyInto(points, i * 15)
    }
    check(inkBand(points, 1.499f, 1.501f, 0f)!!.contentEquals(floatArrayOf(100f, 800.5f)))
    println("Decoration ink bands passed")
}

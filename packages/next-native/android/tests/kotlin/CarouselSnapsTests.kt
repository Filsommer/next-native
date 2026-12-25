// model/NNCarouselSnaps (render/NNCarousel's release rule: Embla 8.6's DragHandler allowedForce) over the vectors of
// ios/Tests/DOM's carousel-snaps block, Embla's own results
// (5 slides of 336 px, threshold 67.2 = 20 % of the view).
import dev.nextnative.model.NNCarouselSnaps
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    fun check(ok: Boolean, message: String) { if (!ok) { failures++; println("FAIL $message") } }
    val s = NNCarouselSnaps(listOf(0f, 336f, 672f, 1008f, 1344f), 0f)
    fun r(now: Float, force: Float, from: Float, skip: Boolean = false) = s.release(now, force, from, 67.2f, skip)
    // skipSnaps, a 30 px flick at 0.3 / 1.5 px/ms from rest: Embla 1, 1 (MAIN nearest(now + force): 0, 2); past a snap: half way, 2
    check(r(30f, 120f, 0f, true) == 336f && r(30f, 600f, 0f, true) == 336f && r(200f, 800f, 0f, true) == 672f,
        "skipSnaps: ${r(30f, 120f, 0f, true)} ${r(30f, 600f, 0f, true)} ${r(200f, 800f, 0f, true)} (Embla 336 336 672)")
    // a second flick that caught the first's glide heading for 336 at 71.5: the snap after 336 (Embla 2)
    check(r(111.5f, 320f, 336f) == 672f, "a flick caught heading for 336: ${r(111.5f, 320f, 336f)} (Embla 672)")
    check(r(111.5f, -320f, 336f) == 0f, "and back: ${r(111.5f, -320f, 336f)} (Embla 0)")
    // under the threshold: the snap nearest the offset + force; at the end: stays
    check(r(150f, 40f, 0f) == 336f && r(100f, 40f, 0f) == 0f && r(1344f, 300f, 1344f) == 1344f, "weak flicks and the end")
    val loop = NNCarouselSnaps(listOf(0f, 336f, 672f, 1008f, 1344f), 1680f)
    check(loop.release(1360f, 300f, 1344f, 67.2f, false) == 1680f && loop.release(10f, -300f, 0f, 67.2f, false) == -336f, "a loop's copies")
    if (failures > 0) { println("CarouselSnapsTests: $failures failed"); exitProcess(1) }
    println("CarouselSnapsTests: ok")
}

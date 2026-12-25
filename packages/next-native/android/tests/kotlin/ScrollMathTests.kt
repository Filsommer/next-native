// dom/NNScrollMath.kt: CSSOM View's scroll-into-view position and CSS Scroll Snap's positions and their choice, the same
// vectors as ios/Tests/DOM/main.swift's scroll-containers block (the two twins read the specs one way). Run by tests/run.sh.

import dev.nextnative.dom.NNScrollMath
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    fun check(ok: Boolean, message: String) { if (!ok) { failures++; println("FAIL $message") } }
    fun d(a: Double, b: Double, align: String, flip: Boolean = false, p: Double = 0.0, q: Double = 200.0) = NNScrollMath.delta(a, b, p, q, align, flip)
    // one axis, a 200 px scrollport at 0: nearest below / above / in view / covering / larger and below; start, end, center
    val deltas = listOf(d(500.0, 540.0, "nearest"), d(-50.0, -10.0, "nearest"), d(20.0, 60.0, "nearest"), d(-100.0, 300.0, "nearest"),
        d(50.0, 450.0, "nearest"), d(500.0, 540.0, "start"), d(500.0, 540.0, "end"), d(500.0, 540.0, "center"))
    check(deltas == listOf(340.0, -50.0, 0.0, 0.0, 50.0, 500.0, 340.0, 420.0), "scroll-into-view deltas $deltas")
    // a right-to-left inline axis (a 300 px port at 0, the element at -300…-200): start aligns the right edges
    val rtl = listOf(d(-300.0, -200.0, "start", true, q = 300.0), d(-300.0, -200.0, "nearest", true, q = 300.0), d(-300.0, -200.0, "end", true, q = 300.0))
    check(rtl == listOf(-500.0, -300.0, -300.0), "rtl deltas $rtl")
    // Chrome's scrollIntoViewIfNeeded(true): in view, below, partly below
    val ifNeeded = listOf(d(20.0, 60.0, "center-if-needed"), d(500.0, 540.0, "center-if-needed"), d(180.0, 220.0, "center-if-needed"))
    check(ifNeeded == listOf(0.0, 420.0, 20.0), "center-if-needed deltas $ifNeeded")
    fun sp(align: String, padLo: Double = 0.0, flip: Boolean = false) = NNScrollMath.snapPosition(300.0, 500.0, align, 400.0, padLo, 0.0, flip)
    val snaps = listOf(sp("start"), sp("start", 20.0), sp("center"), sp("end"), sp("start", flip = true), sp("none"))
    check(snaps == listOf(300.0, 280.0, 200.0, 100.0, 100.0, null), "snap positions $snaps")
    val ps = listOf(0.0, 300.0, 600.0, 900.0); val none = listOf(false, false, false, false)
    fun ch(current: Double, target: Double, v: Double, stops: List<Boolean> = none, mandatory: Boolean = true) =
        NNScrollMath.choose(ps, stops, current, target, v, 0.0, 900.0, 300.0, mandatory)
    val picks = listOf(ch(300.0, 700.0, 1.0), ch(300.0, 350.0, 1.0), ch(420.0, 420.0, 0.0), ch(0.0, 800.0, 1.0, listOf(false, true, false, false)),
        NNScrollMath.choose(listOf(0.0, 300.0), listOf(false, false), 200.0, 200.0, 0.0, 0.0, 300.0, 300.0, false),
        NNScrollMath.choose(listOf(0.0, 300.0), listOf(false, false), 180.0, 180.0, 0.0, 0.0, 300.0, 300.0, false),
        NNScrollMath.choose(listOf(-600.0, -300.0, 0.0), listOf(false, false, false), -100.0, -250.0, -1.0, -600.0, 0.0, 300.0, true))
    check(picks == listOf(600.0, 600.0, 300.0, 300.0, 300.0, 180.0, -300.0), "snap choices $picks")
    // a slow release (60 px dragged, let go at 0.15 / 0.08 / 0.03 CSS px/ms): every fling goes on to the next position
    // (Chrome 157 from 0.04 with exact event timestamps, Chrome on Android from 0.05: tpcr-motion-scroll-skeptic)
    val slow = listOf(ch(60.0, 60.0, 0.15), ch(60.0, 60.0, 0.08), ch(60.0, 60.0, 0.03))
    check(slow == listOf(300.0, 300.0, 0.0), "slow snap releases $slow (Chrome [300, 300, 0])")
    // next-segment-autoscroll: Next 16.4's scroll after a navigation (874 px viewport): the segment's top in view stays,
    // one the page's top shows goes to 0, else into view; scroll-padding-top 100 hides a top at 60 (0 shows it at 110)
    val seg = listOf(NNScrollMath.segmentScroll(200.0, 800.0, 0.0, 874.0), NNScrollMath.segmentScroll(-500.0, 1500.0, 0.0, 874.0),
        NNScrollMath.segmentScroll(1000.0, 0.0, 0.0, 874.0), NNScrollMath.segmentScroll(-500.0, 1000.0, 0.0, 874.0),
        NNScrollMath.segmentScroll(60.0, 50.0, 100.0, 874.0), NNScrollMath.segmentScroll(874.0, 0.0, 0.0, 874.0))
    check(seg == listOf(0, 2, 2, 1, 1, 0), "segment scroll decisions $seg")
    // the display's density changed while the app runs (live-display-settings): scroll offsets keep their CSS px; a
    // round trip 480 -> 560 -> 480 dpi comes back to the same device px
    val rs = listOf(NNScrollMath.rescaled(870, 3.5f, 3f), NNScrollMath.rescaled(746, 3f, 3.5f), NNScrollMath.rescaled(300, 3f, 3f), NNScrollMath.rescaled(0, 3f, 3.5f),
        NNScrollMath.rescaled(NNScrollMath.rescaled(1001, 3f, 3.5f), 3.5f, 3f))
    check(rs == listOf(746, 870, 300, 0, 1001), "density rescaled offsets $rs")
    // a resize re-snaps a container to the area it rests on: a proximity one out of its snap range rests on none
    val r = listOf(NNScrollMath.restsOn(900.0, 1300.0, 384.0, false), NNScrollMath.restsOn(900.0, 1000.0, 384.0, false), NNScrollMath.restsOn(900.0, 1300.0, 384.0, true))
    check(r == listOf(false, true, true), "rests on a snap position $r")
    // scroll anchoring in an overflow box (scroll-anchoring-boxes): rows prepended above the anchor (+600); a virtual list
    // above it that already scrolled the box by its growth (no second time); the anchor is that list (its own correction
    // stays, plus its top's move); the end of the range; at the top
    fun ao(before: Double, now: Double, moved: Double, list: Boolean = false, range: Double = 4000.0, previous: Double = range) =
        NNScrollMath.anchoredOffset(before, now, moved, list, range, previous)
    val anchored = listOf(ao(1500.0, 1500.0, 600.0), ao(1500.0, 2100.0, 600.0), ao(1500.0, 1560.0, 100.0, true), ao(1500.0, 1500.0, 600.0, range = 1800.0), ao(100.0, 100.0, -400.0))
    check(anchored == listOf(2100.0, 2100.0, 1660.0, 1800.0, 0.0), "anchored offsets $anchored")
    // The native spring owns temporary overscroll. A real content shrink or anchor move still corrects the position.
    val edge = listOf(ao(4018.0, 4018.0, 0.0), ao(4018.0, 4018.0, 0.0, true), ao(-12.0, -12.0, 0.0),
        ao(4018.0, 4018.0, 0.0, previous = 4100.0), ao(4018.0, 4018.0, -30.0))
    check(edge == listOf(4018.0, 4018.0, -12.0, 4000.0, 3988.0), "native overscroll and real layout changes $edge")
    if (failures > 0) { println("ScrollMathTests: $failures failed"); exitProcess(1) }
    println("ScrollMathTests: ok")
}

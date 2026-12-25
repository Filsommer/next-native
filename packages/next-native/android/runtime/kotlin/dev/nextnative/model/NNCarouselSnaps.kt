// A carousel's snaps along its axis (scroll offsets, px; `period`: a loop's, 0: none) and Embla 8.6's DragHandler rule
// for where a release rests (allowedForce): a force (the finger's velocity × 400, + forward) under `threshold` goes to
// the snap nearest the offset plus the force; a stronger one to the snap after `from` — the selected one: the snap the
// carousel was on, or heading for when the finger caught it (Embla's index.add(±1)) — and with skipSnaps, once the drag
// has passed another snap, to the snap nearest half way to the force's. render/NNCarousel. Swift twin: Model/NNCarouselSnaps.swift.
package dev.nextnative.model

import kotlin.math.abs
import kotlin.math.floor

class NNCarouselSnaps(val snaps: List<Float>, val period: Float) {
    /** The snap position (a loop's copy) nearest to `v`. */
    fun nearest(v: Float): Float {
        var best = v; var distance = Float.MAX_VALUE
        for (s in snaps) {
            val c = if (period > 0) s + period * Math.round((v - s) / period).toFloat() else s
            if (abs(c - v) < distance) { distance = abs(c - v); best = c }
        }
        return best
    }

    /** The snap position after `v` going forward (or back), a loop's copies included. */
    fun next(v: Float, forward: Boolean): Float? {
        val candidates = if (period > 0) { val k = floor(v / period); snaps.flatMap { s -> listOf(-1, 0, 1, 2).map { s + period * (k + it) } } } else snaps
        val ahead = candidates.filter { if (forward) it > v + 0.5f else it < v - 0.5f }
        return if (forward) ahead.minOrNull() else ahead.maxOrNull()
    }

    /** Where a release at offset `now` with `force` rests (unclamped). */
    fun release(now: Float, force: Float, from: Float, threshold: Float, skip: Boolean): Float {
        val aim = nearest(now + force)
        if (abs(force) < threshold) return aim
        if (skip && abs(nearest(now) - from) > 0.5f) return nearest(now + (aim - now) / 2)
        return next(from, force > 0) ?: from
    }
}

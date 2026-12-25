// Port of ios/Runtime/Style/NNTiming.swift (lockstep:).
// CSS easing functions (cubic-bezier, the keywords, steps, linear()) evaluated in Kotlin: keyframe animations and
// transitions are sampled by the runtime, so per-keyframe easing and transform interpolation follow CSS exactly.

package dev.nextnative.style

sealed class NNTimingFunction {
    class Cubic(val x1: Double, val y1: Double, val x2: Double, val y2: Double) : NNTimingFunction() {
        override fun equals(other: Any?) = other is Cubic && other.x1 == x1 && other.y1 == y1 && other.x2 == x2 && other.y2 == y2
        override fun hashCode() = x1.hashCode() * 31 + y2.hashCode()
        override fun toString() = "cubic($x1, $y1, $x2, $y2)"
    }
    /** `position`: jump-start (start), jump-end (end), jump-none, jump-both. */
    data class Steps(val n: Int, val position: String) : NNTimingFunction()
    /** `linear(…)`: (output, input) pairs, every input given (the converter's canonical form). */
    class Linear(val points: DoubleArray) : NNTimingFunction() {
        override fun equals(other: Any?) = other is Linear && other.points.contentEquals(points)
        override fun hashCode() = points.contentHashCode()
        override fun toString() = "linear(${points.toList()})"
    }

    /** Output progress for input progress `x` in 0…1. */
    operator fun invoke(x: Double): Double = when (this) {
        is Steps -> {
            // CSS Easing 1 §2.3.1 (the before flag aside)
            val both = position == "jump-both"
            val start = both || position == "start" || position == "jump-start"
            var jumps = when (position) { "jump-none" -> n - 1; "jump-both" -> n + 1; else -> n }
            if (jumps <= 0) jumps = n
            var step = Math.floor(x * n) + if (start) 1 else 0
            if (x >= 0 && step < 0) step = 0.0
            if (x <= 1 && step > jumps) step = jumps.toDouble()
            step / jumps
        }
        is Linear -> linear(x)
        is Cubic -> cubic(x)
    }

    /** CSS Easing 2 §2.1.2: between the last point at or before `x` and the next one (extrapolated past the ends). */
    private fun Linear.linear(x: Double): Double {
        val n = points.size / 2
        if (n == 0) return x
        if (n == 1) return points[0]
        var a = 0
        for (i in 0 until n) if (points[i * 2 + 1] <= x) a = i
        if (a == n - 1) a -= 1
        val ax = points[a * 2 + 1]
        val bx = points[a * 2 + 3]
        if (ax == bx) return points[a * 2 + 2]
        return points[a * 2] + (x - ax) / (bx - ax) * (points[a * 2 + 2] - points[a * 2])
    }

    private fun Cubic.cubic(x: Double): Double {
        if (x1 == y1 && x2 == y2) return x // linear
        // solve bezierX(t) = x (Newton, then bisection), return bezierY(t)
        fun bx(t: Double) = ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t
        fun by(t: Double) = ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t
        fun dbx(t: Double) = 3 * (1 - 3 * x2 + 3 * x1) * t * t + 2 * (3 * x2 - 6 * x1) * t + 3 * x1
        var t = x
        for (i in 0 until 8) {
            val err = bx(t) - x
            if (Math.abs(err) < 1e-7) return by(t)
            val d = dbx(t)
            if (Math.abs(d) < 1e-6) break
            t -= err / d
        }
        var lo = 0.0
        var hi = 1.0
        t = x
        for (i in 0 until 40) {
            val v = bx(t)
            if (Math.abs(v - x) < 1e-7) break
            if (v < x) lo = t else hi = t
            t = (lo + hi) / 2
        }
        return by(t)
    }

    companion object {
        val linear = Cubic(0.0, 0.0, 1.0, 1.0)
        val ease = Cubic(0.25, 0.1, 0.25, 1.0)

        /** From the table: `[x1, y1, x2, y2]`, `["steps", n, position]`, `["linear", y0, x0, …]` or a keyword. */
        fun from(v: NNStyleValue?): NNTimingFunction {
            when (v) {
                is NNStyleValue.Lst -> {
                    val l = v.items
                    if (l.size == 4 && l[0] !is NNStyleValue.Keyword) return Cubic(l[0].number ?: 0.0, l[1].number ?: 0.0, l[2].number ?: 1.0, l[3].number ?: 1.0)
                    if (l.firstOrNull()?.keyword == "steps") {
                        val position = if (l.size > 2) l[2].keyword ?: "end" else "end"
                        val n = if (l.size > 1) l[1].number ?: 1.0 else 1.0
                        return Steps(maxOf(swiftInt(n), 1), position)
                    }
                    if (l.firstOrNull()?.keyword == "linear" && l.size >= 5) {
                        return Linear(DoubleArray(l.size - 1 - (l.size - 1) % 2) { l[it + 1].number ?: 0.0 })
                    }
                    return ease
                }
                is NNStyleValue.Keyword -> return when (v.value) {
                    "linear" -> linear
                    "ease-in" -> Cubic(0.42, 0.0, 1.0, 1.0)
                    "ease-out" -> Cubic(0.0, 0.0, 0.58, 1.0)
                    "ease-in-out" -> Cubic(0.42, 0.0, 0.58, 1.0)
                    "step-start" -> Steps(1, "start")
                    "step-end" -> Steps(1, "end")
                    else -> ease
                }
                else -> return ease
            }
        }

        /** Swift's `Int(Double)` truncates toward zero. */
        private fun swiftInt(d: Double): Int = d.toInt()
    }
}

// Filter list interpolation (`filter`, `backdrop-filter`) for NNLayoutAnimations: the twin of NNFilterList
// in ios/Runtime/DOM/NNLayoutAnimations.swift (its own file: the JVM tests compile it without Yoga).

package dev.nextnative.dom

import dev.nextnative.style.NNColor
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.mixed

/** Filter Effects 1 §'Interpolation of filters' (`filter`, `backdrop-filter`): lists whose functions match pairwise
 *  (the shorter one padded with the longer one's functions at their initial values for interpolation, `none` all of
 *  them) interpolate function by function; anything else (other orders, `url()`) is discrete. */
internal object NNFilterList {
    /** Whether the lists interpolate (else a pair is discrete: an animation flips half-way, a transition does not run). */
    fun matches(a: NNStyleValue, b: NNStyleValue): Boolean {
        fun names(v: NNStyleValue) = (v.list ?: emptyList()).map { it.list?.firstOrNull()?.keyword ?: "" }
        val p = names(a)
        val q = names(b)
        return maxOf(p.size, q.size) > 0 && "url" !in p + q && "" !in p + q && p.zip(q).all { it.first == it.second }
    }

    fun interpolate(a: NNStyleValue, b: NNStyleValue, u: Double): NNStyleValue {
        if (!matches(a, b)) return if (u < 0.5) a else b
        val x = a.list ?: emptyList()
        val y = b.list ?: emptyList()
        val n = maxOf(x.size, y.size)
        val longer = if (x.size >= y.size) x else y
        return NNStyleValue.Lst((0 until n).map { i ->
            mix(if (i < x.size) x[i] else initial(longer[i]), if (i < y.size) y[i] else initial(longer[i]), u)
        })
    }

    /** A function at its initial value for interpolation (blur 0, color functions their identity, a transparent shadow). */
    private fun initial(f: NNStyleValue): NNStyleValue {
        val name = f.list?.firstOrNull()?.keyword ?: return f
        val k = NNStyleValue.Keyword(name)
        return when (name) {
            "drop-shadow" -> NNStyleValue.Lst(listOf(k, NNStyleValue.Num(0.0), NNStyleValue.Num(0.0), NNStyleValue.Num(0.0), NNStyleValue.Color(NNColor.clear)))
            "brightness", "contrast", "opacity", "saturate" -> NNStyleValue.Lst(listOf(k, NNStyleValue.Num(1.0)))
            else -> NNStyleValue.Lst(listOf(k, NNStyleValue.Num(0.0)))
        }
    }

    private fun mix(f: NNStyleValue, g: NNStyleValue, u: Double): NNStyleValue {
        val a = f.list
        val b = g.list
        val name = a?.firstOrNull()?.keyword
        if (a == null || b == null || a.size != b.size || name == null) return if (u < 0.5) f else g
        val out = ArrayList<NNStyleValue>(a.size)
        out.add(a[0])
        for (i in 1 until a.size) {
            val v = a[i]
            val w = b[i]
            out.add(when {
                v is NNStyleValue.Num && w is NNStyleValue.Num -> {
                    val m = v.value + (w.value - v.value) * u
                    // the functions' arguments are not negative (an easing's overshoot is clamped), hue-rotate's and shadow offsets are
                    NNStyleValue.Num(if (name == "hue-rotate" || name == "drop-shadow") m else maxOf(m, 0.0))
                }
                v is NNStyleValue.Color && w is NNStyleValue.Color -> NNStyleValue.Color(v.value.mixed(w.value, 1 - u.coerceIn(0.0, 1.0), "oklab"))
                else -> if (u < 0.5) v else w
            })
        }
        // a drop shadow's blur is not negative either
        if (name == "drop-shadow" && out.size == 5) (out[3] as? NNStyleValue.Num)?.let { out[3] = NNStyleValue.Num(maxOf(it.value, 0.0)) }
        return NNStyleValue.Lst(out)
    }
}

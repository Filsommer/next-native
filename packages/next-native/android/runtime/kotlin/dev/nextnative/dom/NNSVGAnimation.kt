// CSS animations and transitions of SVG content elements (CSS Animations 1 and CSS Transitions 1 on the properties SVG 2
// §'Styling' lists as animatable) for NNLayoutAnimations: the twin of NNSVGAnimation in ios/…/DOM/NNLayoutAnimations.swift.
// An element drawn by its svg has no box or view of its own, so its animated paint and geometry values restyle it each
// frame (the paint path of NNLayoutAnimations, as `filter`'s) and the svg draws again: its signature reads the element's
// computed values (NNInlineSVG). The outer `<svg>` is a box: its own transform and opacity run on its view (NNAnimations).
// Its own file: the JVM tests compile it without the DOM (AnimationTests.kt).
package dev.nextnative.dom

import dev.nextnative.model.NNSwift
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.mixed

internal object NNSVGAnimation {
    val props: List<NNProp> = listOf(NNProp.transform, NNProp.translate, NNProp.rotate, NNProp.scale, NNProp.transformOrigin, NNProp.opacity,
        NNProp.color, NNProp.fill, NNProp.fillOpacity, NNProp.stroke, NNProp.strokeOpacity, NNProp.strokeWidth, NNProp.strokeDasharray,
        NNProp.strokeDashoffset, NNProp.strokeMiterlimit, NNProp.stopColor, NNProp.stopOpacity, NNProp.floodColor, NNProp.floodOpacity,
        NNProp.lightingColor, NNProp.cx, NNProp.cy, NNProp.r, NNProp.rx, NNProp.ry, NNProp.x, NNProp.y, NNProp.width, NNProp.height)
    val set = props.toHashSet()
    /** Values that are not negative (an easing's overshoot is clamped, CSS Values 4 §3: the property's range). */
    private val nonNegative = setOf(NNProp.opacity, NNProp.fillOpacity, NNProp.strokeOpacity, NNProp.stopOpacity, NNProp.floodOpacity,
        NNProp.strokeWidth, NNProp.strokeMiterlimit, NNProp.r, NNProp.rx, NNProp.ry, NNProp.width, NNProp.height)

    /** An element its svg draws (any SVG element but the outer `<svg>`, which is a box), by its tag and its parent's. */
    fun isContent(tag: String, parent: String?): Boolean =
        NNInlineStyle.isSVG(tag) && (tag != "svg" || parent != null && NNInlineStyle.isSVG(parent))

    /** The value between `a` and `b` at `u` by computed value type (CSS Values 4 §3): numbers and lengths of one unit,
     *  `calc(% + px)` mixes, colors in Oklab, lists of the same shape element by element (transform functions of the same
     *  names, the shorter list padded with the other's functions at identity, CSS Transforms 1 §9; dash arrays repeated to
     *  their least common multiple, SVG 2 §13.5.4); null when not interpolable (discrete: it flips half-way). */
    fun interpolate(a: NNStyleValue, b: NNStyleValue, u: Double, p: NNProp): NNStyleValue? {
        if (p == NNProp.strokeDasharray) {
            // computed as written ("6 5", "10px, 5%": NNCSSText), drawn as text (NNSVG dashes)
            val x = dashes(a) ?: return null
            val y = dashes(b) ?: return null
            if (x.isEmpty() || y.isEmpty()) return null
            var g = x.size
            var h = y.size
            while (h > 0) { val t = g % h; g = h; h = t }
            val n = x.size * y.size / g
            val l = mix(NNStyleValue.Lst(List(n) { x[it % x.size] }), NNStyleValue.Lst(List(n) { y[it % y.size] }), u)?.list ?: return null
            return NNStyleValue.Keyword(l.joinToString(" ") { d ->
                when (d) {
                    is NNStyleValue.Percent -> NNSwift.description(maxOf(d.value, 0.0)) + "%"
                    is NNStyleValue.Em -> NNSwift.description(maxOf(d.value, 0.0)) + "em"
                    else -> NNSwift.description(maxOf(d.number ?: 0.0, 0.0))
                }
            })
        }
        val v = when (p) {
            NNProp.transform -> transform(a, b, u)
            NNProp.translate, NNProp.scale, NNProp.rotate -> individual(a, b, p).let { (x, y) -> mix(x, y, u) }
            else -> mix(a, b, u)
        }
        if (v == null || p !in nonNegative) return v
        fun clamp(w: NNStyleValue): NNStyleValue = when {
            w is NNStyleValue.Num -> NNStyleValue.Num(if (p == NNProp.strokeMiterlimit) maxOf(w.value, 1.0) else maxOf(w.value, 0.0))
            w is NNStyleValue.Percent -> NNStyleValue.Percent(maxOf(w.value, 0.0))
            w is NNStyleValue.Em -> NNStyleValue.Em(maxOf(w.value, 0.0))
            else -> w
        }
        return clamp(v)
    }

    private fun mix(a: NNStyleValue, b: NNStyleValue, u: Double): NNStyleValue? {
        fun m(x: Double, y: Double) = x + (y - x) * u
        return when {
            a is NNStyleValue.Num && b is NNStyleValue.Num -> NNStyleValue.Num(m(a.value, b.value))
            a is NNStyleValue.Percent && b is NNStyleValue.Percent -> NNStyleValue.Percent(m(a.value, b.value))
            a is NNStyleValue.Em && b is NNStyleValue.Em -> NNStyleValue.Em(m(a.value, b.value))
            a is NNStyleValue.Viewport && b is NNStyleValue.Viewport && a.height == b.height -> NNStyleValue.Viewport(m(a.value, b.value), a.height)
            a is NNStyleValue.Color && b is NNStyleValue.Color -> NNStyleValue.Color(a.value.mixed(b.value, 1 - u.coerceIn(0.0, 1.0), "oklab"))
            a is NNStyleValue.Keyword && b is NNStyleValue.Keyword && a.value == b.value -> a
            a is NNStyleValue.Lst && b is NNStyleValue.Lst && a.items.size == b.items.size -> {
                val out = ArrayList<NNStyleValue>(a.items.size)
                for (i in a.items.indices) out.add(mix(a.items[i], b.items[i], u) ?: return null)
                NNStyleValue.Lst(out)
            }
            else -> {
                val x = calc(a) ?: return null
                val y = calc(b) ?: return null
                val q = m(x.first, y.first)
                val n = m(x.second, y.second)
                if (q == 0.0) NNStyleValue.Num(n) else if (n == 0.0) NNStyleValue.Percent(q)
                else NNStyleValue.Lst(listOf(NNStyleValue.Percent(q), NNStyleValue.Num(n)))
            }
        }
    }

    /** A dash array's lengths (px, %, em); null for `none` or another unit (discrete). */
    private fun dashes(v: NNStyleValue): List<NNStyleValue>? {
        when (v) {
            is NNStyleValue.Num, is NNStyleValue.Percent, is NNStyleValue.Em -> return listOf(v) // one length ("30" decodes as a number)
            is NNStyleValue.Lst -> return if (v.items.all { it.number != null }) v.items else null
            else -> {}
        }
        val text = (v as? NNStyleValue.Keyword)?.value ?: return null
        if (text == "none") return null
        val out = ArrayList<NNStyleValue>()
        for (t in text.split(' ', ',').filter { it.isNotEmpty() }) {
            out.add(when {
                t.endsWith("%") -> NNStyleValue.Percent(t.dropLast(1).toDoubleOrNull() ?: return null)
                t.endsWith("em") -> NNStyleValue.Em(t.dropLast(2).toDoubleOrNull() ?: return null)
                else -> NNStyleValue.Num((if (t.endsWith("px")) t.dropLast(2) else t).toDoubleOrNull() ?: return null)
            })
        }
        return out
    }

    /** `calc(% + px)` parts of a length. */
    private fun calc(v: NNStyleValue): Pair<Double, Double>? = when (v) {
        is NNStyleValue.Num -> 0.0 to v.value
        is NNStyleValue.Percent -> v.value to 0.0
        is NNStyleValue.Lst -> {
            val q = v.items.getOrNull(0) as? NNStyleValue.Percent
            val n = v.items.getOrNull(1) as? NNStyleValue.Num
            if (v.items.size == 2 && q != null && n != null) q.value to n.value else null
        }
        else -> null
    }

    private fun transform(a: NNStyleValue, b: NNStyleValue, u: Double): NNStyleValue? {
        fun functions(v: NNStyleValue): List<List<NNStyleValue>>? = if (v.keyword == "none") emptyList() else v.list?.mapNotNull { it.list }
        val x = functions(a) ?: return null
        val y = functions(b) ?: return null
        val out = ArrayList<NNStyleValue>()
        for (i in 0 until maxOf(x.size, y.size)) {
            var p = x.getOrNull(i)
            var q = y.getOrNull(i)
            if (p != null && q != null && p.firstOrNull()?.keyword != q.firstOrNull()?.keyword) { val f = p; p = threeD(f, q); q = threeD(q, f) }
            val name = (p ?: q)?.firstOrNull()?.keyword ?: return null
            if ((q ?: p)?.firstOrNull()?.keyword != name) return null
            out.add(mix(NNStyleValue.Lst(p ?: identity(q!!)), NNStyleValue.Lst(q ?: identity(p!!)), u) ?: return null)
        }
        return NNStyleValue.Lst(out)
    }

    /** A 2D translate or scale as its 3D primitive when the other side's function is (a z of 0, a scale's 1). */
    private fun threeD(f: List<NNStyleValue>, like: List<NNStyleValue>): List<NNStyleValue> {
        val a = f.firstOrNull()?.keyword
        val b = like.firstOrNull()?.keyword
        if (a == "translate" && b == "translate3d" && f.size == 3) return listOf(NNStyleValue.Keyword("translate3d"), f[1], f[2], NNStyleValue.Num(0.0))
        if (a == "scale" && b == "scale3d" && f.size == 3) return listOf(NNStyleValue.Keyword("scale3d"), f[1], f[2], NNStyleValue.Num(1.0))
        return f
    }

    /** `translate`, `scale`, `rotate` as a pair of one shape (CSS Transforms 2 §5.1, §9): `none` is the identity in the
     *  other side's shape (a rotation about its axis by 0), a 2D translate or scale is 3D with a z of 0 (a scale's 1). */
    private fun individual(a: NNStyleValue, b: NNStyleValue, p: NNProp): Pair<NNStyleValue, NNStyleValue> {
        if (a.keyword == "none" && b.keyword == "none") return a to b
        if (p == NNProp.rotate) {
            fun zero(other: NNStyleValue): NNStyleValue = other.list?.let { NNStyleValue.Lst(it.dropLast(1) + NNStyleValue.Num(0.0)) } ?: NNStyleValue.Num(0.0)
            return (if (a.keyword == "none") zero(b) else a) to (if (b.keyword == "none") zero(a) else b)
        }
        val unit = NNStyleValue.Num(if (p == NNProp.scale) 1.0 else 0.0)
        val n = maxOf(a.list?.size ?: 0, b.list?.size ?: 0)
        fun padded(v: NNStyleValue): NNStyleValue {
            val l = if (v.keyword == "none") emptyList() else v.list ?: listOf(v)
            return NNStyleValue.Lst(l + List(maxOf(n - l.size, 0)) { unit })
        }
        return padded(a) to padded(b)
    }

    /** A transform function at identity (its name kept; rotate3d keeps its axis). */
    private fun identity(f: List<NNStyleValue>): List<NNStyleValue> {
        val name = f.firstOrNull()?.keyword ?: ""
        if (name == "matrix") return listOf(f[0]) + listOf(1.0, 0.0, 0.0, 1.0, 0.0, 0.0).map { NNStyleValue.Num(it) }
        if (name == "rotate3d" && f.size == 5) return f.subList(0, 4) + NNStyleValue.Num(0.0)
        val one = if (name.startsWith("scale")) 1.0 else 0.0
        return listOf(f[0]) + f.drop(1).map { NNStyleValue.Num(one) }
    }
}

/** A shape's `stroke-dashoffset` animation as its svg's drawing plays it (NNLayoutAnimations.dashTrack; the twin of
 *  NNSVGDashTrack in ios/…/DOM/NNLayoutAnimations.swift): `values`, one iteration's computed values evenly spaced in
 *  time (the direction's reversal applied), from `begin` (the animation clock, NNLayoutAnimations.now: its start +
 *  delay) for `duration` s, `iterations` times (alternating: every other one backwards), filling before `begin`
 *  (`backwards`) and after its end (`forwards`) with the nearest value; outside those, the style's own. The drawing
 *  resolves the values against its viewport and pathLength (NNSVGBuilder) and its view draws the phase of each frame's
 *  time (`phase`, render/NNBoxView), where iOS's Core Animation plays them on the shape layer. */
data class NNSVGDashTrack(val values: List<NNStyleValue>, val begin: Double, val duration: Double, val iterations: Double,
                          val alternate: Boolean, val backwards: Boolean, val forwards: Boolean) {
    /** When it stops changing (infinite: never). */
    val end: Double get() = begin + duration * iterations

    /** The phase at `t` between `phases` (this track's values resolved), linear between them as Core Animation's
     *  keyframes; null: the style's own (before its begin without backwards fill, after its end without forwards). */
    fun phase(phases: FloatArray, t: Double): Float? {
        if (phases.isEmpty()) return null
        val local = t - begin
        val active = duration * iterations
        val overall = when {
            local < 0 -> if (backwards) 0.0 else return null
            local >= active -> if (forwards) iterations else return null
            else -> local / duration
        }
        var iteration = Math.floor(overall)
        var p = overall - iteration
        if (p == 0.0 && overall > 0 && local >= active) { p = 1.0; iteration -= 1 } // the end of the last iteration
        if (alternate && iteration % 2.0 == 1.0) p = 1 - p
        if (phases.size == 1) return phases[0]
        val x = p * (phases.size - 1)
        val i = Math.floor(x).toInt().coerceIn(0, phases.size - 2)
        return phases[i] + (phases[i + 1] - phases[i]) * (x - i).toFloat()
    }
}

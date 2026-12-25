// CSS transforms → a 3×3 matrix, the port of ios/Runtime/DOM/NNTransform.swift: `translate`, `rotate` and `scale` (the
// individual properties Tailwind v4 uses), then the `transform` list, all around `transform-origin` (CSS Transforms 1
// §6, Transforms 2 §5–6), in 3D. Computed on nn-core at layout (it depends on the box's size) in the view's own pixel
// coordinates (origin at its top-left), which is how `View.setAnimationMatrix` (API 29) applies it on the view's
// RenderNode.
//
// 3D (Transforms 2): a box is drawn as a plane, so each box's 4×4 matrix is projected to the 3×3 homography that maps
// its plane (z = 0) onto its parent's (Matrix's perspective row): exact for a flat box. The parent's `perspective`
// (around `perspective-origin`) premultiplies its children's matrices. A parent whose used `transform-style` is
// preserve-3d puts its children in its own 3D rendering context: a child's matrix is accumulated up to the context's
// root (Transforms 2 §6.1) and drawn relative to the parent's projected plane. No depth sorting: the boxes paint in
// document order. `backface-visibility: hidden` hides a box whose accumulated matrix shows its back.

package dev.nextnative.render

import kotlin.math.abs
import dev.nextnative.dom.NNBox
import dev.nextnative.style.NNMatrix4
import dev.nextnative.style.NNTransform3D
import dev.nextnative.style.NNTransform3D.Context
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.tan

object NNTransform {
    /** Whether the style transforms the box at all. */
    fun isIdentity(s: NNComputedStyle): Boolean =
        s[NNProp.translate].list == null && s[NNProp.rotate].number == null && s[NNProp.rotate].list == null && s[NNProp.scale].list == null &&
            (s[NNProp.transform].list ?: emptyList()).isEmpty()

    /** The matrix values (Matrix.getValues order) for a box of `w`×`h` px, null for the identity. `density` turns CSS
     *  lengths into px; `list` replaces the `transform` property (an SVG element's transform attribute); `context` is
     *  the box's 3D context (`context(box)`); `reference` its transform-box when not the border box (`reference(s, box)`). */
    fun matrix(s: NNComputedStyle, w: Float, h: Float, density: Float, list: List<NNStyleValue>? = null, context: Context? = null,
               reference: DoubleArray? = null): FloatArray? {
        if (isIdentity(s) && list.isNullOrEmpty() && context == null) return null
        val local = local(s, w / density.toDouble(), h / density.toDouble(), list, reference)
        val drawn = if (context != null) NNTransform3D.project(local, context) else local.projected
        if (drawn.isIdentity) return null
        return values(drawn, density.toDouble())
    }

    /** Four corners (`pts`: x, y pairs) through matrix values `m` (its affine part), in place (NNLayoutProjection,
     *  NNFormsBridge). */
    fun mapCorners(m: FloatArray, pts: FloatArray) {
        for (i in 0 until 4) {
            val x = pts[i * 2]; val y = pts[i * 2 + 1]
            pts[i * 2] = m[0] * x + m[1] * y + m[2]; pts[i * 2 + 1] = m[3] * x + m[4] * y + m[5]
        }
    }

    /** A drawn (projected) matrix in CSS px as Matrix values in px: D · M · D⁻¹. */
    fun values(d: NNMatrix4, density: Double): FloatArray {
        val m = d.m
        return floatArrayOf(m[0].toFloat(), m[1].toFloat(), (m[3] * density).toFloat(),
            m[4].toFloat(), m[5].toFloat(), (m[7] * density).toFloat(),
            (m[12] / density).toFloat(), (m[13] / density).toFloat(), m[15].toFloat())
    }

    /** A CSS box's reference box for its transform (Transforms 1 §6.1 `transform-box`) in its border box's coordinates
     *  (x, y, width, height, CSS px): the content box for content-box and fill-box; null for the border box (border-box,
     *  stroke-box, view-box, and the invalid padding-box: not a transform-box value, as Chrome). Used padding and borders
     *  (Yoga's), so a % padding counts as laid out. */
    fun reference(s: NNComputedStyle, box: NNBox): DoubleArray? {
        val k = s[NNProp.transformBox].keyword
        if ((k != "content-box" && k != "fill-box") || isIdentity(s)) return null
        val l = box.readLayout() // padding ×4 at 8, border ×4 at 12: left, top, right, bottom
        val e = DoubleArray(4) { (l[12 + it] + l[8 + it]).toDouble() }
        val f = box.layoutFrame
        return doubleArrayOf(e[0], e[1], maxOf(f[2].toDouble() - e[0] - e[2], 0.0), maxOf(f[3].toDouble() - e[1] - e[3], 0.0))
    }

    /** The box's own matrix in its coordinates (CSS px, origin top-left), `transform-origin` folded in; `reference` the
     *  transform-box when it is not the border box (`reference(s, box)`: its size resolves the percentages, its origin
     *  moves `transform-origin`). */
    fun local(s: NNComputedStyle, bw: Double, bh: Double, list: List<NNStyleValue>? = null, reference: DoubleArray? = null): NNMatrix4 {
        val w = reference?.get(2) ?: bw
        val h = reference?.get(3) ?: bh
        var m = NNMatrix4.identity
        s[NNProp.translate].list?.let { t ->
            if (t.size >= 2) m = m * NNMatrix4.translate(length(t[0], w), length(t[1], h), if (t.size > 2) length(t[2], 0.0) else 0.0)
        }
        val r = s[NNProp.rotate]
        r.number?.let { deg -> m = m * NNMatrix4.rotate(0.0, 0.0, 1.0, deg) }
        r.list?.let { l -> if (l.size == 4) m = m * NNMatrix4.rotate(l[0].number ?: 0.0, l[1].number ?: 0.0, l[2].number ?: 0.0, l[3].number ?: 0.0) }
        s[NNProp.scale].list?.let { f ->
            if (f.size == 2) m = m * NNMatrix4.scale(f[0].number ?: 1.0, f[1].number ?: 1.0)
            else if (f.size == 3) m = m * NNMatrix4.scale(f[0].number ?: 1.0, f[1].number ?: 1.0, f[2].number ?: 1.0)
        }
        for (fn in list ?: s[NNProp.transform].list ?: emptyList()) m = m * function(fn, w, h)
        if (m.isIdentity) return m
        // a matrix that is not invertible does not display the box (Transforms 1 §6; `scale: 1 1 0` too, which the
        // projection to its plane would keep)
        if (abs(m.determinant) < 1e-12) return NNMatrix4.scale(0.0, 0.0, 0.0)
        val origin = s[NNProp.transformOrigin].list ?: emptyList()
        val ox = (reference?.get(0) ?: 0.0) + if (origin.size >= 2) length(origin[0], w) else w / 2
        val oy = (reference?.get(1) ?: 0.0) + if (origin.size >= 2) length(origin[1], h) else h / 2
        val oz = if (origin.size > 2) length(origin[2], 0.0) else 0.0
        return NNMatrix4.translate(ox, oy, oz) * m * NNMatrix4.translate(-ox, -oy, -oz)
    }

    /** A box's 3D context from its parent box: null when the parent has no perspective and no preserve-3d and the box
     *  does not hide its back (the common case: the matrix is the box's own). Frames in CSS px (`layoutFrame`). */
    fun context(box: NNBox): Context? {
        val s = box.style ?: return null
        val hidden = s[NNProp.backfaceVisibility].keyword == "hidden"
        val parent = box.parentBox
        val ps = parent?.style
        if (parent == null || ps == null) return if (hidden) Context(NNMatrix4.identity, NNMatrix4.identity, 0.0, 0.0, true, preserves3D(s)) else null
        val preserves = preserves3D(ps)
        val perspective = perspectiveMatrix(ps, parent.layoutFrame[2].toDouble(), parent.layoutFrame[3].toDouble())
        if (!hidden && !preserves && perspective == null) return null
        val f = box.layoutFrame
        return Context(if (preserves) accumulated(parent) else NNMatrix4.identity, perspective ?: NNMatrix4.identity,
            f[0].toDouble(), f[1].toDouble(), hidden, hidden && preserves3D(s))
    }

    /** A preserve-3d box with `backface-visibility: hidden` showing its back: its own painting is hidden, its 3D-context
     *  children still draw (NNTransform3D.project). */
    fun hidesOwnPainting(box: NNBox): Boolean {
        val s = box.style ?: return false
        if (s[NNProp.backfaceVisibility].keyword != "hidden" || s[NNProp.transformStyle].keyword != "preserve-3d") return false
        val f = box.layoutFrame
        return NNTransform3D.hidesOwnPainting(local(s, maxOf(f[2], 0f).toDouble(), maxOf(f[3], 0f).toDouble()), context(box))
    }

    /** The box's matrix relative to the root of its 3D rendering context. */
    private fun accumulated(box: NNBox, depth: Int = 0): NNMatrix4 {
        val s = box.style ?: return NNMatrix4.identity
        val f = box.layoutFrame
        val own = NNMatrix4.translate(f[0].toDouble(), f[1].toDouble()) * local(s, maxOf(f[2], 0f).toDouble(), maxOf(f[3], 0f).toDouble())
        val parent = box.parentBox
        val ps = parent?.style ?: return own
        val p = perspectiveMatrix(ps, parent.layoutFrame[2].toDouble(), parent.layoutFrame[3].toDouble()) ?: NNMatrix4.identity
        return (if (depth < 32 && preserves3D(ps)) accumulated(parent, depth + 1) else NNMatrix4.identity) * p * own
    }

    /** The perspective matrix of a box (Transforms 2 §6.2), null without `perspective`. */
    fun perspectiveMatrix(s: NNComputedStyle, w: Double, h: Double): NNMatrix4? {
        val d = s[NNProp.perspective].number ?: return null
        val o = s[NNProp.perspectiveOrigin].list ?: emptyList()
        val ox = if (o.size == 2) length(o[0], w) else w / 2
        val oy = if (o.size == 2) length(o[1], h) else h / 2
        return NNMatrix4.translate(ox, oy) * NNMatrix4.perspective(maxOf(d, 1.0)) * NNMatrix4.translate(-ox, -oy) // `perspective: 0` is 1px (Transforms 2 §6.2)
    }

    /** Whether a box's style reaches its children's matrices: `perspective` or `transform-style: preserve-3d`. */
    fun affectsChildren(s: NNComputedStyle?): Boolean =
        s != null && (s[NNProp.perspective].number != null || s[NNProp.transformStyle].keyword == "preserve-3d")

    /** The used `transform-style` is preserve-3d: grouping properties flatten (Transforms 2 §6.1: overflow other than
     *  visible or clip, opacity, filter, clip-path, mask). */
    fun preserves3D(s: NNComputedStyle): Boolean {
        if (s[NNProp.transformStyle].keyword != "preserve-3d") return false
        val overflows = listOf(s[NNProp.overflowX].keyword, s[NNProp.overflowY].keyword).all { it == null || it == "visible" || it == "clip" }
        return overflows && (s[NNProp.opacity].number ?: 1.0) >= 1 && (s[NNProp.filter].list ?: emptyList()).isEmpty() &&
            s[NNProp.clipPath] == NNStyleValue.Keyword("none") && s[NNProp.mask] == NNStyleValue.Keyword("none") && s[NNProp.maskImage].list == null
    }

    fun length(v: NNStyleValue, basis: Double): Double = when (v) {
        is NNStyleValue.Num -> v.value
        is NNStyleValue.Percent -> v.value / 100 * basis
        // min()/max() of a percentage (NNCSSText.translation)
        is NNStyleValue.Lst -> if (v.items.firstOrNull() is NNStyleValue.Keyword) NNEnvLength.resolve(v, basis) ?: 0.0
            else v.items.fold(0.0) { s, p -> s + length(p, basis) } // `calc(100% + 4px)` (NNCSSText.plain)
        else -> 0.0
    }

    /** One normalized function of NNCSSText (`["translate", x, y]`, `["rotate", deg]`…). */
    private fun function(fn: NNStyleValue, w: Double, h: Double): NNMatrix4 {
        val parts = fn.list ?: return NNMatrix4.identity
        val name = parts.firstOrNull()?.keyword ?: return NNMatrix4.identity
        val n = parts.drop(1).map { it.number ?: 0.0 }
        return when {
            name == "translate" && parts.size == 3 -> NNMatrix4.translate(length(parts[1], w), length(parts[2], h))
            name == "translate3d" && parts.size == 4 -> NNMatrix4.translate(length(parts[1], w), length(parts[2], h), length(parts[3], 0.0))
            name == "rotate" && n.size == 1 -> NNMatrix4.rotate(0.0, 0.0, 1.0, n[0])
            name == "rotate3d" && n.size == 4 -> NNMatrix4.rotate(n[0], n[1], n[2], n[3])
            name == "scale" && n.size == 2 -> NNMatrix4.scale(n[0], n[1])
            name == "scale3d" && n.size == 3 -> NNMatrix4.scale(n[0], n[1], n[2])
            name == "perspective" && n.size == 1 -> NNMatrix4.perspective(n[0])
            name == "skew" && n.size == 2 -> NNMatrix4.identity.also {
                it.m[1] = tan(Math.toRadians(n[0])) // x' = x + tan(ax)·y
                it.m[4] = tan(Math.toRadians(n[1])) // y' = y + tan(ay)·x
            }
            name == "matrix" && n.size == 6 -> NNMatrix4(doubleArrayOf(n[0], n[2], 0.0, n[4], n[1], n[3], 0.0, n[5], 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0))
            name == "matrix3d" && n.size == 16 -> NNMatrix4(DoubleArray(16) { n[(it % 4) * 4 + it / 4] }) // column-major
            else -> NNMatrix4.identity
        }
    }

}

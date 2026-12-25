// The 4×4 matrix math of CSS 3D transforms (render/NNTransform, dom/NNAnimations; the twin of the matrix part of
// ios/Runtime/DOM/NNTransform.swift), in the core so the JVM harness compiles it with NNAnimations.

package dev.nextnative.style

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/** A 4×4 matrix in CSS's convention (column vectors, `m[row * 4 + col]`), CSS px. */
class NNMatrix4(@JvmField val m: DoubleArray) {
    val isIdentity: Boolean get() = m.contentEquals(IDENTITY)
    override fun equals(other: Any?) = other is NNMatrix4 && other.m.contentEquals(m)
    override fun hashCode() = m.contentHashCode()
    override fun toString() = m.joinToString(",")

    operator fun times(b: NNMatrix4): NNMatrix4 {
        val r = DoubleArray(16)
        for (i in 0 until 4) for (j in 0 until 4) { var s = 0.0; for (k in 0 until 4) s += m[i * 4 + k] * b.m[k * 4 + j]; r[i * 4 + j] = s }
        return NNMatrix4(r)
    }

    /** The homography mapping the plane z = 0 through the matrix (rows x, y, w; columns x, y, 1), as a 4×4 that keeps z. */
    /** The 4×4 determinant (Laplace expansion by 2×2 minors of the top and bottom rows). */
    val determinant: Double get() {
        val a = m
        val s0 = a[0] * a[5] - a[4] * a[1]; val s1 = a[0] * a[6] - a[4] * a[2]; val s2 = a[0] * a[7] - a[4] * a[3]
        val s3 = a[1] * a[6] - a[5] * a[2]; val s4 = a[1] * a[7] - a[5] * a[3]; val s5 = a[2] * a[7] - a[6] * a[3]
        val c5 = a[10] * a[15] - a[14] * a[11]; val c4 = a[9] * a[15] - a[13] * a[11]; val c3 = a[9] * a[14] - a[13] * a[10]
        val c2 = a[8] * a[15] - a[12] * a[11]; val c1 = a[8] * a[14] - a[12] * a[10]; val c0 = a[8] * a[13] - a[12] * a[9]
        return s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0
    }

    val projected: NNMatrix4 get() = NNMatrix4(doubleArrayOf(m[0], m[1], 0.0, m[3], m[4], m[5], 0.0, m[7], 0.0, 0.0, 1.0, 0.0, m[12], m[13], 0.0, m[15]))

    /** The inverse of a projected matrix (its 3×3 homography), null when singular (a plane seen edge-on). */
    val projectedInverse: NNMatrix4? get() {
        val a = m[0]; val b = m[1]; val c = m[3]; val d = m[4]; val e = m[5]; val f = m[7]; val g = m[12]; val h = m[13]; val i = m[15]
        val det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
        if (abs(det) <= 1e-12) return null
        val k = 1 / det
        return NNMatrix4(doubleArrayOf((e * i - f * h) * k, (c * h - b * i) * k, 0.0, (b * f - c * e) * k,
            (f * g - d * i) * k, (a * i - c * g) * k, 0.0, (c * d - a * f) * k,
            0.0, 0.0, 1.0, 0.0,
            (d * h - e * g) * k, (b * g - a * h) * k, 0.0, (a * e - b * d) * k))
    }

    /** Whether the plane shows its back (Chromium's `IsBackFaceVisible`: the inverse's m33 is negative). */
    val isBackFaceVisible: Boolean get() {
        fun det3(r: IntArray, c: IntArray): Double {
            fun x(i: Int, j: Int) = m[r[i] * 4 + c[j]]
            return x(0, 0) * (x(1, 1) * x(2, 2) - x(1, 2) * x(2, 1)) - x(0, 1) * (x(1, 0) * x(2, 2) - x(1, 2) * x(2, 0)) +
                x(0, 2) * (x(1, 0) * x(2, 1) - x(1, 1) * x(2, 0))
        }
        val cof22 = det3(intArrayOf(0, 1, 3), intArrayOf(0, 1, 3))
        var det = 0.0
        for (j in 0 until 4) {
            val cols = (0 until 4).filter { it != j }.toIntArray()
            det += (if (j % 2 == 0) 1 else -1) * m[j] * det3(intArrayOf(1, 2, 3), cols)
        }
        if (abs(det) <= 1e-12) return false
        return cof22 / det < 0
    }

    companion object {
        private val IDENTITY = doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)
        val identity: NNMatrix4 get() = NNMatrix4(IDENTITY.copyOf())
        fun translate(x: Double, y: Double, z: Double = 0.0) = NNMatrix4(doubleArrayOf(1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z, 0.0, 0.0, 0.0, 1.0))
        fun scale(x: Double, y: Double, z: Double = 1.0) = NNMatrix4(doubleArrayOf(x, 0.0, 0.0, 0.0, 0.0, y, 0.0, 0.0, 0.0, 0.0, z, 0.0, 0.0, 0.0, 0.0, 1.0))
        /** `rotate3d(x, y, z, deg)` (Transforms 2 §12): clockwise looking along the axis towards the origin, y down. */
        fun rotate(x: Double, y: Double, z: Double, deg: Double): NNMatrix4 {
            val len = sqrt(x * x + y * y + z * z)
            if (len <= 0) return identity
            val u = x / len; val v = y / len; val w = z / len; val a = Math.toRadians(deg)
            val c = cos(a); val s = sin(a); val t = 1 - c
            return NNMatrix4(doubleArrayOf(t * u * u + c, t * u * v - s * w, t * u * w + s * v, 0.0,
                t * u * v + s * w, t * v * v + c, t * v * w - s * u, 0.0,
                t * u * w - s * v, t * v * w + s * u, t * w * w + c, 0.0,
                0.0, 0.0, 0.0, 1.0))
        }
        /** `perspective(d)`: d below 1px is 1px (Transforms 2 §12), 0 is `none` (NNCSSText parses a length as at least 1px). */
        fun perspective(d: Double): NNMatrix4 {
            if (d == 0.0) return identity
            val p = identity
            p.m[14] = -1 / maxOf(d, 1.0)
            return p
        }
    }
}

object NNTransform3D {
    /** What a box's 3D matrix needs from its parent (`context`): null when the parent adds nothing. */
    /** `preserves`: the box keeps a 3D rendering context for its own children (its used transform-style is preserve-3d). */
    class Context(val base: NNMatrix4, val perspective: NNMatrix4, val offsetX: Double, val offsetY: Double, val backfaceHidden: Boolean,
                  val preserves: Boolean = false) {
        override fun equals(other: Any?) = other is Context && other.base == base && other.perspective == perspective &&
            other.offsetX == offsetX && other.offsetY == offsetY && other.backfaceHidden == backfaceHidden && other.preserves == preserves
        override fun hashCode() = base.hashCode() * 31 + perspective.hashCode()
        override fun toString() = "$base|$perspective|$offsetX|$offsetY|$backfaceHidden|$preserves"
    }

    /** The drawn matrix of a box whose local matrix is `local`, relative to its parent's plane (CSS px). A hidden back
     *  hides a flat box with its (flattened) children: scale 0. A preserve-3d box's children are in the 3D context, each
     *  facing its own way (Transforms 2 §6.1, Chrome): its plane stays and only its own painting goes (`hidesOwnPainting`). */
    fun project(local: NNMatrix4, c: Context): NNMatrix4 {
        val o = NNMatrix4.translate(c.offsetX, c.offsetY)
        val accumulated = c.base * c.perspective * o * local
        if (c.backfaceHidden && !c.preserves && accumulated.isBackFaceVisible) return NNMatrix4.scale(0.0, 0.0)
        val inverse = if (c.base.isIdentity) null else c.base.projected.projectedInverse
        if (inverse == null) return (NNMatrix4.translate(-c.offsetX, -c.offsetY) * c.perspective * o * local).projected
        return NNMatrix4.translate(-c.offsetX, -c.offsetY) * inverse * accumulated.projected
    }

    /** A context in CSS px as px (`d` px per CSS px): D · M · D⁻¹ with D = scale(d, d, d). */
    fun contextPx(c: Context, d: Double): Context {
        fun px(x: NNMatrix4) = NNMatrix4(DoubleArray(16) { i ->
            val r = i / 4; val col = i % 4
            x.m[i] * (if (r < 3) d else 1.0) / (if (col < 3) d else 1.0)
        })
        return Context(px(c.base), px(c.perspective), c.offsetX * d, c.offsetY * d, c.backfaceHidden, c.preserves)
    }

    /** A preserve-3d box with `backface-visibility: hidden` showing its back: its own painting is hidden, not its children. */
    fun hidesOwnPainting(local: NNMatrix4, c: Context?): Boolean =
        c != null && c.backfaceHidden && c.preserves && (c.base * c.perspective * NNMatrix4.translate(c.offsetX, c.offsetY) * local).isBackFaceVisible

}

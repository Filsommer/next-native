// Port of ios/Runtime/Style/NNColorMath.swift (lockstep:).
// Color math the runtime needs after the cascade: `color-mix()` over element-local vars (Tailwind's `/50` alpha
// modifiers on shadow, ring and text-shadow colors), OKLab interpolation of gradients, and the CSS filter color
// matrices (Filter Effects 1 §12). The converter resolves everything else at build time.
//
// Transcendental functions use StrictMath (fdlibm): identical results on the host JVM and on ART. Darwin's libm may
// differ from it in the last bit, so the style golden dumps round computed numbers (android/tests/README.md).

package dev.nextnative.style

private fun linear(c: Double): Double =
    if (Math.abs(c) <= 0.04045) c / 12.92 else (if (c < 0) -1.0 else 1.0) * StrictMath.pow((Math.abs(c) + 0.055) / 1.055, 2.4)

private fun gamma(c: Double): Double =
    if (Math.abs(c) > 0.0031308) (if (c < 0) -1.0 else 1.0) * (1.055 * StrictMath.pow(Math.abs(c), 1 / 2.4) - 0.055) else 12.92 * c

private fun clamp(v: Double): Double = minOf(1.0, maxOf(0.0, v))

/** Linear sRGB components (P3 colors converted; may lie outside 0…1). */
internal val NNColor.linearSRGB: DoubleArray
    get() {
        val r = linear(this.r)
        val g = linear(this.g)
        val b = linear(this.b)
        if (!displayP3) return doubleArrayOf(r, g, b)
        return doubleArrayOf(1.2249401 * r - 0.2249404 * g, -0.0420569 * r + 1.0420571 * g, -0.0196376 * r - 0.0786361 * g + 1.0982735 * b)
    }

/** The sRGB color closest per channel (P3 colors outside sRGB are clipped). */
internal val NNColor.clippedToSRGB: NNColor
    get() {
        val c = linearSRGB
        return NNColor(clamp(gamma(c[0])), clamp(gamma(c[1])), clamp(gamma(c[2])), a)
    }

/** From linear sRGB: an sRGB color when in gamut, else Display P3 (unclipped outside it), like the converter. */
internal fun colorFromLinearSRGB(c: DoubleArray, alpha: Double): NNColor {
    val eps = 0.0005
    if (c.all { it >= -eps && it <= 1 + eps }) return NNColor(clamp(gamma(c[0])), clamp(gamma(c[1])), clamp(gamma(c[2])), alpha)
    val p0 = 0.8224621 * c[0] + 0.177538 * c[1]
    val p1 = 0.0331941 * c[0] + 0.9668058 * c[1]
    val p2 = 0.0170827 * c[0] + 0.0723974 * c[1] + 0.9105199 * c[2]
    val inP3 = doubleArrayOf(p0, p1, p2).all { it >= -eps && it <= 1 + eps }
    fun f(v: Double) = if (inP3) clamp(gamma(v)) else gamma(v)
    return NNColor(f(p0), f(p1), f(p2), alpha, displayP3 = true)
}

internal val NNColor.oklab: DoubleArray
    get() {
        val c = linearSRGB
        val r = c[0]
        val g = c[1]
        val b = c[2]
        val l = StrictMath.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        val m = StrictMath.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        val s = StrictMath.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return doubleArrayOf(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s)
    }

internal fun colorFromOklab(lab: DoubleArray, alpha: Double): NNColor {
    val bigL = lab[0]
    val a = lab[1]
    val b = lab[2]
    val l = StrictMath.pow(bigL + 0.3963377774 * a + 0.2158037573 * b, 3.0)
    val m = StrictMath.pow(bigL - 0.1055613458 * a - 0.0638541728 * b, 3.0)
    val s = StrictMath.pow(bigL - 0.0894841775 * a - 1.2914855480 * b, 3.0)
    return colorFromLinearSRGB(doubleArrayOf(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s), alpha)
}

/** CIE XYZ (D65 white) → sRGB, or Display P3 outside it (`color(xyz-d65 …)`, and Lab through D50). */
internal fun colorFromXyzD65(c: DoubleArray, alpha: Double): NNColor =
    colorFromLinearSRGB(doubleArrayOf(3.2409699419045226 * c[0] - 1.537383177570094 * c[1] - 0.4986107602930034 * c[2],
        -0.9692436362808796 * c[0] + 1.8759675015077202 * c[1] + 0.04155505740717559 * c[2],
        0.05563007969699366 * c[0] - 0.20397695888897652 * c[1] + 1.0569715142428786 * c[2]), alpha)

/** CIE XYZ (D50 white): Bradford-adapted to D65 (CSS Color 4 §18). */
internal fun colorFromXyzD50(c: DoubleArray, alpha: Double): NNColor =
    colorFromXyzD65(doubleArrayOf(0.955473421488075 * c[0] - 0.02309845494876471 * c[1] + 0.06325924320057072 * c[2],
        -0.0283697093338637 * c[0] + 1.0099953980813041 * c[1] + 0.021041441191917323 * c[2],
        0.012314014864481998 * c[0] - 0.020507649298898964 * c[1] + 1.330365926242124 * c[2]), alpha)

/** `color(a98-rgb | prophoto-rgb | rec2020 r g b)` (CSS Color 4 §10.5–10.7): the space's transfer function, then its
 *  primaries to XYZ (prophoto-rgb's are D50). null for another space. */
internal fun colorFromPredefined(space: String, c: DoubleArray, alpha: Double): NNColor? {
    fun times(m: DoubleArray, v: DoubleArray) = doubleArrayOf(m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2])
    return when (space) {
        "a98-rgb" -> colorFromXyzD65(times(doubleArrayOf(0.5766690429101305, 0.1855582379065463, 0.1882286462349947, 0.29734497525053605,
            0.6273635662554661, 0.0752914584939979, 0.02703136138641234, 0.07068885253582723, 0.9913375368376388),
            DoubleArray(3) { Math.copySign(StrictMath.pow(Math.abs(c[it]), 563.0 / 256), c[it]) }), alpha)
        "prophoto-rgb" -> colorFromXyzD50(times(doubleArrayOf(0.7977666449006423, 0.13518129740053308, 0.0313477341283922, 0.2880748288194013,
            0.711835234241873, 0.00008993693872564, 0.0, 0.0, 0.8251046025104602),
            DoubleArray(3) { if (Math.abs(c[it]) <= 16.0 / 512) c[it] / 16 else Math.copySign(StrictMath.pow(Math.abs(c[it]), 1.8), c[it]) }), alpha)
        "rec2020" -> {
            val a = 1.09929682680944; val b = 0.018053968510807
            colorFromXyzD65(times(doubleArrayOf(0.6369580483012914, 0.14461690358620832, 0.1688809751641721, 0.2627002120112671,
                0.6779980715188708, 0.05930171646986196, 0.0, 0.028072693049087428, 1.060985057710791),
                DoubleArray(3) { if (Math.abs(c[it]) < b * 4.5) c[it] / 4.5 else Math.copySign(StrictMath.pow((Math.abs(c[it]) + a - 1) / a, 1 / 0.45), c[it]) }), alpha)
        }
        else -> null
    }
}

/** CIE Lab (D50, CSS Color 4 §9.3): L 0…100. Next's CSS lowers `oklch()` to a hex fallback plus `lab()` under
 *  `@supports (color: lab(0% 0 0))`, so a var's CSS text can be either; apps write it in inline styles too. */
internal fun colorFromLab(lab: DoubleArray, alpha: Double): NNColor {
    val bigL = lab[0]
    val k = 24389.0 / 27
    val e = 216.0 / 24389
    val f1 = (bigL + 16) / 116
    val f0 = lab[1] / 500 + f1
    val f2 = f1 - lab[2] / 200
    val x = if (f0 * f0 * f0 > e) f0 * f0 * f0 else (116 * f0 - 16) / k
    val y = if (bigL > k * e) f1 * f1 * f1 else bigL / k
    val z = if (f2 * f2 * f2 > e) f2 * f2 * f2 else (116 * f2 - 16) / k
    return colorFromXyzD50(doubleArrayOf(x * 0.3457 / 0.3585, y, z * (1 - 0.3457 - 0.3585) / 0.3585), alpha)
}

/** `color-mix(in <space>, self p1, other p2)` with premultiplied alpha (CSS Color 5 §2); p1 + p2 = 1 here, the
 *  caller applies the alpha multiplier when the percentages sum to less than 100%. */
/** The color's channels in a space, as a relative color's channel keywords read them (CSS Color 5 §4.1): \`rgb\`
 *  r g b 0…255, \`hsl\` h s l and \`hwb\` h w b (degrees, 0…100), \`lab\`/\`lch\` (L 0…100), \`oklab\`/\`oklch\` (L 0…1), and
 *  \`color()\`'s spaces (r g b 0…1; x y z), each with \`alpha\`. Unclipped: a P3 color has sRGB channels outside 0…1.
 *  null for an unknown space. */
internal fun NNColor.channels(space: String): Map<String, Double>? {
    fun times(m: DoubleArray, v: DoubleArray) = doubleArrayOf(m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2])
    fun polar(a: Double, b: Double): DoubleArray {
        var h = StrictMath.atan2(b, a) * 180 / Math.PI
        if (h < 0) h += 360.0
        return doubleArrayOf(Math.sqrt(a * a + b * b), h)
    }
    val lin = linearSRGB
    val xyz65 = times(doubleArrayOf(0.41239079926595934, 0.357584339383878, 0.1804807884018343, 0.21263900587151027, 0.715168678767756,
        0.07219231536073371, 0.01933081871559182, 0.11919477979462598, 0.9505321522496607), lin)
    fun xyz50() = times(doubleArrayOf(1.0479297925449969, 0.022946870601609652, -0.05019226628920524, 0.02962780877005599, 0.9904344267538799,
        -0.017073799063418826, -0.009243040646204504, 0.015055191490298152, 0.7518742814281371), xyz65)
    fun lab(): DoubleArray {
        val d = xyz50()
        val e = 216.0 / 24389
        val k = 24389.0 / 27
        fun f(v: Double) = if (v > e) StrictMath.cbrt(v) else (k * v + 16) / 116
        val f0 = f(d[0] / (0.3457 / 0.3585))
        val f1 = f(d[1])
        val f2 = f(d[2] / ((1 - 0.3457 - 0.3585) / 0.3585))
        return doubleArrayOf(116 * f1 - 16, 500 * (f0 - f1), 200 * (f1 - f2))
    }
    fun sign(x: Double) = if (x < 0) -1.0 else 1.0
    val srgb = doubleArrayOf(gamma(lin[0]), gamma(lin[1]), gamma(lin[2]))
    val c = HashMap<String, Double>()
    c["alpha"] = a
    when (space) {
        "rgb", "rgba" -> { c["r"] = srgb[0] * 255; c["g"] = srgb[1] * 255; c["b"] = srgb[2] * 255 }
        "hsl", "hsla", "hwb" -> {
            val r = srgb[0]; val g = srgb[1]; val b = srgb[2]
            val hi = maxOf(r, g, b); val lo = minOf(r, g, b); val l = (hi + lo) / 2; val d = hi - lo
            var h = 0.0; var sat = 0.0
            if (d != 0.0) {
                sat = if (l == 0.0 || l == 1.0) 0.0 else (hi - l) / minOf(l, 1 - l)
                h = if (hi == r) (g - b) / d + (if (g < b) 6 else 0) else if (hi == g) (b - r) / d + 2 else (r - g) / d + 4
                h *= 60
            }
            if (sat < 0) { h += 180; sat = Math.abs(sat) }
            if (h >= 360) h -= 360
            if (space == "hwb") { c["h"] = h; c["w"] = lo * 100; c["b"] = (1 - hi) * 100 } else { c["h"] = h; c["s"] = sat * 100; c["l"] = l * 100 }
        }
        "lab", "lch" -> {
            val v = lab()
            if (space == "lab") { c["l"] = v[0]; c["a"] = v[1]; c["b"] = v[2] } else { val p = polar(v[1], v[2]); c["l"] = v[0]; c["c"] = p[0]; c["h"] = p[1] }
        }
        "oklab", "oklch" -> {
            val v = oklab
            if (space == "oklab") { c["l"] = v[0]; c["a"] = v[1]; c["b"] = v[2] } else { val p = polar(v[1], v[2]); c["l"] = v[0]; c["c"] = p[0]; c["h"] = p[1] }
        }
        "xyz", "xyz-d65", "xyz-d50" -> {
            val v = if (space == "xyz-d50") xyz50() else xyz65
            c["x"] = v[0]; c["y"] = v[1]; c["z"] = v[2]
        }
        else -> {
            val v: DoubleArray = when (space) {
                "srgb" -> srgb
                "srgb-linear" -> lin
                "display-p3", "display-p3-linear" -> {
                    val p = times(doubleArrayOf(2.4934969119414263, -0.9313836179191242, -0.40271078445071684, -0.8294889695615749, 1.7626640603183465,
                        0.023624685841943587, 0.03584583024378447, -0.07617238926804182, 0.9568845240076872), xyz65)
                    if (space == "display-p3") doubleArrayOf(gamma(p[0]), gamma(p[1]), gamma(p[2])) else p
                }
                "a98-rgb" -> {
                    val p = times(doubleArrayOf(2.0415879038107465, -0.5650069742788596, -0.34473135077832956, -0.9692436362808795, 1.8759675015077202,
                        0.04155505740717557, 0.013444280632031142, -0.11836239223101838, 1.0151749943912054), xyz65)
                    fun g(x: Double) = sign(x) * StrictMath.pow(Math.abs(x), 256.0 / 563)
                    doubleArrayOf(g(p[0]), g(p[1]), g(p[2]))
                }
                "prophoto-rgb" -> {
                    val p = times(doubleArrayOf(1.3457868816471583, -0.25557208737979464, -0.05110186497554526, -0.5446307051249019, 1.5082477428451468,
                        0.02052744743642139, 0.0, 0.0, 1.2119675456389452), xyz50())
                    fun g(x: Double) = if (Math.abs(x) >= 1.0 / 512) sign(x) * StrictMath.pow(Math.abs(x), 1 / 1.8) else 16 * x
                    doubleArrayOf(g(p[0]), g(p[1]), g(p[2]))
                }
                "rec2020" -> {
                    val p = times(doubleArrayOf(1.716651187971268, -0.355670783776392, -0.253366281373660, -0.666684351832489, 1.616481236634939,
                        0.0157685458139111, 0.017639857445311, -0.042770613257809, 0.942103121235474), xyz65)
                    val al = 1.09929682680944
                    val be = 0.018053968510807
                    fun g(x: Double) = if (Math.abs(x) > be) sign(x) * (al * StrictMath.pow(Math.abs(x), 0.45) - (al - 1)) else 4.5 * x
                    doubleArrayOf(g(p[0]), g(p[1]), g(p[2]))
                }
                else -> return null
            }
            c["r"] = v[0]; c["g"] = v[1]; c["b"] = v[2]
        }
    }
    return c
}

internal fun NNColor.mixed(other: NNColor, p1: Double, space: String, method: String = "shorter"): NNColor {
    val p2 = 1 - p1
    val alpha = a * p1 + other.a * p2
    if (!(alpha > 0)) return NNColor.clear
    // transparent contributes nothing once premultiplied: the mix keeps the other color (exact in any space)
    if (other.a == 0.0) return copy(a = alpha)
    if (a == 0.0) return other.copy(a = alpha)
    fun mix(x: DoubleArray, y: DoubleArray) = doubleArrayOf((x[0] * a * p1 + y[0] * other.a * p2) / alpha,
        (x[1] * a * p1 + y[1] * other.a * p2) / alpha, (x[2] * a * p1 + y[2] * other.a * p2) / alpha)
    return when (space) {
        "srgb" -> if (!displayP3 && !other.displayP3) {
            val c = mix(doubleArrayOf(r, g, b), doubleArrayOf(other.r, other.g, other.b))
            NNColor(c[0], c[1], c[2], alpha)
        } else {
            // a Display P3 color mixes by its extended sRGB channels (its own are P3's), and the mix stays unclipped
            fun srgb(x: NNColor) = x.linearSRGB.let { l -> doubleArrayOf(gamma(l[0]), gamma(l[1]), gamma(l[2])) }
            val c = mix(srgb(this), srgb(other))
            colorFromLinearSRGB(doubleArrayOf(linear(c[0]), linear(c[1]), linear(c[2])), alpha)
        }
        "srgb-linear" -> colorFromLinearSRGB(mix(linearSRGB, other.linearSRGB), alpha)
        "oklab" -> colorFromOklab(mix(oklab, other.oklab), alpha) // Tailwind's
        else -> mixedChannels(other, p1, alpha, space, method) ?: colorFromOklab(mix(oklab, other.oklab), alpha)
    }
}

private val MIX_POLAR = mapOf("hsl" to (listOf("h", "s", "l") to 0), "hwb" to (listOf("h", "w", "b") to 0),
    "lch" to (listOf("l", "c", "h") to 2), "oklch" to (listOf("l", "c", "h") to 2))

/** The other interpolation spaces (CSS Color 4 §12): each color's channels in the space (as a relative color reads
 *  them), premultiplied by alpha but the hue; a polar space's hue by its interpolation method (§12.4: shorter by
 *  default), a powerless hue (no chroma) taking the other color's (§12.2); then the space's color function. */
private fun NNColor.mixedChannels(other: NNColor, p1: Double, alpha: Double, space: String, method: String): NNColor? {
    val polar = MIX_POLAR[space]
    val keys = polar?.first ?: if (space == "lab") listOf("l", "a", "b") else if (space.startsWith("xyz")) listOf("x", "y", "z") else listOf("r", "g", "b")
    if (space == "display-p3-linear") return null
    val x = channels(space) ?: return null
    val y = other.channels(space) ?: return null
    fun powerless(c: Map<String, Double>): Boolean = when (space) {
        "hsl" -> (c["s"] ?: 0.0) < 1e-4
        "hwb" -> (c["w"] ?: 0.0) + (c["b"] ?: 0.0) >= 100 - 1e-4
        "lch" -> (c["c"] ?: 0.0) < 1e-3
        else -> (c["c"] ?: 0.0) < 1e-5 // oklch
    }
    val p2 = 1 - p1
    val out = ArrayList<Double>()
    for ((i, k) in keys.withIndex()) {
        var u = x[k] ?: return null
        var v = y[k] ?: return null
        if (polar != null && polar.second == i) {
            if (powerless(x) && !powerless(y)) u = v else if (powerless(y) && !powerless(x)) v = u
            val d = v - u
            when (method) {
                "longer" -> if (d > 0 && d < 180) u += 360 else if (d > -180 && d <= 0) v += 360
                "increasing" -> if (v < u) v += 360
                "decreasing" -> if (u < v) u += 360
                else -> if (d > 180) u += 360 else if (d < -180) v += 360
            }
            val m = (u * p1 + v * p2) % 360
            out.add(if (m < 0) m + 360 else m)
        } else {
            out.add((u * a * p1 + v * other.a * p2) / alpha)
        }
    }
    val tokens: List<NNCSSText.Token> = out.map { NNCSSText.Token.Number(it, "") } + listOf(NNCSSText.Token.Op('/'), NNCSSText.Token.Number(alpha, ""))
    val fn = if (polar != null || space == "lab") NNCSSText.Token.Function(space, listOf(tokens))
        else NNCSSText.Token.Function("color", listOf(listOf<NNCSSText.Token>(NNCSSText.Token.Ident(space)) + tokens))
    return NNCSSText.color(fn, NNColor.black)
}

/** A CSS filter color matrix: rgb' = M · [r g b 1] and a' = a · alpha (Filter Effects 1 §12, applied to sRGB values).
 *  A colour goes through the functions one after the other, each result clamped to [0, 1] as each filter primitive's is
 *  (`brightness(1.25) contrast(1.5)`: the brightened channels clip before the contrast); `m` is their product, unclamped
 *  (raster pictures and backdrops take it as one matrix). */
class NNColorMatrix internal constructor(
    /** Row-major 3×4. */
    internal val m: DoubleArray,
    internal val alpha: Double,
    /** The functions' own matrices in order (12 numbers then alpha each), when there are two or more. */
    internal val stages: List<DoubleArray> = emptyList(),
) {
    val isIdentity: Boolean get() = this == identity

    override fun equals(other: Any?): Boolean {
        if (other !is NNColorMatrix || other.alpha != alpha || other.m.size != m.size || other.stages.size != stages.size) return false
        for (i in m.indices) if (m[i] != other.m[i]) return false
        for (i in stages.indices) if (!stages[i].contentEquals(other.stages[i])) return false
        return true
    }

    override fun hashCode(): Int = m.size

    private val stageList: List<DoubleArray> get() = stages.ifEmpty { listOf(m + alpha) }

    /** `this` applied after `first`. */
    internal fun after(first: NNColorMatrix): NNColorMatrix {
        if (first.isIdentity) return this
        if (isIdentity) return first
        val p = composed(first)
        return NNColorMatrix(p.m, p.alpha, first.stageList + stageList)
    }

    private fun composed(first: NNColorMatrix): NNColorMatrix {
        val out = DoubleArray(12)
        for (row in 0 until 3) {
            for (col in 0 until 4) {
                var v = if (col == 3) m[row * 4 + 3] else 0.0
                for (k in 0 until 3) v += m[row * 4 + k] * first.m[k * 4 + col]
                out[row * 4 + col] = v
            }
        }
        return NNColorMatrix(out, alpha * first.alpha)
    }

    /** Stored in the computed style as 13 numbers (NNProp.colorFilter), then 13 per stage when there are stages. */
    internal val value: NNStyleValue get() =
        NNStyleValue.Lst((m.toList() + alpha + stages.flatMap { it.toList() }).map { NNStyleValue.Num(it) })

    /** Filters work on sRGB values (as Chrome composites them): wide-gamut colors are clipped to sRGB first. */
    fun apply(color: NNColor): NNColor {
        if (isIdentity) return color
        var c = if (color.displayP3) color.clippedToSRGB else color
        for (s in stageList) {
            c = NNColor(clamp(s[0] * c.r + s[1] * c.g + s[2] * c.b + s[3]),
                clamp(s[4] * c.r + s[5] * c.g + s[6] * c.b + s[7]),
                clamp(s[8] * c.r + s[9] * c.g + s[10] * c.b + s[11]),
                c.a * s[12])
        }
        return c
    }

    companion object {
        val identity = NNColorMatrix(doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0), 1.0)

        /** The matrix of one filter function (`["grayscale", 1]`…); null for blur and drop-shadow. */
        internal fun function(name: String, v: Double): NNColorMatrix? {
            val lr = 0.2126
            val lg = 0.7152
            val lb = 0.0722
            var alpha = 1.0
            val m: DoubleArray = when (name) {
                "grayscale", "saturate" -> {
                    val s = if (name == "grayscale") 1 - minOf(v, 1.0) else v
                    doubleArrayOf(lr + (1 - lr) * s, lg - lg * s, lb - lb * s, 0.0,
                        lr - lr * s, lg + (1 - lg) * s, lb - lb * s, 0.0,
                        lr - lr * s, lg - lg * s, lb + (1 - lb) * s, 0.0)
                }
                "sepia" -> {
                    val s = 1 - minOf(v, 1.0)
                    doubleArrayOf(0.393 + 0.607 * s, 0.769 - 0.769 * s, 0.189 - 0.189 * s, 0.0,
                        0.349 - 0.349 * s, 0.686 + 0.314 * s, 0.168 - 0.168 * s, 0.0,
                        0.272 - 0.272 * s, 0.534 - 0.534 * s, 0.131 + 0.869 * s, 0.0)
                }
                "hue-rotate" -> {
                    val c = StrictMath.cos(v * Math.PI / 180)
                    val s = StrictMath.sin(v * Math.PI / 180)
                    doubleArrayOf(0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0.0,
                        0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283, 0.0,
                        0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0.0)
                }
                "invert" -> {
                    val k = minOf(v, 1.0)
                    doubleArrayOf(1 - 2 * k, 0.0, 0.0, k, 0.0, 1 - 2 * k, 0.0, k, 0.0, 0.0, 1 - 2 * k, k)
                }
                "brightness" -> doubleArrayOf(v, 0.0, 0.0, 0.0, 0.0, v, 0.0, 0.0, 0.0, 0.0, v, 0.0)
                "contrast" -> {
                    val o = 0.5 - 0.5 * v
                    doubleArrayOf(v, 0.0, 0.0, o, 0.0, v, 0.0, o, 0.0, 0.0, v, o)
                }
                "opacity" -> {
                    alpha = minOf(v, 1.0)
                    identity.m.copyOf()
                }
                else -> return null
            }
            return NNColorMatrix(m, alpha)
        }

        /** Matrix of a filter list (color functions only, in order). */
        fun fromFilters(filters: List<NNStyleValue>): NNColorMatrix {
            var acc = identity
            for (f in filters) {
                val parts = f.list ?: continue
                val name = parts.firstOrNull()?.keyword ?: continue
                val v = parts.drop(1).firstOrNull()?.number ?: continue
                val fm = function(name, v) ?: continue
                acc = fm.after(acc)
            }
            return acc
        }

        internal fun fromValue(value: NNStyleValue): NNColorMatrix? {
            val l = value.list ?: return null
            if (l.size < 13 || l.size % 13 != 0) return null
            val n = l.mapNotNull { it.number }
            if (n.size != l.size) return null
            return NNColorMatrix(n.subList(0, 12).toDoubleArray(), n[12], (13 until n.size step 13).map { n.subList(it, it + 13).toDoubleArray() })
        }
    }
}

/** The CSS named colors (CSS Color 4 §6.1), the one table for runtime CSS text: inline styles (`background: "white"`,
 *  `linear-gradient(red, rebeccapurple)`), SVG presentation attributes and files (`fill="steelblue"`). The converter's
 *  colors arrive resolved; a converter test checks this table (and its Swift twin) against lightningcss's. */
internal val namedColors: Map<String, NNColor> by lazy {
    val words = (
        "aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc " +
        "bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a " +
        "burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed " +
        "cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b " +
        "darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b " +
        "darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a " +
        "darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 " +
        "darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff " +
        "firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff " +
        "gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 " +
        "hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa " +
        "lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 " +
        "lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 " +
        "lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 " +
        "lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 " +
        "magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 " +
        "mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a " +
        "mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 " +
        "moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 " +
        "orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee " +
        "palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd " +
        "powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 " +
        "saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d " +
        "silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa " +
        "springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 " +
        "violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32").split(' ')
    val m = HashMap<String, NNColor>()
    var i = 0
    while (i + 1 < words.size) { NNColor.fromHex("#" + words[i + 1])?.let { m[words[i]] = it }; i += 2 }
    m
}

/** `hsl()` (CSS Color 4 §7): hue in degrees, saturation and lightness 0…1. */
internal fun colorFromHsl(h: Double, sat: Double, light: Double, alpha: Double): NNColor {
    val hue = ((h % 360) + 360) % 360
    val s = minOf(1.0, maxOf(0.0, sat))
    val l = minOf(1.0, maxOf(0.0, light))
    fun f(n: Double): Double {
        val k = (n + hue / 30) % 12
        return l - s * minOf(l, 1 - l) * maxOf(-1.0, minOf(k - 3, 9 - k, 1.0))
    }
    return NNColor(f(0.0), f(8.0), f(4.0), alpha)
}

/** `hwb()` (CSS Color 4 §8): the hue's pure color with whiteness and blackness 0…1 (a gray when they sum to 1 or more). */
internal fun colorFromHwb(h: Double, white: Double, black: Double, alpha: Double): NNColor {
    val w = minOf(1.0, maxOf(0.0, white))
    val b = minOf(1.0, maxOf(0.0, black))
    if (w + b >= 1) { val g = w / (w + b); return NNColor(g, g, g, alpha) }
    val c = colorFromHsl(h, 1.0, 0.5, alpha)
    return NNColor(c.r * (1 - w - b) + w, c.g * (1 - w - b) + w, c.b * (1 - w - b) + w, alpha)
}

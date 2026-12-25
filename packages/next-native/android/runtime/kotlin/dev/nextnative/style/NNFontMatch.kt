// The face-matching half of ios/Runtime/Style/NNFontRegistry.swift (lockstep:). The
// loading half is CoreText there and `Typeface.Builder` / `Font.Builder` on Android (the text layer, phase A2): both pick
// the face here, then clamp the weight into it for the `wght` variation.

package dev.nextnative.style

object NNFontMatch {
    /** CSS font matching (Fonts 4 §5.2): the width first ([stretchRank]), then the style, then the weight ([weightRank]).
     *  Null without faces. */
    fun select(faces: List<NNFontFace>, weight: Double, italic: Boolean, stretch: Double = 100.0): NNFontFace? =
        faces.minByOrNull { score(it, weight, italic, stretch) }

    /** The `wdth` variation value for `stretch` in `face` (CSS Fonts 4 §7.2), null when neither asks for one (a normal
     *  width of a face with one width). The Swift twin is in NNFontRegistry.font. */
    fun variationWidth(face: NNFontFace, stretch: Double): Double? =
        if (stretch == 100.0 && face.stretch.start == face.stretch.endInclusive) null
        else minOf(maxOf(stretch, face.stretch.start), face.stretch.endInclusive)

    /** The `wght` variation value for `weight` in `face`. */
    fun variationWeight(face: NNFontFace, weight: Double): Double =
        minOf(maxOf(weight, face.weight.start), face.weight.endInclusive)

    /** Whether the face needs a synthesized oblique (italic requested, the face is upright). */
    fun synthesizesOblique(face: NNFontFace, italic: Boolean): Boolean = italic && !face.italic

    /** Whether the face needs a synthesized bold (CSS Fonts 4 §5.3, as Blink: a weight of 600 or more from a face whose
     *  weights end below 600; NNFontRegistry.synthesizesBold). */
    fun synthesizesBold(face: NNFontFace, weight: Double): Boolean = weight >= 600 && face.weight.endInclusive < 600

    private fun score(face: NNFontFace, weight: Double, italic: Boolean, stretch: Double): Double =
        weightRank(variationWeight(face, weight), weight) + (if (face.italic == italic) 0.0 else 10_000.0) +
            stretchRank(minOf(maxOf(stretch, face.stretch.start), face.stretch.endInclusive), stretch) * 100_000.0

    /** CSS Fonts 4 §5.2's width order as a score (lower first) of a face's nearest width `w` (in its range): for a desired
     *  width of 100 % or less the narrower ones first (nearest first), then the wider ones; above 100 % the wider ones
     *  first. The Swift twin is NNFontRegistry.stretchRank. */
    fun stretchRank(w: Double, d: Double): Double =
        (if (d <= 100) (if (w <= d) 0.0 else 1_000.0) else (if (w >= d) 0.0 else 1_000.0)) + Math.abs(w - d)

    /** CSS Fonts 4 §5.2's weight order as a score (lower first) of a face's nearest weight `w` (in its range) for the
     *  desired `d`: for 400–500 the weights from it up to 500 (nearest first), then the lighter ones, then those above
     *  500; below 400 the lighter ones first; above 500 the heavier ones first (a 400 + 700 family at 600: its 700).
     *  The Swift twin is NNFontRegistry.weightRank. */
    fun weightRank(w: Double, d: Double): Double {
        val group = if (d in 400.0..500.0) (if (w >= d && w <= 500) 0 else if (w < d) 1 else 2)
            else if (d < 400) (if (w <= d) 0 else 1) else (if (w >= d) 0 else 1)
        return group * 1_000.0 + Math.abs(w - d)
    }
}

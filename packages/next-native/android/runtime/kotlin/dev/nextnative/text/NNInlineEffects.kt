// Effects on inline boxes (CSS Masking 1 §3–7, Filter Effects 1 §5, Compositing 1 §3.2), the twin of
// ios/Runtime/DOM/NNInlineEffects.swift: an inline box with a `clip-path`, a `mask-image`, a `filter` that is more than
// colour functions (blur(), drop-shadow(), url()), a `mix-blend-mode` or an `opacity` below 1 is a stacking context, painted after the line's
// other content (CSS 2.1 Appendix E step 8): its content (backgrounds, borders, shadows, text) is drawn as a layer of its
// own over the union of its fragments (Laid.drawEffect), clipped against its first fragment's border box (Blink's and
// Gecko's reference box of a broken inline), masked over the fragments' bounding box, filtered (a RenderNode's RenderEffect; url(): the SVG filter graph on a picture of it), blended
// and faded (the group's opacity: overlapping fragments, a background under the text).
// The colour functions of `filter` are already in the colours (NNComputedStyle.colorMatrix).
//
// Not modelled (as on iOS): an effect inside another one (drawn in the outer one's layer without its own), url() mask
// images (gradients only), url() clip paths and SVG <mask>s on an inline box. Without RenderEffect (API < 31, a software
// canvas) blur() and drop-shadow() are not drawn (the content is).

package dev.nextnative.text

import android.graphics.RenderEffect
import android.graphics.Shader
import dev.nextnative.render.NNClipShape
import dev.nextnative.render.NNColors
import dev.nextnative.render.NNGradient
import dev.nextnative.render.NNSVGBoxEffects
import dev.nextnative.render.NNSVGRefKey
import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.abs
import kotlin.math.max

internal object NNInlineEffects {
    private fun fn(f: NNStyleValue): String? = (f.list?.firstOrNull() as? NNStyleValue.Keyword)?.value

    /** Whether an inline box with style `s` paints as a layer of its own. */
    fun applies(s: NNComputedStyle): Boolean {
        val clip = s[NNProp.clipPath].keyword
        if (clip != null && clip != "none" && !clip.startsWith("url(")) return true
        if (s[NNProp.maskImage].list.orEmpty().any { it is NNStyleValue.Obj }) return true
        if (s[NNProp.mixBlendMode].keyword.let { it != null && it != "normal" } || (s[NNProp.opacity].number ?: 1.0) < 1.0) return true
        return s[NNProp.filter].list.orEmpty().any { fn(it) in setOf("blur", "drop-shadow", "url") }
    }

    /** What Laid.drawEffect needs of effect `e` over its fragments' union `rect` (px, the layout's coordinates):
     *  nn-core, at layout. */
    fun draw(e: NNTextLayout.Effect, rect: FloatArray, first: FloatArray, density: Float, document: dev.nextnative.dom.NNDocument?): NNTextLayout.EffectDraw {
        val s = e.style
        val w = rect[2] - rect[0]
        val h = rect[3] - rect[1]
        fun css(p: NNProp) = (s[p].number ?: 0.0).toFloat()
        // clip-path: a basic shape or a box against the first fragment (as NNBoxView.clipShape), px from the union's corner
        val clip = s[NNProp.clipPath].keyword?.takeIf { it != "none" && !it.startsWith("url(") }?.let { text ->
            val fw = first[2] - first[0]; val fh = first[3] - first[1]
            val r = css(NNProp.borderTopLeftRadius)
            val rx = minOf(r, fw / density / 2); val ry = minOf(r, fh / density / 2)
            val box = NNClipShape.Box(fw / density, fh / density,
                floatArrayOf(css(NNProp.borderTopWidth), css(NNProp.borderRightWidth), css(NNProp.borderBottomWidth), css(NNProp.borderLeftWidth)),
                floatArrayOf(css(NNProp.paddingTop), css(NNProp.paddingRight), css(NNProp.paddingBottom), css(NNProp.paddingLeft)),
                floatArrayOf(css(NNProp.marginTop), css(NNProp.marginRight), css(NNProp.marginBottom), css(NNProp.marginLeft)),
                FloatArray(8) { if (it % 2 == 0) rx else ry })
            NNClipShape.path(text, box)?.also { it.transform(android.graphics.Matrix().apply { setScale(density, density); postTranslate(first[0] - rect[0], first[1] - rect[1]) }) }
        }
        // mask-image gradients over the reference box (bottom layer first)
        val masks = s[NNProp.maskImage].list.orEmpty().filter { it is NNStyleValue.Obj && it.members["type"]?.keyword != "url" }
            .mapNotNull { NNGradient.draw(it, w, h, NNColorMatrix.identity, density) }.takeIf { it.isNotEmpty() }
        // blur() and drop-shadow(), in list order (the colour functions are in the colours)
        val filters = ArrayList<NNTextLayout.EffectFilter>()
        var pad = 0f
        for (f in s[NNProp.filter].list.orEmpty()) {
            val p = f.list ?: continue
            when (fn(f)) {
                "blur" -> { val sigma = ((p.getOrNull(1)?.number ?: 0.0) * density).toFloat(); filters.add(NNTextLayout.EffectFilter(false, 0f, 0f, sigma, 0)); pad += 3 * sigma }
                "drop-shadow" -> if (p.size == 5) {
                    val c = p[4].color ?: continue
                    val x = ((p[1].number ?: 0.0) * density).toFloat(); val y = ((p[2].number ?: 0.0) * density).toFloat()
                    val sigma = ((p[3].number ?: 0.0) * density / 2).toFloat()
                    filters.add(NNTextLayout.EffectFilter(true, x, y, sigma, NNColors.argb(s.colorMatrix.apply(c))))
                    pad += max(abs(x), abs(y)) + 3 * sigma
                }
            }
        }
        // filter: url(#f): the document's SVG filter, its node built here for the reference box (CSS px)
        val svg = if (document == null) null else NNSVGRefKey.of(s, document.svgFilesLoaded) { document.svgElement(it) }
            ?.takeIf { it.filters }?.let { NNSVGBoxEffects.build(document, it, s, w / density, h / density) }?.takeIf { it.node?.filters?.isNotEmpty() == true }
        return NNTextLayout.EffectDraw(e.chip.start, e.chip.end, rect, clip, masks, filters, pad,
            dev.nextnative.render.NNPaint.blendMode(s[NNProp.mixBlendMode].keyword), svg, density, (s[NNProp.opacity].number ?: 1.0).toFloat())
    }

    /** The RenderEffect of `filters` (EffectDraw.filters): each function over what the earlier ones made (API 31+). */
    fun renderEffect(filters: List<NNTextLayout.EffectFilter>): RenderEffect? {
        var effect: RenderEffect? = null // null: the source
        for (f in filters) {
            if (!f.drop) {
                if (f.sigma <= 0f) continue
                val r = NNColors.skiaRadius(f.sigma * 2) // CSS blur(r): σ = r (NNBoxView.updateBlur)
                effect = if (effect == null) RenderEffect.createBlurEffect(r, r, Shader.TileMode.DECAL) else RenderEffect.createBlurEffect(r, r, effect, Shader.TileMode.DECAL)
            } else { // drop-shadow (NNBoxView.drawFiltered): the alpha in the shadow's colour, blurred, offset, under the source
                val source = effect ?: RenderEffect.createOffsetEffect(0f, 0f)
                val tint = android.graphics.PorterDuffColorFilter(f.color, android.graphics.PorterDuff.Mode.SRC_IN)
                var shadow = if (effect == null) RenderEffect.createColorFilterEffect(tint) else RenderEffect.createColorFilterEffect(tint, effect)
                if (f.sigma > 0) NNColors.skiaRadius(f.sigma * 2).let { shadow = RenderEffect.createBlurEffect(it, it, shadow, Shader.TileMode.DECAL) }
                shadow = RenderEffect.createOffsetEffect(f.x, f.y, shadow)
                effect = RenderEffect.createBlendModeEffect(shadow, source, android.graphics.BlendMode.SRC_OVER)
            }
        }
        return effect
    }
}

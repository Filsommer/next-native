// What a box paints, decided on nn-core from its computed style (the decisions of NNBoxView.apply and
// NNBoxView+Effects in ios/Runtime/DOM) and handed to main in a mount transaction: an immutable record, so the view
// only draws. Lengths in CSS px (dp); colors are ARGB with the element's filter color matrix already applied.

package dev.nextnative.render

import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainment
import dev.nextnative.style.NNMaterial
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue

/** One box-shadow (Tailwind rings are spread shadows). */
class NNShadow(@JvmField val x: Float, @JvmField val y: Float, @JvmField val blur: Float, @JvmField val spread: Float, @JvmField val color: Int)

class NNPaint private constructor(
    @JvmField val background: Int,
    /** Each corner's horizontal and vertical radius, CSS px (top-left x, y, top-right x, y, bottom-right, bottom-left);
     *  see [radiusValues] for percentages. */
    @JvmField val radii: FloatArray,
    /** top, right, bottom, left */
    @JvmField val borderWidths: FloatArray,
    @JvmField val borderColors: IntArray,
    /** Per side (top, right, bottom, left). */
    @JvmField val borderStyles: Array<String>,
    @JvmField val shadows: Array<NNShadow>,
    @JvmField val insetShadows: Array<NNShadow>,
    @JvmField val outlineWidth: Float,
    @JvmField val outlineOffset: Float,
    @JvmField val outlineColor: Int,
    @JvmField val outlineStyle: String,
    @JvmField val opacity: Float,
    @JvmField val visible: Boolean,
    /** CSS painting order among siblings: positioned boxes above in-flow ones, then by z-index (0 = in flow). */
    @JvmField val zOrder: Float,
    /** overflow other than visible: children are clipped to the box (its rounded border box). */
    @JvmField val clips: Boolean,
    /** overflow auto|scroll: 1 horizontal, 2 vertical, 3 both; 4: its scrollbars hidden (NNComputedStyle.hidesScrollbars);
     *  `overscroll-behavior` (render/NNScrollLatch): 8 x contain, 16 x none, 32 y contain, 64 y none. */
    @JvmField val scroll: Int,
    /** `filter: blur()` radius (σ). */
    @JvmField val blur: Float,
    /** 4×5 color matrix for raster images (filter color functions), null when identity. */
    @JvmField val imageColorMatrix: FloatArray?,
    @JvmField val objectFit: String,
    /** `object-position` when not centred: x %, x CSS px, y %, y CSS px (CSS Images 3 §5.5); null: centred. */
    @JvmField val objectPosition: FloatArray?,
    @JvmField val pointerEventsNone: Boolean,
    /** `background-clip` of the background color (the last layer's): the painting area's inset from the border box, CSS
     *  px (top, right, bottom, left); null for border-box. */
    @JvmField val backgroundInset: FloatArray? = null,
    /** The background color's painting area is its last layer's border area (`background-clip: border-area`). */
    @JvmField val colorBorderArea: Boolean = false,
    /** The bleed inset (`bleedInset`) holds with translucent border sides: they are drawn composited over the opaque
     *  background colour (NNBoxView.drawBorders). */
    @JvmField val bleedOver: Boolean = false,
    /** The box makes a stacking context (`isStackingContext`): children with a negative z-index paint above its own
     *  painting; otherwise below it (NNBoxView.dispatchDraw). */
    @JvmField val stackingContext: Boolean = true,
    /** CSS `backdrop-filter` (render/NNBackdrop, API 31+): its `blur()` (σ, CSS px; 0 without one) and its color
     *  functions as a 4×5 ColorMatrix (null when identity); `hasBackdrop` when either draws something. */
    @JvmField val backdropBlur: Float = 0f,
    @JvmField val backdropMatrix: FloatArray? = null,
    /** `clip-path` with a basic shape or a geometry box (render/NNClipShape), null without one (`none`, SVG's `url()`),
     *  and the padding and margins it may resolve against (CSS px: top, right, bottom, left, then the margins). */
    @JvmField val clipPath: String? = null,
    @JvmField val clipInsets: FloatArray? = null,
    /** The legacy `clip` of an absolutely positioned box as a rect() shape (NNClipShape.legacyClip), null without one. */
    @JvmField val legacyClip: String? = null,
    /** The axes a clipping box clips (NNClipView): 3 both; 1 only x, 2 only y (`overflow-x: clip` with a visible y:
     *  `clip` does not turn the other axis into a scroll container, CSS Overflow 3 §3.1). */
    @JvmField val clipAxes: Int = 3,
    /** Where a clipping box clips its content, as insets from its border box (CSS px: top, right, bottom, left): its
     *  padding box, for `clip` and paint containment its `overflow-clip-margin` box (negative: outside the border box). */
    @JvmField val overflowClipInsets: FloatArray? = null,
    /** `corner-shape` (CSS Borders 4 §5.3): each corner's superellipse parameter (top-left, top-right, bottom-right,
     *  bottom-left), null when a rounded corner is not shaped (all round): render/NNCornerShape draws the edges. */
    @JvmField val cornerShapes: DoubleArray? = null,
    /** `background-clip: text` (Backgrounds 4 §2.1): the background shows through the box's glyphs only. */
    @JvmField val clipText: Boolean = false,
    /** `mix-blend-mode` (Compositing 1 §5), null for normal: the box composited with what is below it by the mode. */
    @JvmField val blendMode: android.graphics.BlendMode? = null,
    /** A stacking context with a box blending inside it (NNDocument): an isolated group (§3.2). */
    @JvmField val isolatesBlending: Boolean = false,
    /** `background-blend-mode` per CSS layer index (null for normal), null when every layer is normal. */
    @JvmField val backgroundBlendModes: Array<android.graphics.BlendMode?>? = null,
    /** `mask-mode` (alpha, luminance) and `mask-composite` per CSS mask layer, as listed (empty: the initial values). */
    @JvmField val maskModes: List<String?> = emptyList(),
    @JvmField val maskComposites: List<String?> = emptyList(),
    /** The radii as computed, in [radii]'s order, when one is not plain px: a percentage (or a %/px sum, min()/max() of
     *  one) of the border box's width or height, which NNBoxView.fittedRadii resolves (CSS Backgrounds 3 §5.1). */
    @JvmField val radiusValues: Array<NNStyleValue>? = null,
    /** `filter: drop-shadow()`s in list order (x, y, blur radius in CSS px, the color with the matrix applied; spread 0),
     *  null without one (NNBoxView.drawFiltered). */
    @JvmField val dropShadows: List<NNShadow>? = null,
    /** A side's `inset`/`outset`/`groove`/`ridge` shade (side, the shading style): of the computed colour, then through
     *  the filter's colour matrix, as Chrome (NNBorders.swift); null without such a side ([borderColors] shaded as they are). */
    @JvmField val borderShade: ((Int, String) -> Int)? = null,
    /** Filter Effects 2 §3 (Backdrop Root): NNComputedStyle.isBackdropRoot. */
    @JvmField val backdropRoot: Boolean = false,
    /** `overflow: hidden` without auto/scroll on either axis: a scroll container the user does not scroll, the
     *  scrollport of sticky boxes inside it (NNPositioning.clipsAsScroller; app/NNScreen.updateSticky). */
    @JvmField val clipPort: Boolean = false,
    /** An inline-level box (`display: inline*`): its parent's outside marker paints below it (NNBoxView.drawChild). */
    @JvmField val inlineLevel: Boolean = false,
    /** Its pictures are scaled without smoothing (`image-rendering: pixelated` or `crisp-edges`, CSS Images 3 §5.4:
     *  nearest neighbour up and down, as Chrome draws both). iOS: NNComputedStyle.pixelated. */
    @JvmField val pixelated: Boolean = false,
    /** The pans a touch on the box may start (`touch-action`, render/NNScrollLatch's NNTouchAction.pans). */
    @JvmField val touchPans: Int = NNTouchAction.ALL,
) {
    val hasBackdrop: Boolean get() = backdropBlur > 0 || backdropMatrix != null
    /** Corner `i` is rounded: both its radii can be above 0. */
    fun rounded(i: Int): Boolean {
        val v = radiusValues ?: return radii[i * 2] > 0 && radii[i * 2 + 1] > 0
        return v[i * 2].number != 0.0 && v[i * 2 + 1].number != 0.0
    }
    val hasRadii: Boolean get() = rounded(0) || rounded(1) || rounded(2) || rounded(3)
    /** The element is a carousel's viewport (`$nnCarousel`, NNCarousel): set by NNBox.paint. */
    /** A collapsed table border's half (NNTable): its dashes are the whole border's, twice the width it paints
     *  (Blink paints the collapsed border once, at its full width). */
    @JvmField var dashScale = 1f
    /** A collapsed table border's half (NNTable): drawn square, while the radius still rounds the background,
     *  box-shadow, outline and clip (Chrome 158; CSS Backgrounds 3 §5.4). Swift twin: NNBoxView.squaresBorder. */
    @JvmField var squareBorders = false
    /** `visibility: hidden` on a container box with element children (NNBox.paint): the box hides only its own painting
     *  and takes no touches; its child boxes inherit the value and hide themselves, so a `visibility: visible`
     *  descendant shows (CSS 2.1 §11.2). Swift twin: NNBoxView.visibilityHidesOwn. */
    @JvmField var ownHidden = false
    /** A `visibility: hidden` text box with a `visibility: visible` inline inside (NNBox.paint; ownHidden too): its text
     *  still draws, each run with its own visibility (a hidden run's paint is clear), and a visible run takes touches.
     *  Swift twin: NNBoxView.visibilityShowsRuns. */
    @JvmField var showsRuns = false
    @JvmField var carousel: NNCarouselSpec? = null
    /** `--native-look: platform`: the platform widget drawn over the box (render/NNPlatformLook): set by NNBox.paint. */
    @JvmField var look: NNLookSpec? = null
    /** A scroll container's CSS scroll snap, a snap area's alignment (NNSnapScroller): set by NNBox.paint. */
    @JvmField var snap: NNSnapSpec? = null
    @JvmField var snapArea: NNSnapArea? = null
    @JvmField var modalDepth = 0

    val hasBorder: Boolean get() = borderWidths[0] > 0 || borderWidths[1] > 0 || borderWidths[2] > 0 || borderWidths[3] > 0
    val uniformRadii: Boolean get() {
        // one circular px radius (not elliptical radii or percentages: an ellipse unless the box is square)
        if (cornerShapes != null || radiusValues != null) return false
        var r = -1f
        for (i in 0 until 4) if (rounded(i)) {
            val v = radii[i * 2]
            if (v != radii[i * 2 + 1] || (r >= 0 && r != v)) return false
            r = v
        }
        return true
    }

    companion object {
        val NONE = NNPaint(0, FloatArray(8), FloatArray(4), IntArray(4), Array(4) { "none" }, emptyArray(), emptyArray(), 0f, 0f, 0, "none",
            1f, true, 0f, false, 0, 0f, null, "fill", null, false)

        /** Whether the box makes a stacking context (CSS 2.1 §9.9.1, Compositing 1 §3.1, Transforms 1 §2, Masking 1 §5,
         *  Will Change §2.1), the port of NNBoxView.isStackingContext (iOS): a positioned box with a z-index, a flex or grid
         *  item with one, a fixed or sticky box, opacity below 1, a transform, a filter, `isolation: isolate`, a
         *  `clip-path` or `mask`, layout or paint containment (`contain`); not a query container (`container-type`
         *  applies no layout containment: Chrome 156 paints its negative z-index children below its background). The converter (and NNInlineStyle) keep the ones not drawn natively as
         *  `isolation: isolate`: `will-change` of such a property, `mix-blend-mode`, `clip-path` and `mask` shapes.
         *  `animated`: an animation or transition of such a property is current (NNBox.animatesStacking, Web Animations 1
         *  §5.4.6). */
        fun isStackingContext(s: NNComputedStyle, flexOrGridItem: Boolean, animated: Boolean): Boolean {
            val position = s[NNProp.position].keyword ?: "static"
            if (animated || position == "fixed" || position == "sticky" || (position != "static" || flexOrGridItem) && s[NNProp.zIndex].number != null) return true
            return (s[NNProp.opacity].number ?: 1.0) < 1 || !NNTransform.isIdentity(s) || !(s[NNProp.filter].list ?: emptyList()).isEmpty() ||
                s[NNProp.perspective].number != null || s[NNProp.transformStyle].keyword == "preserve-3d" || s[NNProp.mixBlendMode].keyword != "normal" ||
                !(s[NNProp.backdropFilter].list ?: emptyList()).isEmpty() || s[NNProp.isolation].keyword == "isolate" ||
                s[NNProp.clipPath] != NONE_KEYWORD || s[NNProp.mask] != NONE_KEYWORD ||
                NNContainment.isContainer(s.containment())
        }
        private val NONE_KEYWORD = NNStyleValue.Keyword("none")

        /** `root`: the document's root box, or a <body> whose background is the canvas's (it paints none of its own):
         *  negative z-index children paint above its painting. `flexOrGridItem`: its z-index applies though static. */
        /** `alpha`: an atomic inline's inline ancestors' opacity (NNBox.inlineAlpha), multiplied into its own. */
        /** Compositing and Blending 1: a CSS blend mode as android.graphics.BlendMode, null for `normal`. */
        fun blendMode(mode: String?): android.graphics.BlendMode? = when (mode) {
            "multiply" -> android.graphics.BlendMode.MULTIPLY
            "screen" -> android.graphics.BlendMode.SCREEN
            "overlay" -> android.graphics.BlendMode.OVERLAY
            "darken" -> android.graphics.BlendMode.DARKEN
            "lighten" -> android.graphics.BlendMode.LIGHTEN
            "color-dodge" -> android.graphics.BlendMode.COLOR_DODGE
            "color-burn" -> android.graphics.BlendMode.COLOR_BURN
            "hard-light" -> android.graphics.BlendMode.HARD_LIGHT
            "soft-light" -> android.graphics.BlendMode.SOFT_LIGHT
            "difference" -> android.graphics.BlendMode.DIFFERENCE
            "exclusion" -> android.graphics.BlendMode.EXCLUSION
            "hue" -> android.graphics.BlendMode.HUE
            "saturation" -> android.graphics.BlendMode.SATURATION
            "color" -> android.graphics.BlendMode.COLOR
            "luminosity" -> android.graphics.BlendMode.LUMINOSITY
            "plus-lighter" -> android.graphics.BlendMode.PLUS
            else -> null
        }

        /** `onCanvas`: a <body> whose background images are the canvas's (NNDocument.canvasBackground): the root draws them over
         *  the canvas colour (the window's), so the body's box draws no colour over them (NNBoxView.swift paintsOnCanvas). */
        fun from(s: NNComputedStyle, root: Boolean = false, flexOrGridItem: Boolean = false, alpha: Float = 1f, isolatesBlending: Boolean = false,
                 animated: Boolean = false, onCanvas: Boolean = false, clippedChildZ: Float? = null): NNPaint {
            val matrix = s.colorMatrix
            fun color(v: NNStyleValue): Int = v.color?.let { NNColors.argb(matrix.apply(it)) } ?: 0
            // the native material (SPEC §10.2): Android has no Liquid Glass nor system materials: CSS `backdrop-filter`
            // is drawn below the CSS background (render/NNBackdrop, API 31+; below that the background alone, as a
            // browser without the feature shows it); a Reduce Transparency fill replaces both
            val material = s.material
            val backdrop = if (material.kind == NNMaterial.Kind.SOLID) emptyList() else s[NNProp.backdropFilter].list ?: emptyList()
            val background = when (material.kind) {
                NNMaterial.Kind.SOLID -> material.color?.let { NNColors.argb(matrix.apply(it)) } ?: 0
                else -> if (onCanvas) 0 else color(s[NNProp.backgroundColor])
            }
            // each corner's radii: one length, or `{x, y}` (elliptical)
            val corners = Array<NNStyleValue>(8) { ZERO }
            for (i in 0 until 4) {
                val v = s[NNProp.radii[i]]
                val o = (v as? NNStyleValue.Obj)?.members
                corners[i * 2] = if (o != null) o["x"] ?: ZERO else v
                corners[i * 2 + 1] = if (o != null) o["y"] ?: ZERO else v
            }
            val relative = corners.any { it !is NNStyleValue.Num }
            val radii = FloatArray(8) { (corners[it].number ?: 0.0).toFloat() }
            val widths = floatArrayOf(px(s, NNProp.borderTopWidth), px(s, NNProp.borderRightWidth), px(s, NNProp.borderBottomWidth),
                px(s, NNProp.borderLeftWidth))
            val colors = intArrayOf(color(s[NNProp.borderTopColor]), color(s[NNProp.borderRightColor]), color(s[NNProp.borderBottomColor]),
                color(s[NNProp.borderLeftColor]))
            val colorBorderArea = s[NNProp.backgroundClip].list?.let { c ->
                c.isNotEmpty() && c[(maxOf(1, s[NNProp.backgroundImage].list?.size ?: 1) - 1) % c.size].keyword == "border-area"
            } == true
            val outer = ArrayList<NNShadow>()
            val inset = ArrayList<NNShadow>()
            for (v in s[NNProp.boxShadow].list ?: emptyList()) {
                val o = (v as? NNStyleValue.Obj)?.members ?: continue
                val c = o["color"]?.color?.let { NNColors.argb(matrix.apply(it)) } ?: continue
                val sh = NNShadow((o["x"]?.number ?: 0.0).toFloat(), (o["y"]?.number ?: 0.0).toFloat(), (o["blur"]?.number ?: 0.0).toFloat(),
                    (o["spread"]?.number ?: 0.0).toFloat(), c)
                if (o["inset"] != null) inset.add(sh) else outer.add(sh)
            }
            // `outline-style: auto` is Chrome's focus ring, 2 px whatever `outline-width` says (CSS UI 4 §5.3)
            val outlineWidth = if (s[NNProp.outlineStyle].keyword == "auto") 2f else px(s, NNProp.outlineWidth)
            val outlineColor = color(s[NNProp.outlineColor])
            val bleed = if (backgroundInset(s, widths) != null || colorBorderArea || clipsText(s)) null
                else bleedInset(s, widths, colors, corners, background, inset.isEmpty())
            val x = s[NNProp.overflowX].keyword ?: "visible"
            val y = s[NNProp.overflowY].keyword ?: "visible"
            val sx = x == "auto" || x == "scroll"
            val sy = y == "auto" || y == "scroll"
            val visibility = s[NNProp.visibility].keyword
            val stacking = root || isStackingContext(s, flexOrGridItem, animated)
            return NNPaint(
                background = background,
                radii = radii,
                borderWidths = widths,
                borderColors = colors,
                borderStyles = Array(4) { s[NNProp.borderStyles[it]].keyword ?: "none" },
                borderShade = if ((0 until 4).none { s[NNProp.borderStyles[it]].keyword in NNBorders.shaded }) null else {
                    val raw = arrayOf(s[NNProp.borderTopColor].color, s[NNProp.borderRightColor].color, s[NNProp.borderBottomColor].color,
                        s[NNProp.borderLeftColor].color)
                    val m = matrix
                    { side, style -> raw[side]?.let { NNColors.argb(m.apply(NNBorders.shade(it, side, style))) } ?: 0 }
                },
                shadows = outer.toTypedArray(),
                insetShadows = inset.toTypedArray(),
                outlineWidth = if (outlineColor != 0 && s[NNProp.outlineStyle].keyword != "none") outlineWidth else 0f,
                outlineOffset = px(s, NNProp.outlineOffset),
                outlineColor = outlineColor,
                outlineStyle = s[NNProp.outlineStyle].keyword ?: "none",
                opacity = ((s[NNProp.opacity].number ?: 1.0).toFloat() * alpha).coerceIn(0f, 1f),
                visible = visibility != "hidden" && visibility != "collapse",
                zOrder = if (clippedChildZ != null && !stacking && background ushr 24 == 0 && material.kind == NNMaterial.Kind.NONE &&
                    s[NNProp.backgroundImage].list.isNullOrEmpty() && s[NNProp.borderImageSource].list.isNullOrEmpty() &&
                    widths.all { it == 0f } && outer.isEmpty() && inset.isEmpty() && s[NNProp.outlineStyle].keyword == "none"
                ) clippedChildZ else zOrder(s, flexOrGridItem, animated),
                clips = s.clipsContent,
                clipAxes = clipAxes(s),
                overflowClipInsets = overflowClipInsets(s, widths),
                clipText = clipsText(s),
                cornerShapes = if (NNProp.cornerShapes.all { s[it].number == 1.0 }) null
                    else DoubleArray(4) { NNCornerShape.clamped(s[NNProp.cornerShapes[it]].number ?: 1.0) }
                        .takeIf { k -> (0 until 4).any { corners[it * 2].number != 0.0 && corners[it * 2 + 1].number != 0.0 && k[it] != 1.0 } },
                scroll = (if (sx) 1 else 0) or (if (sy) 2 else 0) or (if ((sx || sy) && s.hidesScrollbars) 4 else 0) or
                    (if (sx || sy) overscrollBits(s) else 0),
                blur = blurRadius(s),
                imageColorMatrix = imageMatrix(matrix),
                objectFit = s[NNProp.objectFit].keyword ?: "fill",
                objectPosition = objectPosition(s),
                pointerEventsNone = s[NNProp.pointerEvents].keyword == "none",
                backgroundInset = backgroundInset(s, widths) ?: bleed,
                colorBorderArea = colorBorderArea,
                bleedOver = bleed != null && colors.any { it ushr 24 != 255 },
                stackingContext = stacking,
                backdropBlur = if (backdrop.isEmpty()) 0f else firstBlur(backdrop),
                backdropMatrix = if (backdrop.isEmpty()) null else imageMatrix(NNColorMatrix.fromFilters(backdrop)),
                blendMode = blendMode(s[NNProp.mixBlendMode].keyword),
                dropShadows = (s[NNProp.filter].list ?: emptyList()).mapNotNull { f ->
                    val a = f.list?.takeIf { it.size == 5 && it[0].keyword == "drop-shadow" } ?: return@mapNotNull null
                    val c = a[4].color ?: return@mapNotNull null
                    NNShadow((a[1].number ?: 0.0).toFloat(), (a[2].number ?: 0.0).toFloat(), (a[3].number ?: 0.0).toFloat(), 0f,
                        NNColors.argb(matrix.apply(c)))
                }.takeIf { l -> l.any { (it.color ushr 24) != 0 } },
                isolatesBlending = isolatesBlending,
                backgroundBlendModes = s[NNProp.backgroundBlendMode].list?.takeIf { l -> l.any { it.keyword != "normal" } }?.let { l ->
                    val n = s[NNProp.backgroundImage].list?.size ?: 0
                    Array(n) { blendMode(l[it % l.size].keyword) }
                },
                maskModes = s[NNProp.maskMode].list?.map { it.keyword } ?: emptyList(),
                maskComposites = s[NNProp.maskComposite].list?.map { it.keyword } ?: emptyList(),
                clipPath = clipShape(s),
                legacyClip = NNClipShape.legacyClip(s),
                clipInsets = (clipShape(s) ?: NNClipShape.legacyClip(s))?.let {
                    floatArrayOf(px(s, NNProp.paddingTop), px(s, NNProp.paddingRight), px(s, NNProp.paddingBottom), px(s, NNProp.paddingLeft),
                        px(s, NNProp.marginTop), px(s, NNProp.marginRight), px(s, NNProp.marginBottom), px(s, NNProp.marginLeft))
                },
                radiusValues = if (relative) corners else null,
                backdropRoot = s.isBackdropRoot,
                clipPort = dev.nextnative.dom.NNPositioning.clipsAsScroller(s),
                inlineLevel = s[NNProp.display].keyword?.startsWith("inline") == true,
                pixelated = s[NNProp.imageRendering].keyword.let { it == "pixelated" || it == "crisp-edges" },
                touchPans = NNTouchAction.pans(s[NNProp.touchAction]),
            )
        }

        /** `object-position` as x %, x px, y %, y px; null when centred (the initial value). */
        fun objectPosition(s: NNComputedStyle): FloatArray? {
            val l = s[NNProp.objectPosition].list?.takeIf { it.size == 4 } ?: return null
            val p = FloatArray(4) { (l[it].number ?: 0.0).toFloat() }
            return if (p[0] == 50f && p[1] == 0f && p[2] == 50f && p[3] == 0f) null else p
        }

        private fun clipShape(s: NNComputedStyle): String? {
            val t = s[NNProp.clipPath].keyword ?: return null
            return if (t == "none" || t.startsWith("url(")) null else t
        }

        /** The background color's painting area (`background-clip` of the last layer: the list is cut or repeated to the
         *  `background-image` layers, Backgrounds 3 §2.2): padding-box = inside the borders, content-box = inside the
         *  padding too; null for border-box (and text). */
        private fun backgroundInset(s: NNComputedStyle, borders: FloatArray): FloatArray? {
            val clips = s[NNProp.backgroundClip].list ?: emptyList()
            val layers = maxOf(1, s[NNProp.backgroundImage].list?.size ?: 1)
            val clip = if (clips.isEmpty()) null else clips[(layers - 1) % clips.size].keyword
            if (clip != "padding-box" && clip != "content-box") return null
            if (clip == "padding-box") return borders.copyOf()
            return floatArrayOf(borders[0] + px(s, NNProp.paddingTop), borders[1] + px(s, NNProp.paddingRight),
                borders[2] + px(s, NNProp.paddingBottom), borders[3] + px(s, NNProp.paddingLeft))
        }

        /** `overscroll-behavior-x/-y` as NNPaint.scroll's bits (8/16 x contain/none, 32/64 y); also the root's for the page. */
        fun overscrollBits(s: NNComputedStyle): Int {
            fun bits(p: NNProp, contain: Int) = when (s[p].keyword) { "contain" -> contain; "none" -> contain * 2; else -> 0 }
            return bits(NNProp.overscrollBehaviorX, 8) or bits(NNProp.overscrollBehaviorY, 32)
        }
        private fun clipsText(s: NNComputedStyle) = s[NNProp.backgroundClip].list?.any { it == NNStyleValue.Keyword("text") } == true

        /** Chrome's bleed avoidance (Blink's BackgroundBleedShrinkBackground; NNBoxView.bleedInset on iOS): under a rounded
         *  border whose four edges are present, opaque and neither dotted nor dashed (nor a border image), the background
         *  colour stops half a border width inside the border box (a sixth with a double border), so its antialiased edge
         *  never shows through the border's (WPT corner-shape-square's reference: a green fringe around a black border).
         *  Translucent sides too when the background is an opaque colour alone (no image, no inset shadow between it and
         *  the border): they are drawn composited over it (`bleedOver`), which is Blink's other mode, the clip layer (the
         *  background and the border drawn in one layer clipped to the outer curve: one antialiased edge, the border over
         *  the background), without a layer: a dark card's `border-white/10` lost its dark fringe outside the curve. Not
         *  fully transparent sides (nothing to hide: the plain background, no ring drawn). */
        private fun bleedInset(s: NNComputedStyle, widths: FloatArray, colors: IntArray, corners: Array<NNStyleValue>,
                               background: Int, noInsetShadow: Boolean): FloatArray? {
            if ((0 until 4).none { corners[it * 2] != ZERO && corners[it * 2 + 1] != ZERO }) return null
            if (s[NNProp.borderImageSource].list?.firstOrNull() is NNStyleValue.Obj) return null
            val over = background ushr 24 == 255 && noInsetShadow && !NNBackgroundDraw.paints(s)
            var f = 1f / 2
            for (i in 0 until 4) {
                val style = s[NNProp.borderStyles[i]].keyword ?: "none"
                if (widths[i] <= 0f || style == "none" || style == "hidden" || style == "dotted" || style == "dashed" ||
                    (colors[i] ushr 24 != 255 && (!over || colors[i] ushr 24 == 0))) return null
                if (style == "double") f = 1f / 6
            }
            return FloatArray(4) { widths[it] * f }
        }

        /** `c` drawn over the opaque colour `under` (source-over), opaque. */
        fun over(c: Int, under: Int): Int {
            val a = (c ushr 24) / 255f
            if (a >= 1f) return c
            fun ch(shift: Int) = Math.round(((c shr shift) and 255) * a + ((under shr shift) and 255) * (1 - a))
            return (0xFF shl 24) or (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
        }

        private fun px(s: NNComputedStyle, p: NNProp): Float = (s[p].number ?: 0.0).toFloat()
        private val ZERO = NNStyleValue.Num(0.0)

        /** Siblings stack like CSS painting order: positioned boxes (and stacking contexts) above in-flow ones, then
         *  by z-index. z-index applies to positioned boxes and to flex and grid items; a static stacking context
         *  (opacity, a transform, a filter, isolation, containment…) paints at z-index 0 whatever its z-index (CSS 2.1
         *  §9.9.1: a `-z-10 opacity-50` block paints above its parent's background; Chrome 156 paints each of them above
         *  an earlier positioned sibling). */
        fun zOrder(s: NNComputedStyle, flexOrGridItem: Boolean, animated: Boolean): Float {
            val positionedOrItem = s[NNProp.position].keyword != "static" || flexOrGridItem
            val z = if (positionedOrItem) s[NNProp.zIndex].number else null
            if (!(positionedOrItem && z != null || s[NNProp.position].keyword != "static" || isStackingContext(s, flexOrGridItem, animated))) return 0f
            if (z == null) return 0.5f
            return z.toFloat() + if (z < 0) 0f else 0.5f
        }

        /** The twin of iOS's NNBoxView.clipRect (its padding box, grown by `overflow-clip-margin`) as border-box insets. */
        private fun overflowClipInsets(s: NNComputedStyle, widths: FloatArray): FloatArray {
            val r = widths.copyOf()
            val x = s[NNProp.overflowX].keyword
            val y = s[NNProp.overflowY].keyword
            val m = (s[NNProp.overflowClipMargin] as? NNStyleValue.Keyword)?.value
            if ((x == "clip" || y == "clip" || s.containment() and NNContainment.PAINT != 0) && m != null && m != "padding-box 0px") {
                val parts = m.split(' ')
                val margin = parts.last().removeSuffix("px").toFloatOrNull() ?: 0f
                when (parts.first()) {
                    "content-box" -> {
                        val pads = arrayOf(NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft)
                        for (i in 0 until 4) r[i] += px(s, pads[i])
                    }
                    "border-box" -> r.fill(0f)
                }
                for (i in 0 until 4) r[i] -= margin
            }
            return r
        }

        /** The axes `overflow` clips (1 x, 2 y): both unless one is `visible` and the other `clip` (CSS Overflow 3 §3.1). */
        internal fun clipAxes(s: NNComputedStyle): Int {
            if (s.containment() and NNContainment.PAINT != 0) return 3
            val x = s[NNProp.overflowX].keyword ?: "visible"
            val y = s[NNProp.overflowY].keyword ?: "visible"
            return if (x == "visible" && y == "clip") 2 else if (y == "visible" && x == "clip") 1 else 3
        }

        /** The `filter: blur()` radius, 0 when absent. */
        private fun blurRadius(s: NNComputedStyle): Float = firstBlur(s[NNProp.filter].list ?: emptyList())

        /** The first `blur()` of a filter list (CSS px), 0 without one. */
        private fun firstBlur(filters: List<NNStyleValue>): Float {
            for (f in filters) {
                val parts = f.list ?: continue
                if (parts.firstOrNull()?.keyword == "blur") return (parts.getOrNull(1)?.number ?: 0.0).toFloat()
            }
            return 0f
        }

        /** NNColorMatrix → Android's 4×5 ColorMatrix (rows r, g, b, a; columns r, g, b, a, offset 0…255). */
        private fun imageMatrix(m: NNColorMatrix): FloatArray? {
            if (m.isIdentity) return null
            val a = m.m // row-major 3×4 on 0…1 components; Android's offsets are in 0…255
            fun row(i: Int) = floatArrayOf(a[i * 4].toFloat(), a[i * 4 + 1].toFloat(), a[i * 4 + 2].toFloat(), 0f, (a[i * 4 + 3] * 255).toFloat())
            return row(0) + row(1) + row(2) + floatArrayOf(0f, 0f, 0f, m.alpha.toFloat(), 0f)
        }
    }
}

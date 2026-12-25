// Inline `<svg>` elements and SVG images, the twin of ios/Runtime/DOM/NNInlineSVG.swift: the svg's box (sized by CSS,
// else like Chrome sizes an svg whose CSS width/height are auto: NNSVG.intrinsicSize) draws the element tree with the
// SVG engine (dom/NNSVG.kt). The elements stay in the document, so React updates and CSS (classes, :hover, dark mode,
// presentation attributes) restyle and redraw them. The drawing is built on nn-core when the box mounts, for its size,
// and rasterized there (NNVectorRaster): identical icons (lucide's, a list's "+" in every row) share one bitmap, and an
// icon whose bitmap is cached is not built again. Large and changing drawings keep their paths and draw on main. `<img src="x.svg">`
// files go through the same engine (NNSVGFile: their elements and own cascade).

package dev.nextnative.dom

import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNVector
import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue

object NNInlineSVG {
    /** What an svg's drawing depends on, compared by value: its elements' tags, props and text, their computed SVG
     *  properties (a flat list, the same shape per element), the same of every element of another svg it references by
     *  id (a sprite's `<symbol>`, a gradient in a shared `<defs>`, and what those reference in turn; a missing one counts
     *  too), and the box's filter color matrix. The process-wide raster cache's key: two pages with the same icon markup
     *  and different shared gradients get different bitmaps. */
    class Signature(private val parts: List<Any?>, private val colors: NNColorMatrix, internal val local: Boolean = false) {
        private val hash = parts.hashCode() * 31 + colors.hashCode()
        override fun equals(other: Any?) = other === this || (other is Signature && other.hash == hash && other.colors == colors && other.parts == parts)
        override fun hashCode() = hash

        // Every forced layout syncs inline boxes. Compare a self-contained
        // drawing in place instead of allocating and hashing its parts again.
        // References and files always go through the full dependency walk.
        internal fun matches(el: NNElement, matrix: NNColorMatrix): Boolean {
            if (!local || matrix != colors) return false
            var i = 0
            fun same(e: NNElement): Boolean {
                if (i + 4 >= parts.size || parts[i++] != e.tag || parts[i++] != e.props ||
                    parts[i++] != e.text || parts[i++] != e.svgDashTrack) return false
                val s = e.style
                if (s == null) {
                    if (parts[i++] != null) return false
                } else {
                    if (i + drawingProps.size > parts.size) return false
                    for (p in drawingProps) if (parts[i++] != s[p]) return false
                }
                for (child in e.children) if (!same(child)) return false
                return true
            }
            return same(el) && i == parts.size
        }
    }

    /** An SVG image's raster key: its source and color matrix. */
    data class ImageKey(val source: String?, val colors: NNColorMatrix)

    /** The computed properties a drawing reads. */
    private val drawingProps = arrayOf(
        NNProp.color, NNProp.fill, NNProp.stroke, NNProp.fillOpacity, NNProp.fillRule, NNProp.strokeOpacity, NNProp.strokeWidth,
        NNProp.strokeLinecap, NNProp.strokeLinejoin, NNProp.strokeMiterlimit, NNProp.strokeDasharray, NNProp.strokeDashoffset,
        NNProp.stopColor, NNProp.stopOpacity, NNProp.clipPath, NNProp.clipRule, NNProp.mask, NNProp.markerStart, NNProp.markerMid,
        NNProp.markerEnd, NNProp.textAnchor, NNProp.dominantBaseline, NNProp.vectorEffect, NNProp.paintOrder, NNProp.opacity,
        NNProp.display, NNProp.visibility, NNProp.fontFamily, NNProp.fontSize, NNProp.fontWeight, NNProp.fontStyle,
        NNProp.letterSpacing, NNProp.overflowX,
        NNProp.cx, NNProp.cy, NNProp.r, NNProp.rx, NNProp.ry, NNProp.x, NNProp.y, NNProp.width, NNProp.height, NNProp.maskType, NNProp.transform,
        NNProp.translate, NNProp.rotate, NNProp.scale, NNProp.transformOrigin, NNProp.transformBox, NNProp.filter,
        NNProp.floodColor, NNProp.floodOpacity, NNProp.colorInterpolationFilters, NNProp.lightingColor,
        NNProp.maskImage, NNProp.maskSize, NNProp.maskPosition, NNProp.maskRepeat, NNProp.maskOrigin, NNProp.maskClip,
        NNProp.maskMode, NNProp.maskComposite,
    )

    /** Elements whose `href` references another element (`<use>`, paint servers' templates, `textPath`). */
    private val referencing = setOf("use", "linearGradient", "radialGradient", "pattern", "textPath")

    /** `outside`: the document's SVG elements by id. Synced every flush (NNDocument.sync), so a change of a referenced
     *  element elsewhere (React, the theme) redraws the svg. */
    fun signature(el: NNElement, colors: NNColorMatrix, filesLoaded: Int = 0, outside: (String) -> NNElement? = { null }): Signature {
        val parts = ArrayList<Any?>()
        var refs: ArrayList<String>? = null // ids referenced by url(#id) paints, clip paths, masks, markers and hrefs
        var external = false // a reference to another file (`sprites.svg#a`): the files read so far count
        fun walk(e: NNElement) {
            parts.add(e.tag)
            parts.add(e.props)
            parts.add(e.text)
            parts.add(e.svgDashTrack) // (a drawing playing a dash track is drawn live, never rasterized: NNDocument.vectorOp)
            val s = e.style
            if (s == null) parts.add(null) else for (p in drawingProps) {
                val v = s[p]
                parts.add(v)
                if (v is NNStyleValue.Keyword && v.value.startsWith("url(")) NNSVG.reference(v.value)?.let { (u, id) -> if (u != null) external = true else (refs ?: ArrayList<String>().also { refs = it }).add(id) }
                // a CSS mask layer's picture (NNSVGBuilder.layerMask): drawn again when it is read
                if (p == NNProp.maskImage && v.list?.any { it is NNStyleValue.Obj && it.members["type"]?.keyword == "url" } == true) external = true
            }
            if (e.tag in referencing || e.tag == "feImage" || e.tag == "image") NNSVG.href(e)?.let { h ->
                val r = NNSVG.reference(h)
                if (r == null) { if ((e.tag == "feImage" || e.tag == "image" || e.tag == "use") && !h.startsWith("#")) external = true } // a picture, a whole file
                else if (r.first != null) external = true else (refs ?: ArrayList<String>().also { refs = it }).add(r.second)
            }
            for (c in e.children) walk(c)
        }
        walk(el)
        if (external) parts.add(filesLoaded)
        val list = refs ?: return Signature(parts, colors, local = !external)
        // the ids the svg defines itself resolve inside it (NNSVGBuilder.element), the others in the document
        val own = HashSet<String>()
        fun ids(e: NNElement) {
            e.props["id"]?.string?.let { own.add(it) }
            for (c in e.children) if (!c.isText) ids(c)
        }
        ids(el)
        val seen = HashSet<String>()
        var i = 0
        while (i < list.size) {
            val id = list[i++]
            if (own.contains(id) || !seen.add(id)) continue
            val target = outside(id)
            parts.add("#$id") // then what it holds (equal elements draw the same: the raster is shared), or its absence
            parts.add(target != null)
            if (target != null) walk(target)
        }
        return Signature(parts, colors)
    }

    /** The box of an inline svg (nn-core): a new drawing when what it depends on changed (built at mount). */
    fun sync(doc: NNDocument, el: NNElement, box: NNBox, s: NNComputedStyle) {
        val colors = s.colorMatrix
        if (box.svgSignature?.matches(el, colors) == true) return
        val sig = signature(el, colors, doc.svgFilesLoaded) { doc.svgElement(it) }
        if (sig == box.svgSignature) return
        if (box.svgSignature != null) box.dynamicSVG = true
        box.svgSignature = sig
        box.vector = null
        val size = NNSVG.intrinsicSize(el, Float.POSITIVE_INFINITY, rem = doc.rootRem.toFloat())
        val old = box.vectorSize
        box.vectorSize = size
        if (old == null || !old.contentEquals(size)) NNYogaNative.markDirty(box.yoga)
        box.mark(NNBox.MOUNT_CONTENT)
    }

    /** The drawing of an inline svg's box for a content box of `w` × `h` CSS px (mount, nn-core). */
    fun drawing(doc: NNDocument, box: NNBox, w: Float, h: Float): NNVector? {
        val el = box.owner ?: return null
        val sig = box.svgSignature ?: return null
        box.vector?.let { v -> val size = v.size; if (size == null || (size[0] == w && size[1] == h)) return v }
        val s = el.style ?: return null
        val v = builder(el, doc, s.colorMatrix).build(w, h, sig)
        box.vector = v
        if (v.dashEnd != null && v.root.hasFilters) refuseTracks(doc, el) // a filtered drawing is a picture: frame by frame
        return v
    }

    /** The elements of the svg whose dash tracks its drawing does not play (NNLayoutAnimations.refuseDashTrack). */
    private fun refuseTracks(doc: NNDocument, el: NNElement) {
        if (el.svgDashTrack != null) doc.layoutAnimations.refuseDashTrack(el)
        for (c in el.children) if (!c.isText) refuseTracks(doc, c)
    }

    /** The element of an inline svg's box painted at (`x`, `y`) CSS px of its content box (nn-core): a shape, text or
     *  `<use>` (NNVector.elementAt), null over the svg's empty area. Taps, `:hover` and `:active` target it, as in
     *  browsers. Built for the touch (once per press), not kept. */
    fun elementAt(doc: NNDocument, box: NNBox, x: Float, y: Float, density: Float): NNElement? {
        val el = box.owner ?: return null
        val s = el.style ?: return null
        val f = box.pixelFrame(density)
        val w = (f[2] - f[0]) / density - box.insets[0] - box.insets[2]
        val h = (f[3] - f[1]) / density - box.insets[1] - box.insets[3] - box.bleedBottom
        if (w <= 0f || h <= 0f) return null
        val b = builder(el, doc, s.colorMatrix)
        b.recordsElements = true
        return b.build(w, h).elementAt(x, y, w, h, density)
    }

    /** The box of what `target` (an element of the inline svg whose box is `box`) draws, null when nothing: in CSS px of
     *  the svg's content box (`own` false: getBoundingClientRect, every transform applied) or in its own user space
     *  (`own`: getBBox, its transform not applied, its children's are). Shapes by their outlines (a stroke's width not
     *  counted), text by its glyphs' box, as Chrome's. nn-core. iOS: NNInlineSVGView.drawnBounds (lockstep). */
    fun drawnBounds(doc: NNDocument, box: NNBox, target: NNElement, own: Boolean): android.graphics.RectF? {
        val el = box.owner ?: return null
        val s = el.style ?: return null
        val f = box.pixelFrame(doc.density)
        val w = (f[2] - f[0]) / doc.density - box.insets[0] - box.insets[2]
        val h = (f[3] - f[1]) / doc.density - box.insets[1] - box.insets[3] - box.bleedBottom
        if (w <= 0f || h <= 0f) return null
        val b = builder(el, doc, s.colorMatrix)
        b.recordsElements = true
        val v = b.build(w, h)
        var out: android.graphics.RectF? = null
        val r = android.graphics.RectF()
        fun walk(n: dev.nextnative.render.NNSVGNode, outer: android.graphics.Matrix, inside: Boolean) {
            val mine = n.element === target
            val m = if (mine && own) android.graphics.Matrix() else android.graphics.Matrix(outer).apply { n.transform?.let { preConcat(it) } }
            val shape = n.shape
            if ((inside || mine) && shape != null && !shape.path.isEmpty) {
                android.graphics.Path(shape.path).apply { transform(m) }.computeBounds(r, true)
                // (not RectF.union: it drops an empty box, a line's; CGRect.union keeps it)
                out = out?.apply { left = minOf(left, r.left); top = minOf(top, r.top); right = maxOf(right, r.right); bottom = maxOf(bottom, r.bottom) }
                    ?: android.graphics.RectF(r)
            }
            for (c in n.children) walk(c, m, inside || mine)
        }
        walk(v.root, if (own) android.graphics.Matrix() else v.transform(w, h), el === target)
        return out
    }

    /** The drawing of an `<img>`'s SVG file for a content box of `w` × `h` CSS px (mount, nn-core). */
    fun image(doc: NNDocument, box: NNBox, file: NNSVGFile, colors: NNColorMatrix, w: Float, h: Float): NNVector {
        val key = ImageKey(box.imageSource, colors)
        box.vector?.let { v -> if (v.key == key && v.size?.let { it[0] == w && it[1] == h } != false) return v }
        val v = NNSVGBuilder(file.root, file.fonts(doc.fonts), colors, { file.style(it) }, { e, parent, _ -> file.restyle(e, parent) }).build(w, h, key, image = true)
        box.vector = v
        return v
    }

    /** The builder of a document svg: computed styles from the document, `<use>` instances restyled under their use
     *  element, references to other svgs of the document by id. */
    fun builder(el: NNElement, doc: NNDocument, colors: NNColorMatrix): NNSVGBuilder = NNSVGBuilder(el, doc.fonts, colors,
        style = { e -> e.style ?: doc.svgStyle(e, e.parent?.style) },
        restyle = { e, parent, instance -> doc.svgStyle(e, parent, instance) },
        lookupOutside = { id -> doc.svgElement(id) }, rem = doc.rootRem.toFloat(), lookupFile = { url, from -> doc.svgFile(url, from) },
        lookupImage = { url, from -> doc.svgImage(url, from) }, lookupSource = { url, from -> doc.svgSource(url, from) },
        sourceTile = { src, w, h -> if (src.svg != null) doc.backgroundSvg(src, w, h, doc.density) else doc.svgImage(src.source, null) },
        density = doc.density)
}

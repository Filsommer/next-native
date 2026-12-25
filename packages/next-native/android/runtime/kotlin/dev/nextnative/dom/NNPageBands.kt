// The status bar's and the navigation bar's bands of a page inset by the bars (no `viewportFit: 'cover'`, SPEC §10.5):
// which boxes are the page's edge, so that the bands are painted as it is, and whether a page only ends in the navigation
// bar's band. The port of ios/Runtime/Render/NNPageBands.swift (lockstep; its comment says what counts); the drawing is
// render/NNBandPainter.kt. nn-core.

package dev.nextnative.dom

import dev.nextnative.style.NNProp

/** One layer of the page's edge, bottom to top: a box's own background (`color`: its colour, 0: none; its gradient and
 *  pictures are drawn from its view), or (`all`) everything it draws. */
class NNBandLayer(val box: NNBox, val all: Boolean, val color: Int = 0)

/** The edges' layers, and the colour under the status bar (opaque ARGB; 0: the canvas's) for its icons. */
class NNPageBands(val top: List<NNBandLayer>, val bottom: List<NNBandLayer>) {
    val topColor: Int get() = top.lastOrNull { !it.all && it.color ushr 24 == 255 }?.color ?: 0

    companion object {
        /** A thin bar at the page's edge (a progress bar, an accent line) is no background. */
        private const val MINIMUM = 24f

        fun of(d: NNDocument): NNPageBands? {
            val root = d.root?.box ?: return null
            val w = d.contentWidth
            if (w <= 0f) return null
            val top = ArrayList<NNBandLayer>()
            collect(root, 0f, 0f, w, 0f, true, top)
            val bottom = ArrayList<NNBandLayer>()
            // (a page that ends above the viewport's bottom has no edge there)
            if (d.contentHeight >= d.env.height - 0.5) collect(root, 0f, 0f, w, d.contentHeight, false, bottom)
            return if (top.isEmpty() && bottom.isEmpty()) null else NNPageBands(covered(top), covered(bottom))
        }

        /** What an opaque colour covers is not seen. */
        private fun covered(l: List<NNBandLayer>): List<NNBandLayer> {
            val i = l.indexOfLast { !it.all && it.color ushr 24 == 255 }
            return if (i > 0) l.subList(i, l.size).toList() else l
        }

        /** `last`: the last in-flow box of its parent (the root). */
        private fun collect(box: NNBox, x: Float, y: Float, width: Float, edge: Float, top: Boolean, out: ArrayList<NNBandLayer>, last: Boolean = true) {
            val s = box.owner?.style ?: return
            if (s[NNProp.visibility].keyword == "hidden" || (s[NNProp.opacity].number ?: 1.0) < 1.0) return
            val position = if (box.isAnonymous) "static" else s[NNProp.position].keyword ?: "static"
            if (position == "fixed" || position == "sticky") return
            val f = box.layoutFrame
            val l = x + f[0]; val t = y + f[1]; val r = l + f[2]; val b = t + f[3]
            if (if (top) t > 0.5f || b <= MINIMUM else b < edge - 0.5f || t >= edge - MINIMUM) {
                // the page goes on past its box (`html { height: 100vh }` and taller content)
                if (!top && last && isBlock(box) && !s.clipsContent) box.items.lastOrNull { !it.isOutOfFlow }?.let { collect(it, l, t, width, edge, top, out) }
                return
            }
            val wide = l <= 0.5f && r >= width - 0.5f
            if ((isImage(box) || position == "absolute") && isPicture(box)) {
                if (wide || position == "absolute") out.add(NNBandLayer(box, true))
                return
            }
            // a rounded card's corners show what is behind it; a text or a control is no background
            if (!wide || !isBlock(box) || ROUNDED.any { (s[it].number ?: 0.0) > 0.0 || s[it].keyword == null && s[it].number == null }) return
            if (box.placement?.isRoot != true && !box.paintsCanvas) {
                val c = s[NNProp.backgroundColor].color?.takeIf { it.a > 0 }?.let { dev.nextnative.render.NNColors.argb(it) } ?: 0
                if (c != 0 || s[NNProp.backgroundImage].keyword.let { it != "none" }) out.add(NNBandLayer(box, false, c))
            }
            fun z(i: NNBox) = if (i.isAnonymous) 0.0 else i.owner?.style?.get(NNProp.zIndex)?.number ?: 0.0
            val end = if (top) null else box.items.lastOrNull { !it.isOutOfFlow }
            for (i in box.items) if (z(i) < 0) collect(i, l, t, width, edge, top, out, i === end)
            for (i in box.items) if (z(i) >= 0 && !i.isOutOfFlow) collect(i, l, t, width, edge, top, out, i === end)
            for (i in box.items) if (z(i) >= 0 && i.isOutOfFlow) collect(i, l, t, width, edge, top, out, false)
        }

        private val ROUNDED = arrayOf(NNProp.borderTopLeftRadius, NNProp.borderTopRightRadius, NNProp.borderBottomRightRadius, NNProp.borderBottomLeftRadius)
        private val CONTROLS = setOf("a", "button", "input", "select", "textarea", "label", "summary", "video", "audio", "iframe")

        private fun isBlock(box: NNBox) = box.kind == NNBox.Kind.CONTAINER || box.kind == NNBox.Kind.GRID
        private fun isImage(box: NNBox) = box.kind == NNBox.Kind.IMAGE || !box.isAnonymous && box.owner?.tag == "svg"
        private fun isControl(box: NNBox) = !box.isAnonymous && box.owner?.tag in CONTROLS
        private fun scrolls(box: NNBox) = !box.isAnonymous && box.owner?.style.let { s ->
            s != null && (s[NNProp.overflowY].keyword.let { it == "auto" || it == "scroll" } || s[NNProp.overflowX].keyword.let { it == "auto" || it == "scroll" }) }

        /** Only pictures and painted boxes in it: no text, control, web island or scroller. */
        private fun isPicture(box: NNBox): Boolean =
            isImage(box) || isBlock(box) && !scrolls(box) && !isControl(box) && box.items.all { isPicture(it) }

        /** The page is taller than the viewport and holds nothing to read or tap below it: in the navigation bar's band
         *  alone it does not scroll (main: NNScreen.apply, with the bar's height). */
        fun restsBelow(d: NNDocument): Boolean {
            val height = d.env.height.toFloat()
            val over = d.contentHeight - height
            val root = d.root?.box
            if (root == null || over <= 0.01f || over > 64f) return false // (no bar is taller)
            val bar = d.positioning.fixed.any { b -> b.layoutFrame.let { it[2] > 0 && it[3] > 0 && it[1] > height / 2 && it[1] < height } } ||
                d.positioning.sticky.any { it.owner?.style?.get(NNProp.bottom)?.number != null }
            return !bar && !reads(root, height, 0f, Float.MAX_VALUE)
        }

        /** How much of the page shows in the navigation bar's band because it rests there and does not scroll (CSS px; 0: it
         *  scrolls, or ends above): IntersectionObserver counts it as in view, the scroll range does not have it. nn-core. */
        fun below(d: NNDocument): Float {
            val over = d.contentHeight - d.env.height.toFloat()
            return if (over > 0.01f && over <= d.topLayer.bleed[2] + 0.5f / d.density && restsBelow(d)) over else 0f
        }

        /** The page's scroll range, CSS px. nn-core. */
        fun scrollRange(d: NNDocument): Float = maxOf(d.contentHeight - d.env.height.toFloat() - below(d), 0f)

        private fun reads(box: NNBox, limit: Float, y: Float, clip: Float): Boolean {
            if (box.isOutOfFlow && isPicture(box)) return false
            val f = box.layoutFrame
            val top = y + f[1]
            val end = minOf(clip, top + f[3]) - (if (box.kind == NNBox.Kind.TEXT) box.insets[3] else 0f)
            if ((!isBlock(box) || scrolls(box) || isControl(box)) && f[3] > 0) return end > limit + 0.5f
            val inner = if (!box.isAnonymous && box.owner?.style?.clipsContent == true) minOf(clip, top + f[3]) else clip
            return inner > limit + 0.5f && box.items.any { reads(it, limit, top, inner) }
        }
    }
}

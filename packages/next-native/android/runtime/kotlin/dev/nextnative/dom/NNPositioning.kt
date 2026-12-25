// `position: fixed` and `position: sticky`, which Yoga does not know (the port of ios/Runtime/DOM/NNPositioning.swift).
// Fixed boxes leave their parent's layout and become absolute children of a viewport-sized root laid out on its own;
// its view lives in the screen's fixed layer, above the page's scroll view. Fixed boxes inside a sheet's content
// (dom/NNSheets: an inline Select's positioner in a Sheet) join a second root laid out the same way, the top layer
// above the sheets. Sticky boxes lay out in flow; main shifts them as the page scrolls (render/NNSticky), from the
// insets recorded here. A sticky box that paints above a fixed box (a higher z-index, or an equal one later in the
// document; both in the same stacking context, the root's or one that only orders) is mounted in the fixed layer
// instead (`raise`, tailadmin's z-99999 header over its z-50 drawer), where main's sticky pass places it at its sticky
// position minus the scroll offset. In a full-screen route, whose fixed boxes are in the top layer over its sheet, an
// absolute box with a z-index above a fixed one's is mounted there (`raiseInSheets`; Halo's welcome: the cards over the
// fixed panel growing from under them), as a sticky box that never sticks.

package dev.nextnative.dom

import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNPaint
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import kotlin.math.roundToInt

/** What main needs to keep a sticky box inside the viewport and its parent while scrolling (CSS px). */
class NNStickySpec(
    @JvmField val box: NNBox,
    @JvmField val top: Float?,
    @JvmField val bottom: Float?,
    /** The parent's padding + border and the box's margins: the box never leaves its parent's content box. */
    @JvmField val limitTop: Float,
    @JvmField val limitBottomInset: Float,
    /** The inline axis: `left` / `right`, and the parent's padding + border with the box's margins on those sides. */
    @JvmField val left: Float? = null,
    @JvmField val right: Float? = null,
    @JvmField val limitLeft: Float = 0f,
    @JvmField val limitRightInset: Float = 0f,
    /** Mounted in the fixed layer (NNPositioning.raise): its parent's origin in the page and size (px); its view's frame
     *  is offset by the origin. */
    @JvmField val raised: Boolean = false,
    @JvmField val parentX: Int = 0,
    @JvmField val parentY: Int = 0,
    @JvmField val parentWidth: Int = 0,
    @JvmField val parentHeight: Int = 0,
    /** A table part: how many boxes are between it and its table (its row, its row group), lifted while it is shifted. */
    @JvmField val tableDepth: Int = 0,
    /** Raised out of a full-screen route's content (its sheet's root): the sheet's scroll view moves it, not the page's. */
    @JvmField val sheetRoot: NNBox? = null,
)

class NNPositioning(private val document: NNDocument) {
    companion object {
        /** A box whose `overflow` clips on an axis without scrolling on either (`hidden`: no scroll view of its own). */
        fun clipsAsScroller(s: NNComputedStyle): Boolean {
            val x = s[NNProp.overflowX].keyword
            val y = s[NNProp.overflowY].keyword
            return (x == "hidden" || y == "hidden") && listOf(x, y).none { it == "auto" || it == "scroll" }
        }

        /** A sticky box's shift on one axis (its container's coordinates, any unit): `lo`..`hi` its edges, `portLo`..`portHi`
         *  its scrollport's, the insets, and its containing block's content box as `limitLo`..`limitHi`. */
        fun stickyShift(lo: Float, hi: Float, portLo: Float, portHi: Float, insetLo: Float?, insetHi: Float?, limitLo: Float, limitHi: Float): Float {
            if (insetLo != null && lo < portLo + insetLo) return maxOf(minOf(portLo + insetLo - lo, limitHi - hi), 0f)
            if (insetHi != null && hi > portHi - insetHi) return minOf(maxOf(portHi - insetHi - hi, limitLo - lo), 0f)
            return 0f
        }
    }

    /** A viewport-sized box whose children are the fixed boxes (insets resolve against it). */
    val fixedRoot = NNBox(NNBox.Kind.CONTAINER, null, false, document)
    var fixed: List<NNBox> = emptyList()
        private set
    /** The top layer's root and its children (fixed boxes of sheets' content). */
    val topRoot = NNBox(NNBox.Kind.CONTAINER, null, false, document)
    var top: List<NNBox> = emptyList()
        private set
    /** Set while a sheet's content syncs: its fixed boxes go to the top layer. */
    internal var intoTop = false
    /** The top layer had boxes once (main keeps its view from then on). */
    var topUsed = false
        private set
    private val collectingTop = ArrayList<NNBox>()
    var sticky: List<NNBox> = emptyList()
        private set
    private val collectingFixed = ArrayList<NNBox>()
    private val collectingSticky = ArrayList<NNBox>()

    /** NNDocument.dispose: the boxes listed here and the layers' views go (a disposed launch document, which NNLaunch and
     *  NNIslands keep, held the ended activity through their views). */
    fun dispose() {
        fixed = emptyList(); top = emptyList(); sticky = emptyList()
        collectingWeb = null
        collectingTop.clear(); collectingFixed.clear(); collectingSticky.clear()
        fixedRoot.view = null
        topRoot.view = null
    }
    /** Document order of the fixed and sticky boxes (collected in one tree walk): the order among equal z-indexes. */
    private val collectingFixedOrder = ArrayList<Int>()
    private val collectingStickyOrder = ArrayList<Int>()
    private var collected = 0
    private var fixedOrder: List<Int> = emptyList()
    private var stickyOrder: List<Int> = emptyList()
    /** The boxes `raise` mounted in a layer and their document order among its fixed boxes. */
    private class Raised(val root: NNBox) { var boxes: List<NNBox> = emptyList(); var order: List<Int> = emptyList() }
    private val inFixed = Raised(fixedRoot)
    /** A full-screen route's absolute boxes over its fixed ones, which are in the top layer (`raiseInSheets`). */
    private val inTop = Raised(topRoot)
    val raised: List<NNBox> get() = if (inTop.boxes.isEmpty()) inFixed.boxes else inFixed.boxes + inTop.boxes
    /** Absolute boxes back in their route since the last transaction: main takes their shift off once (`stickySpecs`). */
    private val lowered = ArrayList<NNBox>()

    /** The inline-blocks alone on their lines synced inside fixed boxes this flush: aligned on their line boxes once
     *  the fixed layer is laid out (a badge in a fixed header; NNIntrinsic.LineAlignment). */
    private val inlineBlocks = ArrayList<NNBox>()

    /** Collected while the tree is synced: call before a flush walks the tree. */
    fun begin() {
        collectingFixed.clear(); collectingSticky.clear(); inlineBlocks.clear(); collectingTop.clear()
        collectingFixedOrder.clear(); collectingStickyOrder.clear(); collected = 0
        collectingWeb = null
        beforeSheets = -1
    }

    /** The sheets' content is about to sync: again in one flush when a `calc(% + px)` length met its containing block's
     *  new size (the keyboard over a full-screen route). Their fixed boxes are collected once (a box listed twice makes
     *  Yoga insert past its children's end). */
    fun beginSheets() {
        if (beforeSheets < 0) beforeSheets = collectingTop.size
        else while (collectingTop.size > beforeSheets) collectingTop.removeAt(collectingTop.size - 1)
    }
    private var beforeSheets = -1
    // A promoted island joins the fixed layer after mount. Preserve its place
    // among the fixed and raised siblings, independent of WebView load order.
    private var collectingWeb: MutableMap<NNBox, Int>? = null
    fun addWeb(box: NNBox) {
        val web = collectingWeb ?: HashMap<NNBox, Int>().also { collectingWeb = it }
        web[box] = collected++
    }
    fun fixedSourceOrder(): Map<NNBox, Int>? = collectingWeb?.let { web ->
        val positions = HashMap(web)
        for (i in fixed.indices) positions[fixed[i]] = fixedOrder[i]
        for (i in inFixed.boxes.indices) positions[inFixed.boxes[i]] = inFixed.order[i]
        positions
    }

    fun addFixed(box: NNBox) {
        if (intoTop) { collectingTop.add(box); return }
        collectingFixed.add(box); collectingFixedOrder.add(collected++)
    }
    /** A fixed part of an inline modal overlay (NNOverlays.inModal): in the top root. */
    fun addTop(box: NNBox) { collectingTop.add(box) }
    fun addSticky(box: NNBox) { collectingSticky.add(box); collectingStickyOrder.add(collected++) }
    fun addInlineBlocks(boxes: List<NNBox>) { inlineBlocks.addAll(boxes) }

    /** A fixed box whose insets are both auto on an axis sits at its static position there (CSS 2.1 §10.3.7,
     *  §10.6.4): where it would be in its parent's flow, at the parent's content start (a flex container's, as its only
     *  item) and, in block flow, below the in-flow box before it; in the page at the scroll origin (it keeps that place
     *  in the viewport as the page scrolls). Left to right only (as NNPositioning.swift). */
    private fun placeStatic(box: NNBox) {
        val el = box.owner ?: return
        val s = document.anchors.usedStyle(el, el.style ?: return) // (the insets an anchor placed: dom/NNAnchors)
        val parent = box.staticParent ?: return
        val autoX = s[NNProp.left].keyword == "auto" && s[NNProp.right].keyword == "auto"
        val autoY = s[NNProp.top].keyword == "auto" && s[NNProp.bottom].keyword == "auto"
        if (!autoX && !autoY) return
        var x = 0f
        var y = 0f
        var b: NNBox? = parent
        while (b != null) { // the parent's border box in the page (a box outside it, a sheet's: none)
            if (b === fixedRoot || b === topRoot) return
            x += b.layoutFrame[0]
            y += b.layoutFrame[1]
            if (b.parentBox == null && b !== document.root?.box) return
            b = b.parentBox
        }
        if (autoX) NNYogaNative.set(box.yoga, NNYogaNative.SET_POSITION, 0, x + parent.insets[0])
        if (autoY) {
            val block = parent.kind == NNBox.Kind.CONTAINER && parent.owner?.style?.display?.endsWith("flex") != true
            NNYogaNative.set(box.yoga, NNYogaNative.SET_POSITION, 1, y + (box.staticAfter?.takeIf { block }?.flowBottom ?: parent.insets[1]))
        }
    }

    /** `bleed`: how far a box on the viewport's bottom edge extends its background below it (under the navigation
     *  bar, like a native bar); its content stays in the viewport. */
    fun layoutFixed(width: Float, height: Float, bleed: Float) {
        fixed = ArrayList(collectingFixed)
        sticky = ArrayList(collectingSticky)
        fixedOrder = ArrayList(collectingFixedOrder)
        stickyOrder = ArrayList(collectingStickyOrder)
        for (box in fixed) placeStatic(box)
        fixedRoot.floatScope = true
        fixedRoot.setItems(fixed)
        NNYogaNative.set(fixedRoot.yoga, 3, 0, width)
        NNYogaNative.set(fixedRoot.yoga, 4, 0, height)
        NNYogaNative.calculate(fixedRoot.yoga, width, height)
        fixedRoot.applyLayout()
        val layer = document.topLayer.boxes() // dialogs and popovers (dom/NNTopLayer), above the sheets' fixed boxes
        var topLaid = false
        var centred = false
        if (collectingTop.isNotEmpty() || top.isNotEmpty() || layer.isNotEmpty()) {
            topUsed = true
            top = ArrayList(collectingTop) + layer
            topRoot.floatScope = true
            topRoot.setItems(top)
            NNYogaNative.set(topRoot.yoga, 3, 0, width)
            NNYogaNative.set(topRoot.yoga, 4, 0, height)
            topLaid = true
            centred = document.topLayer.place(width, height, again = false)
            NNYogaNative.calculate(topRoot.yoga, width, height)
            topRoot.applyLayout()
        }
        // inline-blocks alone on their lines: their baselines are known now, their margins take up their line boxes
        if (inlineBlocks.isNotEmpty()) {
            val lines = NNIntrinsic.LineAlignment(inlineBlocks)
            while (lines.next()) {
                NNYogaNative.calculate(fixedRoot.yoga, width, height)
                fixedRoot.applyLayout()
                if (top.isNotEmpty()) { NNYogaNative.calculate(topRoot.yoga, width, height); topRoot.applyLayout() }
            }
        }
        // then the floats, against the aligned lines (as NNPositioning.swift, the document's and NNSheets' passes)
        placeFloats(fixed, fixedRoot, width, height)
        if (topLaid) {
            placeFloats(top, topRoot, width, height) // (before centring: the boxes' sizes with their floats)
            if (centred) { // `margin: auto` between two insets: in the middle now that the box has its size
                document.topLayer.place(width, height, again = true)
                NNYogaNative.calculate(topRoot.yoga, width, height)
                topRoot.applyLayout()
            }
        }
        for (box in fixed) {
            val f = box.layoutFrame
            box.bleedBottom = if (bleed > 0 && f[1] + f[3] >= height - 0.5f) bleed else 0f
        }
        raise()
    }

    /** The floats in a layer's boxes, placed against its layout, the layer laid out again until nothing moves (as the
     *  document's float loop: NNDocument.layout, dom/NNFloats; pages without floats do nothing). */
    private fun placeFloats(boxes: List<NNBox>, root: NNBox, width: Float, height: Float) {
        if (boxes.isEmpty() || document.floats.isEmpty) return
        for (i in 0 until 6) {
            if (!document.floats.runLayer(boxes)) break
            NNYogaNative.calculate(root.yoga, width, height)
            root.applyLayout()
        }
    }

    private fun zOrder(b: NNBox): Float =
        b.style?.let { NNPaint.zOrder(it, b.placement?.flexOrGridItem == true, b.animatesStacking) } ?: 0f

    /** Sticky boxes over fixed boxes (CSS 2.1 Appendix E: by z-index, then document order, in the same stacking
     *  context: the root's, or one that only orders) are mounted in the fixed layer, which main keeps above the page: there among the fixed boxes by z-order
     *  and document order (`fixedChildren`), touched before the page as on the web. Only boxes whose scrollport is the
     *  page's (`scrollsWithPage`) move, so they lose no clip; main's sticky pass places them (NNScreen.updateSticky). Only shown
     *  fixed boxes that the sticky box can meet on screen count (`reachable`). A box no longer above one (the drawer closed, a navigation, a resize) goes back under its
     *  parent. Pages without fixed boxes or sticky ones do nothing (as NNPositioning.swift).
     *  Not the page's absolute boxes: a raised one is above the tab bar slot (NNScreen.takeSlot) and everything left in
     *  the page. */
    private fun raise() {
        if (inTop.boxes.isNotEmpty() || top.any { zOrder(it) >= 1f }) raiseInSheets()
        if (inFixed.boxes.isEmpty() && (fixed.isEmpty() || sticky.isEmpty())) return
        val wanted = ArrayList<NNBox>()
        val order = ArrayList<Int>()
        // the fixed boxes that paint or take touches (not `visibility: hidden`, not a transparent `pointer-events: none`
        // backdrop kept for its transition) where they are on screen (their frames moved by their transforms), or moving
        // (a transform's transition: a drawer sliding shut stays above the header until it is gone; anywhere then).
        // A sticky box is raised only over one its reachable rect meets: a raised box paints above page content with a
        // higher z-index (and loses the page's pans on iOS), so a header is not raised for a bottom bar it never reaches
        // (or tailadmin's closed drawer, off screen)
        val w = fixedRoot.layoutFrame[2]
        val h = fixedRoot.layoutFrame[3]
        val shown = fixed.map { shown(it, w, h) }
        val contexts = fixed.map { context(it.staticParent) }
        for (i in sticky.indices) {
            val box = sticky[i]
            val context = scrollsWithPage(box) ?: continue
            val z = zOrder(box)
            val below = fixed.indices.mapNotNull { j ->
                val fz = zOrder(fixed[j])
                shown[j]?.takeIf { contexts[j] === context.box && (fz < z || fz == z && fixedOrder[j] < stickyOrder[i]) }
            }
            if (below.isEmpty()) continue
            val reach = reachable(box, w, h) ?: continue
            var meets = below.any { meets(it, reach) }
            if (!meets) { // its descendants out of its box (a menu below a header) go with it
                val e = extent(box)
                reach[0] += e[0]; reach[1] += e[1]; reach[2] += e[2] - box.layoutFrame[2]; reach[3] += e[3] - box.layoutFrame[3]
                meets = below.any { meets(it, reach) }
            }
            if (meets) { wanted.add(box); order.add(stickyOrder[i]) }
        }
        mount(inFixed, wanted, order)
    }

    /** The absolute boxes of a full-screen route over its own fixed ones, into the top layer (Android only: on iOS a fixed
     *  box of a presented route is placed in the route's content, NNStacking orders it). That layer is above everything
     *  left in the route, above every sheet and orders by z-index (a dialog or popover has none): only in the newest sheet,
     *  with no dialog or popover open, and not a box the route's content paints over
     *  (`underContent`), nor then one that is over such a box only. */
    private fun raiseInSheets() {
        val sheet = document.sheets.newest()?.takeIf { document.sheets.isFullScreen(it) && document.topLayer.entries.isEmpty() }
        val z = if (sheet == null) emptyList() else document.stacking.zIndexed().filter { rootOf(it) === sheet.root }
        var wanted: List<NNBox> = emptyList()
        if (sheet != null && z.isNotEmpty()) {
            val stay = HashSet<NNBox>()
            do wanted = overFixed(z.filter { it !in stay }, sheet) while (stay.addAll(wanted.filter { underContent(it, sheet.root, wanted) }))
            wanted = wanted.sortedWith { a, b -> if (a === b) 0 else if (NNStacking.precedes(a.owner!!, b.owner!!)) -1 else 1 }
        }
        // each in the gap before the first fixed box after it in the document (`children`)
        mount(inTop, wanted, wanted.map { b -> top.indexOfFirst { f -> f.owner?.let { NNStacking.precedes(b.owner!!, it) } == true }.let { if (it < 0) Int.MAX_VALUE - 1 else it - 1 } })
    }

    private fun rootOf(b: NNBox?): NNBox? {
        var p = b ?: return null
        while (true) p = p.parentBox ?: return p
    }

    /** Where a fixed box that paints or takes touches is on screen (`raise`), else null. */
    private fun shown(b: NNBox, w: Float, h: Float): FloatArray? {
        val s = b.style
        val v = s?.get(NNProp.visibility)?.keyword
        return if (v == "hidden" || v == "collapse" || s != null && (s[NNProp.opacity].number ?: 1.0) <= 0 && s[NNProp.pointerEvents].keyword == "none") null
            else if (b.animatesStacking) floatArrayOf(-Float.MAX_VALUE, -Float.MAX_VALUE, Float.MAX_VALUE, Float.MAX_VALUE)
            else onScreen(b, w, h)
    }

    /** `into`'s boxes are now `wanted`: mounted in its layer, the others back under their parents. */
    private fun mount(into: Raised, wanted: List<NNBox>, order: List<Int>) {
        val root = into.root
        var changed = wanted != into.boxes
        for (box in into.boxes) if (box !in wanted && box.paintHost === root) {
            if (!isSticky(box)) lowered.add(box)
            box.paintHost = null
            box.hostOffset[0] = 0; box.hostOffset[1] = 0
            box.mark(NNBox.MOUNT_FRAME)
            box.parentBox?.mark(NNBox.MOUNT_CHILDREN)
        }
        val d = document.density
        for (box in wanted) {
            if (box.paintHost !== root) {
                box.paintHost?.let { it.guests.remove(box); it.mark(NNBox.MOUNT_CHILDREN) } // (NNStacking's host)
                box.paintHost = root; box.parentBox?.mark(NNBox.MOUNT_CHILDREN); changed = true
            }
            var x = 0 // its parent's origin in the page (px, rounded per level as the views nest: NNBox.pixelFrame)
            var y = 0
            var p = box.parentBox
            while (p != null) { x += (p.layoutFrame[0] * d).roundToInt(); y += (p.layoutFrame[1] * d).roundToInt(); p = p.parentBox }
            if (box.hostOffset[0] != x || box.hostOffset[1] != y) { box.hostOffset[0] = x; box.hostOffset[1] = y; box.mark(NNBox.MOUNT_FRAME) }
        }
        if (changed) root.mark(NNBox.MOUNT_CHILDREN)
        into.boxes = wanted
        into.order = order
    }

    private fun isSticky(b: NNBox): Boolean = b.style?.get(NNProp.position)?.keyword == "sticky"

    /** The boxes of `z` (a route's absolute ones), over a shown fixed box of the route with a lower z-index ≥ 1 (an equal
     *  one earlier in the document) of the same stacking context, or over a box raised that way; lowest first. One holding
     *  a sticky box or a virtual list stays in the route (they follow its scroll view). */
    private fun overFixed(z: List<NNBox>, sheet: NNSheet): List<NNBox> {
        class Over(val rect: FloatArray, val context: NNBox?, val z: Float, val owner: NNElement?)
        val w = topRoot.layoutFrame[2]
        val h = topRoot.layoutFrame[3]
        val below = ArrayList<Over>()
        for (f in top) if (zOrder(f) >= 1f && rootOf(f.staticParent) === sheet.root) shown(f, w, h)?.let { below.add(Over(it, context(f.staticParent), zOrder(f), f.owner)) }
        val out = ArrayList<NNBox>()
        for (box in z.sortedBy { zOrder(it) }) {
            val owner = box.owner ?: continue
            val bz = zOrder(box)
            val context = scrollsWithPage(box, sheet.root) ?: continue
            val reach = inRoute(box)
            reach[1] -= maxOf(0f, sheet.contentHeight - h) // at every scroll offset
            if (reach[0] >= w || reach[2] <= 0f || reach[1] >= h || reach[3] <= 0f) continue // never on screen
            val over = below.any { o -> o.context === context.box && meets(o.rect, reach) &&
                (o.z < bz || o.z == bz && o.owner != null && NNStacking.precedes(o.owner, owner)) }
            if (!over || followsScroll(box)) continue
            out.add(box)
            below.add(Over(reach, context.box, bz, owner))
        }
        return out
    }

    /** A box left in the route's content (not in `raised`) paints over `box` and can meet it: both scroll with the route,
     *  so where they are in it, anywhere for one with a transform. */
    private fun underContent(box: NNBox, root: NNBox, raised: List<NNBox>): Boolean {
        val at = inRoute(box)
        fun moves(b: NNBox) = b.animatesStacking || b.style?.let { !dev.nextnative.render.NNTransform.isIdentity(it) } == true
        fun walk(p: NNBox): Boolean = p.items.any { c ->
            c !in raised && c.layoutFrame[2] >= 0f && // (laid out)
                (!c.isAnonymous && zOrder(c) > 0f && (moves(box) || moves(c) || meets(inRoute(c), at)) && paintsOver(c, box) || walk(c))
        }
        return walk(root)
    }

    /** A box with its descendants in its route's content: left, top, right, bottom; a sticky one wherever its parent
     *  lets it go. */
    private fun inRoute(box: NNBox): FloatArray {
        val r = extent(box)
        val parent = box.parentBox
        if (parent != null && isSticky(box)) {
            val f = box.layoutFrame
            r[0] -= f[0]; r[1] -= f[1]; r[2] += parent.layoutFrame[2] - f[0] - f[2]; r[3] += parent.layoutFrame[3] - f[1] - f[3]
        }
        var p: NNBox? = box
        while (p != null) { r[0] += p.layoutFrame[0]; r[1] += p.layoutFrame[1]; r[2] += p.layoutFrame[0]; r[3] += p.layoutFrame[1]; p = p.parentBox }
        return r
    }

    /** CSS 2.1 Appendix E: `a` above `b`, by the z-order, then document order, of their outermost stacking contexts (or
     *  themselves) that differ. False when one is in the other. */
    private fun paintsOver(a: NNBox, b: NNBox): Boolean {
        fun chain(box: NNBox): List<NNBox> {
            val out = ArrayList<NNBox>()
            var p: NNBox? = box
            while (p != null) { out.add(p); p = context(p.parentBox) }
            return out.asReversed()
        }
        val x = chain(a)
        val y = chain(b)
        val k = x.indices.firstOrNull { it >= y.size || x[it] !== y[it] } ?: return false
        if (k >= y.size) return false
        val d = zOrder(x[k]) - zOrder(y[k])
        return d > 0f || d == 0f && NNStacking.precedes(y[k].owner ?: return false, x[k].owner ?: return false)
    }

    /** A descendant follows the page's scroll view itself: a sticky box, a virtual list. */
    private fun followsScroll(box: NNBox): Boolean =
        box.kind == NNBox.Kind.VIRTUAL || box.items.any { !it.isAnonymous && isSticky(it) || followsScroll(it) }

    /** Its frame, moved by its own transform, where it meets the viewport (`w` × `h`): left, top, right, bottom; null
     *  off screen. */
    private fun onScreen(b: NNBox, w: Float, h: Float): FloatArray? {
        val f = b.layoutFrame
        var l = 0f
        var t = 0f
        var r = f[2]
        var bt = f[3]
        val s = b.style
        val m = if (s != null && !dev.nextnative.render.NNTransform.isIdentity(s)) dev.nextnative.render.NNTransform.matrix(s, f[2], f[3], 1f) else null
        if (m != null) { // Matrix.getValues order: the corners mapped
            l = Float.MAX_VALUE; t = Float.MAX_VALUE; r = -Float.MAX_VALUE; bt = -Float.MAX_VALUE
            for (x in floatArrayOf(0f, f[2])) for (y in floatArrayOf(0f, f[3])) {
                val q = m[6] * x + m[7] * y + m[8]
                val px = (m[0] * x + m[1] * y + m[2]) / q
                val py = (m[3] * x + m[4] * y + m[5]) / q
                l = minOf(l, px); r = maxOf(r, px); t = minOf(t, py); bt = maxOf(bt, py)
            }
        }
        val out = floatArrayOf(maxOf(f[0] + l, 0f), maxOf(f[1] + t, 0f), minOf(f[0] + r, w), minOf(f[1] + bt, h))
        return out.takeIf { it[0] < it[2] && it[1] < it[3] }
    }

    /** Two rects (left, top, right, bottom) overlap. */
    private fun meets(a: FloatArray, b: FloatArray) = a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

    /** Where a sticky box whose scrollport is the page's can be on screen (viewport coordinates, CSS px: left, top,
     *  right, bottom): the hull of its places at the page's first and last scroll offsets (its screen position only
     *  moves one way as the page scrolls; the page does not scroll sideways). */
    private fun reachable(box: NNBox, w: Float, h: Float): FloatArray? {
        val spec = specOf(box) ?: return null
        val parent = box.stickyParent ?: return null
        var ox = 0f // its parent's origin in the page
        var oy = 0f
        var p: NNBox? = parent
        while (p != null) { ox += p.layoutFrame[0]; oy += p.layoutFrame[1]; p = p.parentBox }
        val f = box.layoutFrame
        val pw = parent.layoutFrame[2]
        val ph = parent.layoutFrame[3]
        val dx = stickyShift(f[0], f[0] + f[2], -ox, w - ox, spec.left, spec.right, spec.limitLeft, pw - spec.limitRightInset)
        val out = floatArrayOf(Float.MAX_VALUE, Float.MAX_VALUE, -Float.MAX_VALUE, -Float.MAX_VALUE)
        for (y in floatArrayOf(0f, maxOf(0f, document.contentHeight - h))) {
            val top = y - oy
            val dy = stickyShift(f[1], f[1] + f[3], top, top + h, spec.top, spec.bottom, spec.limitTop, ph - spec.limitBottomInset)
            out[0] = minOf(out[0], ox + f[0] + dx); out[2] = maxOf(out[2], ox + f[0] + dx + f[2])
            out[1] = minOf(out[1], oy + f[1] + dy - y); out[3] = maxOf(out[3], oy + f[1] + dy - y + f[3])
        }
        return out
    }

    /** A sticky box's shift (CSS px: x, y) with the page scrolled to `y` in a `w` × `h` viewport, null when a box around
     *  it clips (its scrollport is no page's): main's sticky pass keeps it in `NNBox.stickyShift`, which a swap's rect
     *  reads before that pass ran (NNFormsBridge.segmentRect: a layout's sticky footer read the last page's shift). */
    fun stickyShiftAt(box: NNBox, w: Float, h: Float, y: Float): FloatArray? {
        val spec = specOf(box) ?: return null
        val parent = box.stickyParent ?: return null
        var ox = 0f
        var oy = 0f
        var p: NNBox? = parent
        while (p != null) {
            if (p.placement?.isRoot != true && p.style?.clipsContent == true) return null
            ox += p.layoutFrame[0]; oy += p.layoutFrame[1]; p = p.parentBox
        }
        val f = box.layoutFrame
        val top = y - oy
        return floatArrayOf(
            stickyShift(f[0], f[0] + f[2], -ox, w - ox, spec.left, spec.right, spec.limitLeft, parent.layoutFrame[2] - spec.limitRightInset),
            stickyShift(f[1], f[1] + f[3], top, top + h, spec.top, spec.bottom, spec.limitTop, parent.layoutFrame[3] - spec.limitBottomInset))
    }

    /** A box with its in-flow and positioned descendants (up to boxes that clip), in its own coordinates: left, top,
     *  right, bottom. */
    private fun extent(box: NNBox): FloatArray {
        val r = floatArrayOf(0f, 0f, box.layoutFrame[2], box.layoutFrame[3])
        if (box.style?.clipsContent == true) return r
        for (item in box.items) {
            if (item.layoutFrame[2] < 0f) continue // not laid out
            val e = extent(item)
            val x = item.layoutFrame[0]
            val y = item.layoutFrame[1]
            r[0] = minOf(r[0], x + e[0]); r[1] = minOf(r[1], y + e[1]); r[2] = maxOf(r[2], x + e[2]); r[3] = maxOf(r[3], y + e[3])
        }
        return r
    }

    /** A stacking context box (null: the root's). */
    private class Context(@JvmField val box: NNBox?)

    /** The stacking context a sticky box paints in when its scrollport is the page's: `Context(null)` the root's,
     *  `Context(b)` an ancestor's that only orders (a positioned z-index, `isolation`: tailadmin's `body { relative z-1 }`;
     *  a group effect such as opacity or a filter would be lost in the fixed layer; such a context hosted in an ancestor's,
     *  as a z-index under a plain parent is, counts too: the root's stacking context needs no z-index of its own); null:
     *  not movable (a clip or scroll container, a box another box hosts or may host that makes no such context
     *  (dom/NNStacking candidates), another stacking context, a virtual row, an overlay's or a sheet's content, but a full-screen route's, whose sheet's
     *  root is `root`). */
    private fun scrollsWithPage(box: NNBox, root: NNBox? = null): Context? {
        var p = box.parentBox
        var context: NNBox? = null
        while (p != null) {
            val cur = p
            if (cur === root || cur.placement?.isRoot == true) return Context(context)
            if (!cur.isAnonymous) {
                val s = cur.owner?.style ?: return null
                if (s.clips || cur.kind == NNBox.Kind.VIRTUAL) return null
                if (NNPaint.isStackingContext(s, cur.placement?.flexOrGridItem == true, cur.animatesStacking)) {
                    // re-hosted or not (a z-index under a parent that is no stacking context paints in an ancestor's,
                    // NNStacking: tailadmin's `body { relative z-1 }` under a plain wrapper), it paints its content
                    if (cur.animatesStacking || !ordersOnly(s)) return null
                    if (context == null) context = cur
                } else if (cur.stackingCandidate || cur.paintHost != null) return null
            }
            p = cur.parentBox
        }
        return null
    }

    /** The stacking context a fixed box paints in (its static parent's chain; null: the root's). */
    private fun context(parent: NNBox?): NNBox? {
        var p = parent
        while (p != null && p.placement?.isRoot != true) {
            val s = p.owner?.style
            if (!p.isAnonymous && s != null && NNPaint.isStackingContext(s, p.placement?.flexOrGridItem == true, p.animatesStacking)) return p
            p = p.parentBox
        }
        return null
    }

    /** A stacking context made by a z-index or `isolation` alone (no opacity, transform, filter, mask, clip-path, blend,
     *  backdrop, perspective, containment). */
    private fun ordersOnly(s: NNComputedStyle): Boolean =
        (s[NNProp.opacity].number ?: 1.0) >= 1 && dev.nextnative.render.NNTransform.isIdentity(s) && (s[NNProp.filter].list ?: emptyList()).isEmpty() &&
            (s[NNProp.backdropFilter].list ?: emptyList()).isEmpty() && s[NNProp.perspective].number == null &&
            s[NNProp.transformStyle].keyword != "preserve-3d" && (s[NNProp.mixBlendMode].keyword ?: "normal") == "normal" &&
            s[NNProp.clipPath].keyword == "none" && s[NNProp.mask].keyword == "none" &&
            !dev.nextnative.style.NNContainment.isContainer(s.containment())

    /** The fixed layer's mounted children: the fixed boxes (`mounted`, in their order) with the raised boxes
     *  among them in document order. */
    fun fixedChildren(mounted: Array<NNBox>): Array<NNBox> = children(mounted, inFixed, fixed, fixedOrder)

    /** The top layer's, as `fixedChildren`. */
    fun topChildren(mounted: Array<NNBox>): Array<NNBox> = children(mounted, inTop, top, top.indices.toList())

    private fun children(mounted: Array<NNBox>, into: Raised, fixed: List<NNBox>, fixedOrder: List<Int>): Array<NNBox> {
        val raised = into.boxes
        if (raised.isEmpty()) return mounted
        val out = ArrayList<NNBox>(mounted.size + raised.size)
        var r = 0
        for (item in mounted) {
            val j = fixed.indexOf(item)
            val o = if (j >= 0) fixedOrder[j] else Int.MAX_VALUE
            while (r < raised.size && into.order[r] < o) out.add(raised[r++])
            out.add(item)
        }
        while (r < raised.size) out.add(raised[r++])
        return out.toTypedArray()
    }

    /** The sticky boxes of the last layout with their insets. A table part's containing block is the table (CSS 2.1
     *  §17.4, Position 3 §3.4; Chrome: a sticky <th> stays on screen while the table does, not its row): its limits are
     *  the table's content box in its parent's coordinates (as NNPositioning.swift). */
    fun stickySpecs(): List<NNStickySpec> {
        val specs = sticky.mapNotNull { b -> specOf(b).also { b.stickySpec = it } }
        if (lowered.isEmpty() && raised.none { !isSticky(it) }) return specs
        val moved = raised.filter { !isSticky(it) } + lowered.filter { !it.isReleased && it.paintHost !== fixedRoot && it.paintHost !== topRoot }
        lowered.clear()
        return specs + moved.mapNotNull { specOf(it, sticks = false) }
    }

    /** `sticks` false: an absolute box `raise` moved, or moved back (its insets are no sticky ones). */
    private fun specOf(box: NNBox, sticks: Boolean = true): NNStickySpec? {
        val s = box.owner?.style ?: return null
        val parent = box.stickyParent
        var block = parent
        var sx = 0f // the block's origin in the parent's coordinates
        var sy = 0f
        var bw = parent?.layoutFrame?.get(2) ?: 0f
        var bh = parent?.layoutFrame?.get(3) ?: 0f
        var depth = 0
        if (s.display.startsWith("table-")) {
            var t = parent
            var ox = 0f
            var oy = 0f
            var n = 0
            while (t != null && t.kind != NNBox.Kind.TABLE) { ox += t.layoutFrame[0]; oy += t.layoutFrame[1]; t = t.parentBox; n++ }
            if (t != null) { block = t; sx = -ox; sy = -oy; bw = t.layoutFrame[2]; bh = t.layoutFrame[3]; depth = n }
        }
        val ph = parent?.layoutFrame?.get(3) ?: 0f
        val pw = parent?.layoutFrame?.get(2) ?: 0f
        val ins = block?.insets
        val inSheet = box.paintHost === topRoot
        val raisedBox = inSheet || box.paintHost === fixedRoot
        val d = document.density
        fun inset(p: NNProp) = if (sticks) s[p].number?.toFloat() else null
        return NNStickySpec(box, inset(NNProp.top), inset(NNProp.bottom),
            sy + (ins?.get(1) ?: 0f) + (s[NNProp.marginTop].number ?: 0.0).toFloat(),
            ph - (sy + bh) + (ins?.get(3) ?: 0f) + (s[NNProp.marginBottom].number ?: 0.0).toFloat(),
            inset(NNProp.left), inset(NNProp.right),
            sx + (ins?.get(0) ?: 0f) + (s[NNProp.marginLeft].number ?: 0.0).toFloat(),
            pw - (sx + bw) + (ins?.get(2) ?: 0f) + (s[NNProp.marginRight].number ?: 0.0).toFloat(),
            raisedBox, box.hostOffset[0], box.hostOffset[1],
            if (raisedBox) (pw * d).roundToInt() else 0, if (raisedBox) (ph * d).roundToInt() else 0, depth, if (inSheet) rootOf(box) else null)
    }
}

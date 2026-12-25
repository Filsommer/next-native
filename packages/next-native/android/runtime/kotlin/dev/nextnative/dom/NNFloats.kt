// Floats (CSS 2.1 §9.5), after Yoga's layout of the block flow: each float is a Yoga root of its own
// (shrink-to-fit in its containing block, nn_inline.h), placed by the float rules in its block formatting context; the
// in-flow boxes then make room through what Yoga already lays out: clearance and a formatting context root beside floats
// are extra margins, lines beside floats are shortened (NNTextLayout.exclusions), and a root holds its floats with an
// empty box after its content (`floatSpacer`). The document lays out again while any of those change. Pages without
// floats never get here (`Pass.isEmpty`). The twin of iOS's DOM/NNFloats.swift.
package dev.nextnative.dom

import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainment
import dev.nextnative.style.NNProp
import dev.nextnative.text.NNTextLayout
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

object NNFloats {
    enum class Side { LEFT, RIGHT }

    /** The side a child of style `cs` floats to in a container of style `s` (null: none; not in a flex or grid
     *  container, whose children are flex or grid items). The logical values follow the container's direction. */
    fun side(cs: NNComputedStyle, s: NNComputedStyle): Side? {
        val k = cs[NNProp.float].keyword
        if (k == null || k == "none") return null
        if (s.display == "flex" || s.display == "inline-flex" || s.display == "grid" || s.display == "inline-grid") return null
        return when (k) {
            "left" -> Side.LEFT
            "right" -> Side.RIGHT
            "inline-start" -> if (s.isRTL) Side.RIGHT else Side.LEFT
            "inline-end" -> if (s.isRTL) Side.LEFT else Side.RIGHT
            else -> null
        }
    }

    /** The sides `clear` clears: bit 1 left, bit 2 right (the logical values by the container's direction). */
    private fun clears(s: NNComputedStyle?, parent: NNComputedStyle?): Int = when (s?.get(NNProp.clear)?.keyword) {
        "left" -> 1
        "right" -> 2
        "both" -> 3
        "inline-start" -> if (parent?.isRTL == true) 2 else 1
        "inline-end" -> if (parent?.isRTL == true) 1 else 2
        else -> 0
    }

    /** The margins the float pass adds to an in-flow box (0 top: clearance or moving down past floats; 1 left, 2 right: a
     *  formatting context root beside floats), on top of the Yoga margins its sync set (`base`; `last`: the value the
     *  pass set, so that a sync setting them again is noticed). */
    class Shift {
        internal val base = FloatArray(3)
        internal val last = floatArrayOf(Float.NaN, Float.NaN, Float.NaN)
        internal val amount = FloatArray(3)
    }
    private val shiftEdges = intArrayOf(NNYogaNative.EDGE_TOP, NNYogaNative.EDGE_LEFT, NNYogaNative.EDGE_RIGHT)
    /** The horizontal sizes a `stretch` beside floats narrows, with their NNYogaNative.styleWidth index. */
    private val stretchProps = listOf(NNProp.width to 0, NNProp.minWidth to 1, NNProp.maxWidth to 2)

    /** How much of the box's Yoga margin on edge `i` is the pass's. */
    private fun applied(box: NNBox, i: Int): Float {
        val cur = NNYogaNative.styleMargin(box.yoga, shiftEdges[i])
        return if (!cur.isNaN() && cur == box.floatShift.last[i]) box.floatShift.amount[i] else 0f
    }

    /** The box's own margin on edge `i`, without the pass's. */
    private fun baseMargin(box: NNBox, i: Int): Float {
        val cur = NNYogaNative.styleMargin(box.yoga, shiftEdges[i])
        return if (cur.isNaN()) 0f else cur - applied(box, i)
    }

    /** Gives the box `amount` more margin on edge `i`; true when its Yoga style changed. */
    private fun shift(box: NNBox, i: Int, amount: Float): Boolean {
        val sh = box.floatShift
        val cur = NNYogaNative.styleMargin(box.yoga, shiftEdges[i])
        if (cur.isNaN() || cur != sh.last[i]) { // its sync set it again: no shift in it
            sh.base[i] = if (cur.isNaN()) 0f else cur
            sh.amount[i] = 0f
        }
        if (abs(sh.amount[i] - amount) <= 0.001f) return false
        if (amount == 0f && cur.isNaN()) return false
        val want = sh.base[i] + amount
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MARGIN, shiftEdges[i], want)
        sh.last[i] = want
        sh.amount[i] = amount
        return true
    }

    /** Whether the box establishes a block formatting context (CSS 2.1 §9.4.1, CSS Display 3 §2.5): it holds the floats
     *  inside it and avoids the floats around it (iOS's isRoot). */
    fun isRoot(box: NNBox): Boolean {
        if (box.isAnonymous) return false
        val el = box.owner ?: return true
        val s = el.style ?: return true
        val place = box.placement
        if (el.parent == null || place?.isRoot == true || box.floatSide != null || box.isOutOfFlow) return true
        if (box.parentBox?.floatScope == true) return true // a sheet's content (in a dialog, fixed or popup)
        if (box.inlineHost != null || place?.atomic == true || place?.inlineAlign != null || place?.flexOrGridItem == true) return true
        // (an inline element wrapping blocks is laid out as a block box: NNDocument.isInlineLevel)
        if (box.kind != NNBox.Kind.CONTAINER && box.kind != NNBox.Kind.TEXT || s.display != "block" && s.display != "inline") return true
        if (el.listParent?.virtual != null || box.sizeContainment != 0) return true
        return NNIntrinsic.makesBlockContext(el, s) || NNContainment.isContainer(s.containment()) || s[NNProp.containerType].keyword != "normal"
    }

    /** Child order: floats paint above the in-flow, non-positioned blocks of their container (CSS 2.1 Appendix E, step 4
     *  after step 3), below its positioned ones; document order otherwise (no float: unchanged). */
    fun paintOrder(items: List<NNBox>): List<NNBox> {
        if (items.none { it.floatSide != null }) return items
        fun positioned(b: NNBox) = !b.isAnonymous && (b.owner?.style?.get(NNProp.position)?.keyword ?: "static") != "static"
        return items.filter { it.floatSide == null && !positioned(it) } + items.filter { it.floatSide != null } +
            items.filter { it.floatSide == null && positioned(it) }
    }

    /** The document's floats and the formatting context roots that hold them. */
    class Pass {
        private val floats = ArrayList<WeakReference<NNBox>>()
        private val roots = ArrayList<WeakReference<NNBox>>()
        val isEmpty: Boolean get() = floats.isEmpty() && roots.isEmpty()

        /** A box synced as a float (NNDocument.syncFloat). */
        fun register(box: NNBox) {
            if (floats.none { it.get() === box }) floats.add(WeakReference(box))
            if (box.layoutFrame[2] < 0) NNYogaNative.calculateAtomic(box.yoga, 0f, Float.NaN) // laid out before it is placed
        }

        /** Places the floats after a layout; true when an in-flow box changed (lay out again). [row]: only the floats in
         *  that virtual list row, a Yoga root of its own that its list lays out (NNVirtualList.ensure), which the
         *  document's layout does not reach; null: the floats outside rows and outside the fixed layers (NNDocument.layout). */
        fun run(row: NNBox? = null): Boolean = runIn { it === row }

        /** The floats in these items of a root laid out apart (`floatScope`: the fixed layer's or the top layer's in
         *  NNPositioning.layoutFixed, a sheet's in NNSheets.layout), after its layout. */
        fun runLayer(boxes: List<NNBox>): Boolean = runIn { s -> s != null && boxes.any { it === s } }

        private inline fun runIn(mine: (NNBox?) -> Boolean): Boolean {
            // (a float no longer among its container's items, display: none or removed)
            floats.removeAll { val b = it.get(); b == null || b.floatSide == null || b.owner == null || b.isReleased || b.parentBox?.items?.contains(b) != true }
            val found = ArrayList<Pair<NNBox, Int>>()
            val document = mine(null)
            for (f in floats) {
                val box = f.get() ?: continue
                val r = root(box) ?: continue
                val (scope, rowElement) = scopeOf(r.first)
                // a float in a built row that changed since it was placed (its content, its size; its own Yoga root,
                // which never dirties the row's): the row is laid out again with its floats (NNVirtualList.ensure)
                if (document && rowElement != null && NNYogaNative.isDirty(box.yoga)) rowElement.listParent?.virtual?.remeasure(rowElement)
                if (found.none { it.first === r.first } && mine(scope)) found.add(r)
            }
            var changed = false
            val others = ArrayList<WeakReference<NNBox>>() // the roots of other scopes: not this pass's
            // a root no longer holding floats: its lines and margins as without them, its spacer given back
            for (r in roots) {
                val root = r.get() ?: continue
                if (!mine(scopeOf(root).first)) { others.add(r); continue }
                if (found.any { it.first === root }) continue
                if (Context().run(root)) changed = true
                val sp = root.floatSpacer ?: continue
                root.floatSpacer = null
                root.setItems(root.items.filter { it !== sp })
                changed = true
            }
            roots.clear()
            roots.addAll(others)
            for (r in found) roots.add(WeakReference(r.first))
            for ((root, _) in found.sortedBy { it.second }) { // a float's own floats after it is laid out
                if (Context().run(root)) { changed = true; dirtyHost(root) }
            }
            return changed
        }

        /** What lays out a formatting context root (the root itself or its nearest ancestor that is one): a virtual list
         *  row (second: its element), an item of a root laid out apart (a fixed box, also before its layer has it), or
         *  null: the document. */
        private fun scopeOf(root: NNBox): Pair<NNBox?, NNElement?> {
            var e = root.owner
            while (e != null) {
                if (e.listParent?.virtual != null) return e.box to e
                val b = e.box
                if (b != null && b.owner === e && (b.inFixedLayer || b.parentBox?.floatScope == true)) return b to null
                e = e.parent
            }
            return null to null
        }

        /** The formatting context root around a float and how deep it is (null: detached). */
        private fun root(box: NNBox): Pair<NNBox, Int>? {
            var e = box.owner?.parent
            while (e != null) {
                val b = e.box
                if (e.style?.display != "contents" && b != null && b.owner === e && isRoot(b)) {
                    var depth = 0
                    var p = e.parent
                    while (p != null) { depth++; p = p.parent }
                    return b to depth
                }
                e = e.parent
            }
            return null
        }

        /** A root laid out as a Yoga tree of its own (an atomic inline, a grid item…): the box that lays it out measures
         *  it again (also NNDocument.resolveIntrinsicHeights: any box in such a root). */
        internal fun dirtyHost(root: NNBox) {
            var b: NNBox? = root
            while (b != null) {
                val host = b.inlineHost
                if (host != null) { NNYogaNative.markDirty(host.yoga); dirtyHost(host); return }
                if (b.floatSide != null) return // laid out by its own context's pass
                val parent = b.parentBox ?: return
                if (parent.kind == NNBox.Kind.GRID || parent.kind == NNBox.Kind.TABLE || parent.kind == NNBox.Kind.TABLE_PART) {
                    NNYogaNative.markDirty(parent.yoga); dirtyHost(parent); return
                }
                b = parent
            }
        }
    }

    /** One block formatting context's floats, placed in document order (coordinates: the root's content box, CSS px). */
    private class Context {
        class Placed(val x: Float, val y: Float, val w: Float, val h: Float, val side: Side)
        val placed = ArrayList<Placed>()
        /** The top of the last float placed (CSS 2.1 §9.5.1 rule 5: none goes higher). */
        var lastTop = -Float.MAX_VALUE
        var changed = false
        /** The widest row of floats side by side at their max-content widths (the root's max-content contribution). */
        var widest = 0f
        /** The root is as wide as its content (shrink-to-fit): the floats and the inline content beside them add up in
         *  its max-content width (one line of inline content holds its floats: CSS 2.1 §10.3.5, Blink's inline min-max
         *  sizes; iOS's twin). */
        var contentSized = false
        /** What a content-sized root's content box may take: its parent's content box less its own margins, padding and
         *  border; an absolutely positioned root's is its containing block's from its static position or inset (CSS 2.1
         *  §10.3.7; iOS's twin). */
        var room = Float.MAX_VALUE

        /** Floats and inline content side by side, within the root's room (the floats alone as before). */
        private fun beside(floats: Float, text: Float): Float = max(floats, min(floats + text, room))
        val done = HashSet<NNBox>()
        /** The texts whose lines are shortened by floats: measured again when the spacer's width changes (NNBox.measureContent; iOS's twin). */
        val beside = ArrayList<NNBox>()

        fun run(root: NNBox): Boolean {
            val rs = root.owner?.style
            contentSized = rs?.let { root.documentRef.contentSized(root, it) } ?: false
            val p = root.parentBox
            if (contentSized && rs != null && p != null) {
                // layout: [x, y, w, h, margin l t r b, padding l t r b, border l t r b] (a shared array: one read at a time)
                val position = rs[NNProp.position].keyword
                if (position == "absolute" || position == "fixed") {
                    val cb = root.containingBlockPaddingBox(position == "fixed") // in the root's border box
                    val rl = root.readLayout()
                    val own = rl[8] + rl[10] + rl[12] + rl[14]
                    val fromRight = rs[NNProp.left].keyword == "auto" && (rs[NNProp.right].keyword != "auto" || p.owner?.style?.isRTL == true)
                    room = max(0f, (if (fromRight) rl[2] - cb[0] - rl[4] else cb[0] + cb[2] - rl[6]) - own)
                } else {
                    val pl = p.readLayout()
                    val parentContent = pl[2] - pl[8] - pl[10] - pl[12] - pl[14]
                    val rl = root.readLayout()
                    room = max(0f, parentContent - rl[4] - rl[6] - rl[8] - rl[10] - rl[12] - rl[14])
                }
            }
            val l = root.readLayout()
            val inner = root.sizeContainment != 0 // its children are laid out in its content box
            walk(root, -(l[8] + l[12]), -(l[9] + l[13]), inner)
            spacer(root)
            return changed
        }

        /** The in-flow content of a block container `box` (its border box at ox, oy), in document order. */
        fun walk(box: NNBox, ox: Float, oy: Float, childrenAtContent: Boolean = false) {
            val l = box.readLayout()
            val cbX = ox + l[8] + l[12]
            val cbY = oy + l[9] + l[13]
            val cbW = max(0f, l[2] - l[8] - l[12] - l[10] - l[14])
            val cbH = max(0f, l[3] - l[9] - l[13] - l[11] - l[15])
            val bx = if (childrenAtContent) cbX else ox
            val by = if (childrenAtContent) cbY else oy
            // where a float met next sits at the highest: the bottom margin edge of the in-flow box before it, as laid out
            // (its margins collapsed so far; Chrome), or the content box's top
            var cursor = cbY
            var rowWidth = 0f
            var lineText: Float? = null // the max-content width of the inline content since the last block (contentSized)
            for (item in box.items) {
                if (item === box.floatSpacer) continue
                if (item.floatSide != null) {
                    // a float that clears starts a new row (as NNIntrinsic.floatRows; iOS's twin)
                    if ((item.owner?.style?.get(NNProp.clear)?.keyword ?: "none") != "none") { widest = max(widest, rowWidth); rowWidth = 0f }
                    if (item !in done) rowWidth += place(item, box, ox, oy, cbX, cbY, cbW, cbH, cursor)
                    lineText?.let { widest = max(widest, beside(rowWidth, it)) }
                    continue
                }
                var textWidth = 0f
                if (contentSized && !item.isOutOfFlow) {
                    if (item.kind == NNBox.Kind.TEXT) textWidth = NNIntrinsic.maxContentWidth(item) + NNIntrinsic.horizontalMargins(item)
                    // the container's own inline content (an anonymous run) shares a line with the floats; a block of
                    // text does not: the root is as wide as the wider (Yoga's), its lines wrap beside the floats (Blink)
                    if (item.kind == NNBox.Kind.TEXT && item.isAnonymous) {
                        lineText = max(lineText ?: 0f, textWidth)
                        if (rowWidth > 0f) widest = max(widest, beside(rowWidth, textWidth))
                    } else lineText = null
                }
                if (item.isOutOfFlow) { // an inline-level absolute box: the line it would start here (NNBox.applyLayout)
                    if (item.owner?.style?.inlineLevel == true) {
                        val b = band(cursor, 0.01f, cbX, cbW)
                        val sl = b[0] - ox
                        val sr = b[1] - ox
                        val old = item.staticBand
                        if (old == null || old[0] != sl || old[1] != sr) { item.staticBand = floatArrayOf(sl, sr); changed = true }
                    }
                    continue
                }
                val il = item.readLayout()
                val left = il[0]; val top = il[1]; val iw = il[2]; val ih = il[3]; val mb = il[7]
                val s = if (item.isAnonymous) null else item.owner?.style
                // clearance (CSS 2.1 §9.5.2): the border edge below the cleared floats' bottom, if above it
                val unshifted = by + top - applied(item, 0)
                var down = 0f
                val c = clears(s, box.owner?.style)
                if (c != 0) {
                    var bottom = -Float.MAX_VALUE
                    for (p in placed) if (if (p.side == Side.LEFT) c and 1 != 0 else c and 2 != 0) bottom = max(bottom, p.y + p.h)
                    down = max(0f, bottom - unshifted)
                }
                val root = isRoot(item)
                if (root || item.kind != NNBox.Kind.CONTAINER && item.kind != NNBox.Kind.TEXT) {
                    down = avoid(item, iw, ih, cbX, cbW, unshifted + down) - unshifted
                } else {
                    for (i in 1..2) if (shift(item, i, 0f)) changed = true
                }
                if (shift(item, 0, down)) changed = true
                val y = unshifted + down
                if (!root && item.kind == NNBox.Kind.TEXT) {
                    val runFloats = lines(item, bx + left, y) // floats met in its text, beside it on its max-content line
                    if (contentSized && runFloats > 0f) widest = max(widest, beside((if (item.isAnonymous) rowWidth else 0f) + runFloats, textWidth))
                }
                else if (!root && item.kind == NNBox.Kind.CONTAINER) walk(item, bx + left, y)
                // its bottom margin as collapsed, also when the container took it over (a last child's: Chrome places the
                // float below it); after an empty box, the end of the margins adjoining so far (not the next box's)
                cursor = y + ih + if (item.collapsesThrough) item.strutBelow else item.collapsedBottom?.value ?: mb
            }
            widest = max(widest, rowWidth)
        }

        /** Places a float in this context below `anchor` (CSS 2.1 §9.5.1); returns its max-content margin box width. */
        fun place(f: NNBox, parent: NNBox, ox: Float, oy: Float, cbX: Float, cbY: Float, cbW: Float, cbH: Float, anchor: Float): Float {
            done.add(f)
            // its max-content width (side by side with the others: the root's contribution), then shrink-to-fit in its
            // containing block (CSS 2.1 §10.3.5), its percentages against it
            var maxContent = Float.NaN
            var line = cbW
            if (f.owner?.style?.get(NNProp.width)?.number == null) {
                NNYogaNative.calculateAtomic(f.yoga, Float.NaN, f.floatBlockHeight) // (its percentage heights' basis)
                val m = f.readLayout()
                val margins = m[4] + m[6]
                maxContent = m[2] + margins
                // shrink-to-fit is at least the min-content width (a `pre` line wider than the containing block: Yoga's
                // fit-content would clamp it to the block); its percentages then resolve against that width
                line = max(line, min(NNIntrinsic.minContentWidth(f) + margins, maxContent))
            }
            NNYogaNative.calculateAtomic(f.yoga, line, f.floatBlockHeight)
            val fl = f.readLayout()
            // (its width before Yoga rounds it to the pixel grid: three `w-1/3` floats fit their line; NNMeasuredWidth), in
            // browsers' 1/64 px layout units (floored; Swift: NNFloats.place)
            val w = floor((NNYogaNative.measuredWidth(f.yoga) + fl[4] + fl[6]) * 64f) / 64f
            val h = fl[3] + fl[5] + fl[7]
            val side = f.floatSide ?: Side.LEFT
            var y = max(anchor, lastTop)
            val c = clears(f.owner?.style, parent.owner?.style) // a float's clear: below those floats
            if (c != 0) for (p in placed) if (if (p.side == Side.LEFT) c and 1 != 0 else c and 2 != 0) y = max(y, p.y + p.h)
            var x = if (side == Side.LEFT) cbX else cbX + cbW - w
            for (k in 0..placed.size) {
                val band = band(y, max(h, 0.01f), cbX, cbW)
                if (band[2].isNaN() || band[1] - band[0] >= w - 0.01f) {
                    x = if (side == Side.LEFT) band[0] else band[1] - w
                    break
                }
                y = band[2]
            }
            placed.add(Placed(x, y, w, h, side))
            lastTop = y
            f.floatOrigin[0] = x - ox // its margin box in the container's border box
            f.floatOrigin[1] = y - oy
            f.applyLayout(f.floatOrigin[0], f.floatOrigin[1])
            return if (maxContent.isNaN()) w else maxContent
        }

        /** The room between the floats that overlap rows `y` to `y + h` in the containing block: left, right, and the
         *  highest bottom edge among them (NaN: none overlaps). */
        fun band(y: Float, h: Float, cbX: Float, cbW: Float): FloatArray {
            var left = cbX
            var right = cbX + cbW
            var lowest = Float.NaN
            for (p in placed) {
                if (!(p.y < y + h && p.y + p.h > y && p.h > 0)) continue
                if (p.side == Side.LEFT) left = max(left, p.x + p.w) else right = min(right, p.x)
                lowest = if (lowest.isNaN()) p.y + p.h else min(lowest, p.y + p.h)
            }
            return floatArrayOf(left, right, lowest)
        }

        /** A formatting context root, a table or a replaced box in the flow (CSS 2.1 §9.5): its border box beside the
         *  floats' margin boxes (an auto width narrows), moved down past them while it does not fit (its own width, or its
         *  min-content width when auto). Returns its border box's top. */
        fun avoid(item: NNBox, iw: Float, ih: Float, cbX: Float, cbW: Float, top: Float): Float {
            val s = if (item.isAnonymous) null else item.owner?.style
            val fixed = s?.get(NNProp.width)?.number != null || item.kind == NNBox.Kind.IMAGE || item.kind == NNBox.Kind.HOSTED ||
                item.kind == NNBox.Kind.TABLE || item.kind == NNBox.Kind.CONTROL
            var need = if (fixed) iw else NNIntrinsic.minContentWidth(item)
            // `stretch` widths (CSS Sizing 4 §3.1) fill the room beside the floats as an auto width does (Chrome; WPT
            // stretch/bfc-next-to-float-2): with `width` or `max-width: stretch` the box fits where its min-content does,
            // with `min-width: stretch` where its own px width does (its laid-out width is last pass's stretch)
            val stretch = if (s == null) emptyList() else stretchProps.filter { NNYoga.isStretch(s[it.first]) }
            if (s != null && stretch.isNotEmpty()) {
                val il = item.readLayout()
                val pb = if (s[NNProp.boxSizing].keyword == "content-box") il[8] + il[12] + il[10] + il[14] else 0f
                need = if (stretch.any { it.first != NNProp.minWidth }) NNIntrinsic.minContentWidth(item, ownWidth = false)
                    else s[NNProp.width].number?.let { it.toFloat() + pb } ?: NNIntrinsic.minContentWidth(item)
            }
            val ml = baseMargin(item, 1)
            val mr = baseMargin(item, 2)
            var y = top
            var l = 0f
            var r = 0f
            for (k in 0..placed.size) {
                val band = band(y, max(ih, 0.01f), cbX, cbW)
                if (band[2].isNaN()) break
                val left = max(cbX + ml, band[0])
                val right = min(cbX + cbW - mr, band[1])
                if (right - left >= need - 0.01f) { l = left - (cbX + ml); r = (cbX + cbW - mr) - right; break }
                y = band[2]
            }
            if (shift(item, 1, l)) changed = true
            if (shift(item, 2, r)) changed = true
            // the stretch size less what the floats take (the sync's value where none is beside it)
            val place = item.placement
            if (s != null && place != null) {
                for ((p, which) in stretch) {
                    val full = NNYoga.stretchWidth(p, s, place) ?: continue
                    val want = max(0f, full - l - r)
                    val cur = NNYogaNative.styleWidth(item.yoga, which)
                    if (cur.isNaN() || abs(cur - want) > 0.001f) {
                        NNYogaNative.set(item.yoga, if (which == 0) NNYogaNative.SET_WIDTH else if (which == 1) NNYogaNative.SET_MIN_WIDTH else NNYogaNative.SET_MAX_WIDTH, 0, want)
                        changed = true
                    }
                }
            }
            return y
        }

        /** A text box in the flow (its border box at ox, oy): the floats met in its text go on their lines (beside the
         *  line when they fit in what the content before them leaves, else below it), then its lines make room for every
         *  float placed so far. */
        /** Returns the max-content margin-box widths of the floats met in its text (a shrink-to-fit root counts them). */
        fun lines(item: NNBox, ox: Float, oy: Float): Float {
            val text = item.text ?: return 0f
            var floatsWidth = 0f
            val l = item.readLayout()
            val il = l[0]; val it = l[1]
            val cx = ox + l[8] + l[12]
            val cy = oy + l[9] + l[13]
            val cw = max(0f, l[2] - l[8] - l[12] - l[10] - l[14])
            val ch = max(0f, l[3] - l[9] - l[13] - l[11] - l[15])
            val parent = item.owner?.box
            val met = ArrayList<Int>() // where in the text each float this text places was met (placed's last entries)
            if (item.runFloats.isNotEmpty() && parent != null) {
                val px = ox - il
                val py = oy - it
                for ((f, offset) in item.runFloats) {
                    if (f.floatSide == null) continue
                    var anchor = cy
                    val line = text.line(offset, cw, hang = true)
                    if (line != null) {
                        val fl = f.readLayout()
                        val fw = fl[2] + fl[4] + fl[6]
                        // beside the line when the line's indent, the content before it and the float fit in the room the
                        // floats placed so far leave there (those met before it on that line count; this one is not placed
                        // yet: CSS 2.1 §9.5.1 rules 6-8), else below it (iOS's twin)
                        fun fits(top: Float, bottom: Float, before: Float): Boolean {
                            val b = band(cy + top, max(bottom - top, 0.01f), cx, cw)
                            return before + fw <= b[1] - b[0] + 0.01f
                        }
                        // starting its line: met at the end of the one before (where this one starts; iOS's twin)
                        anchor = cy + if (line[2] >= 0.01f) (if (fits(line[0], line[1], line[3] + line[2])) line[0] else line[1])
                            else if (line[4].isNaN()) 0f else if (fits(line[4], line[5], line[6])) line[4] else line[5]
                    }
                    floatsWidth += place(f, parent, px, py, cx, cy, cw, ch, anchor)
                    met.add(offset)
                }
            }
            val ex = ArrayList<NNTextLayout.Exclusion>()
            val mine = placed.size - met.size
            for ((i, p) in placed.withIndex()) {
                if (!(p.y + p.h > cy && p.h > 0)) continue
                val left = if (p.side == Side.LEFT) p.x + p.w - cx else 0f
                val right = if (p.side == Side.RIGHT) cx + cw - p.x else 0f
                // (one beside the box, not in it: 0 wide, kept only for a clearing `<br>`, NNTextLayout.Exclusion.isZero)
                if (left <= 0 && right <= 0 && text.clears.isEmpty()) continue
                ex.add(NNTextLayout.Exclusion(p.y - cy, p.y + p.h - cy, max(0f, left), max(0f, right), if (i >= mine) met[i - mine] else -1,
                    if (p.side == Side.LEFT) 1 else 2))
            }
            if (text.exclusions != ex) {
                text.exclusions = ex
                item.textChanged()
                changed = true
            }
            if (ex.any { !it.isZero }) beside.add(item)
            return floatsWidth
        }

        /** The root holds its floats (CSS 2.1 §10.6.7): an empty box after its content reaches their bottom margin edge,
         *  as wide as they are side by side at their max-content widths (its own max-content width counts them). */
        fun spacer(root: NNBox) {
            if (root.kind != NNBox.Kind.CONTAINER) return
            if (placed.isEmpty()) { // none left: the spacer goes
                val sp = root.floatSpacer ?: return
                root.floatSpacer = null
                root.setItems(root.items.filter { it !== sp })
                changed = true
                return
            }
            var bottom = 0f
            for (p in placed) bottom = max(bottom, p.y + p.h)
            val sp = root.floatSpacer
            if (sp == null) {
                val b = NNBox(NNBox.Kind.CONTAINER, root.owner, true, root.documentRef)
                NNYogaNative.set(b.yoga, NNYogaNative.SET_ALIGN_SELF, 0, 1f) // flex-start
                NNYogaNative.set(b.yoga, NNYogaNative.SET_FLEX_SHRINK, 0, 0f)
                NNYogaNative.set(b.yoga, NNYogaNative.SET_HEIGHT, 0, 0f)
                // at most the root's content width (a percentage: no limit in the max-content pass), at least its widest
                // float: a shrink-to-fit root over floats that wrap is not their sum (iOS's twin; WPT fit-content-contribution-001)
                NNYogaNative.set(b.yoga, NNYogaNative.SET_MAX_WIDTH, 1, 100f)
                b.spacerSize[0] = 0f; b.spacerSize[1] = 0f; b.spacerSize[2] = 0f
                root.floatSpacer = b
                root.setItems(root.items + b)
                changed = true
                return // laid out once where it sits
            }
            val rl = root.readLayout()
            val inner = root.sizeContainment != 0
            val rootTop = rl[9] + rl[13]
            val top = sp.readLayout()[1] - (if (inner) 0f else rootTop) // in the content box
            val height = max(0f, bottom - top)
            val width = Math.ceil((widest * 64).toDouble()).toFloat() / 64
            var widestOne = 0f
            for (p in placed) widestOne = max(widestOne, p.w)
            // (never more than the floats side by side: a percentage min-width in a max-content measure; iOS's twin)
            val floor = min(Math.ceil((widestOne * 64).toDouble()).toFloat() / 64, Math.ceil((widest * 64).toDouble()).toFloat() / 64)
            if (abs(sp.spacerSize[2] - floor) > 0.01f) { NNYogaNative.set(sp.yoga, NNYogaNative.SET_MIN_WIDTH, 0, floor); sp.spacerSize[2] = floor; changed = true }
            if (abs(sp.spacerSize[1] - height) > 0.01f) { NNYogaNative.set(sp.yoga, NNYogaNative.SET_HEIGHT, 0, height); sp.spacerSize[1] = height; changed = true }
            if (abs(sp.spacerSize[0] - width) > 0.01f) {
                NNYogaNative.set(sp.yoga, NNYogaNative.SET_WIDTH, 0, width); sp.spacerSize[0] = width; changed = true
                for (t in beside) t.textChanged()
            }
        }
    }
}

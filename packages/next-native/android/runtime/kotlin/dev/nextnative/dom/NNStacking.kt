// Stacking across non-siblings (CSS 2.1 Appendix E, §9.9.1, §11.1.1), the twin of iOS's
// DOM/NNStacking.swift (the same code shape). Box views nest as the DOM does and siblings draw by z-order (NNGroup's
// drawing order), which is CSS's order among one parent's boxes. A box with a z-index under a parent that is no stacking
// context, and an absolute box whose containing block is above an ancestor that clips, are painted (and hit-tested) by
// CSS in an ancestor's stacking context: they are mounted as children of that ancestor (their paint host), at their
// frames offset by the boxes between. Every other view stays nested. Two cases of tree order among positioned boxes
// without a z-index (CSS 2.1 Appendix E step 8) are re-hosted too: a positioned atomic inline (or one making a stacking
// context) in an anonymous line box after a positioned sibling of the line (`lineHost`), and a relative box after an
// earlier one the nesting would paint it under (`lifts`).

package dev.nextnative.dom

import dev.nextnative.render.NNPaint
import dev.nextnative.render.NNTransform
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainment
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.abs
import kotlin.math.roundToInt

internal class NNStacking {
    /** Candidates (a z-index ≠ 0 that applies, absolutely positioned, or a positioned atomic inline) in the order they
     *  were noted. */
    private val entries = ArrayList<NNBox>()
    /** Relative boxes moved by their insets (`offsetRelative`): what paints after them is checked (`lifts`). */
    private val seeds = ArrayList<NNBox>()

    val isEmpty: Boolean get() = entries.isEmpty() && lifted.isEmpty() && seeds.isEmpty()

    /** From the sync, when a box's style or placement was applied. */
    fun note(box: NNBox, s: NNComputedStyle, flexOrGridItem: Boolean) {
        val position = s[NNProp.position].keyword ?: "static"
        val z = NNPaint.zOrder(s, flexOrGridItem, box.animatesStacking)
        val atomic = position != "absolute" && z > 0f && z < 1f && s.display.startsWith("inline") // `lineHost`
        // a fixed box placed in a container (not in the fixed layer) is out of flow there as an absolute box is
        val outOfFlow = position == "absolute" || position == "fixed" && !box.inFixedLayer
        val candidate = (position != "fixed" || outOfFlow) && position != "sticky" && box.floatSide == null &&
            (outOfFlow || abs(z) >= 1f || atomic)
        val seed = position == "relative" && !candidate && offsets(s)
        if (seed != box.offsetRelative) {
            box.offsetRelative = seed
            if (seed) seeds.add(box) // a box no longer one leaves at the next update
        }
        if (candidate == box.stackingCandidate) return // a candidate is in `entries` until it is none
        box.stackingCandidate = candidate
        if (candidate) entries.add(box) // a box no longer a candidate leaves at the next update
    }

    /** The absolute candidates with a z-index ≥ 1: NNPositioning.raiseInSheets mounts those over a route's fixed box in the top layer. */
    fun zIndexed(): List<NNBox> = entries.filter { it.stackingCandidate && !it.isReleased && it.style?.get(NNProp.position)?.keyword == "absolute" && zOrder(it) >= 1f }

    /** After a layout: every candidate's paint host and offset (px); the boxes whose mounted children or frames
     *  changed are marked. `raised`: those in a layer (NNPositioning.raise), left there. */
    fun update(density: Float, raised: Collection<NNBox> = emptyList()) {
        if (isEmpty) return
        val resolved = HashSet<NNBox>(raised)
        fun resolve(box: NNBox) {
            if (!resolved.add(box)) return
            val target = if (box.stackingCandidate && !box.isReleased) host(box, density, ::resolve) else null
            apply(box, if (target == null || target.host === box.parentBox) null else target)
        }
        for (b in ArrayList(entries)) resolve(b)
        // relative boxes over an earlier absolute guest without a z-index: into its host, after it (`lifts`)
        val lift = LinkedHashMap<NNBox, Host>()
        val walked = HashSet<NNBox>()
        val wasLifted = lifted.toHashSet()
        for (b in entries) {
            val h = b.paintHost ?: continue
            if (!b.stackingCandidate || b.isReleased || abs(zOrder(b)) >= 1f || !walked.add(h)) continue
            lifts(h, density, wasLifted, lift)
        }
        // relative boxes after a relative box moved by its insets, inside its later static siblings (a shifted table row
        // over the next row's relative cell): into its parent, after it
        for (b in seeds) {
            if (!b.offsetRelative || b.isReleased || b.paintHost != null) continue
            val p = b.parentBox ?: continue
            if (p.isAnonymous || !walked.add(p)) continue
            lifts(p, density, wasLifted, lift, seedsOnly = true)
        }
        seeds.removeAll { !it.offsetRelative || it.isReleased }
        for (b in lifted) if (b !in lift && !b.stackingCandidate) apply(b, null)
        lifted.clear()
        lifted.addAll(lift.keys)
        for ((b, h) in lift) apply(b, h)
        entries.removeAll { !it.stackingCandidate || it.isReleased }
    }

    private fun apply(box: NNBox, wanted: Host?) {
        val old = box.paintHost
        if (old != null && old !== wanted?.host) {
            box.paintHost = null
            box.hostOffset[0] = 0; box.hostOffset[1] = 0
            old.guests.remove(box)
            old.mark(NNBox.MOUNT_CHILDREN)
            box.parentBox?.mark(NNBox.MOUNT_CHILDREN)
            box.mark(NNBox.MOUNT_FRAME)
        }
        if (wanted == null) return
        if (box.paintHost !== wanted.host) {
            box.paintHost = wanted.host
            wanted.host.guests.add(box)
            wanted.host.mark(NNBox.MOUNT_CHILDREN)
            box.parentBox?.mark(NNBox.MOUNT_CHILDREN)
            box.mark(NNBox.MOUNT_FRAME)
        }
        if (box.hostOffset[0] != wanted.x || box.hostOffset[1] != wanted.y) {
            box.hostOffset[0] = wanted.x; box.hostOffset[1] = wanted.y
            box.mark(NNBox.MOUNT_FRAME)
        }
    }

    /** Relative boxes `lifts` mounted in a host (not candidates themselves). */
    private val lifted = ArrayList<NNBox>()

    private fun zOrder(b: NNBox): Float =
        b.style?.let { NNPaint.zOrder(it, b.placement?.flexOrGridItem == true, b.animatesStacking) } ?: 0f

    /** CSS paints positioned boxes without a z-index in tree order (CSS 2.1 Appendix E step 8): a `position: relative`
     *  box inside static boxes, after an absolute box that `host` mounted in an ancestor, paints above that box, where the
     *  nested views would put it under (a relative table row after an absolute indicator in the row's table's parent);
     *  so does one after a relative item of `host` moved by its insets (`offsetRelative`: a shifted row over the next
     *  row's relative cell). Such a box joins the host's guests (after the earlier one: document order) when it overlaps
     *  one, the only case the two orders differ: the host's boxes in tree order, through static unclipped ones;
     *  `seedsOnly`: from the first offset item on, a lift found before kept. */
    private fun lifts(host: NNBox, d: Float, wasLifted: Set<NNBox>, out: LinkedHashMap<NNBox, Host>, seedsOnly: Boolean = false) {
        val seen = ArrayList<FloatArray>() // the host's absolute guests without a z-index and offset items so far (px, its coordinates)
        fun rect(b: NNBox, x: Int, y: Int) = floatArrayOf((x + px(b.layoutFrame[0], d)).toFloat(), (y + px(b.layoutFrame[1], d)).toFloat(),
            (x + px(b.layoutFrame[0], d)).toFloat() + b.layoutFrame[2] * d, (y + px(b.layoutFrame[1], d)).toFloat() + b.layoutFrame[3] * d)
        fun overlaps(a: FloatArray, b: FloatArray) = a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
        fun walk(box: NNBox, x: Int, y: Int, top: Boolean) {
            for (item in box.items) {
                if (seedsOnly && top && seen.isEmpty() && !item.offsetRelative) continue // only what paints after one can differ
                if (item.paintHost === host && item.stackingCandidate) {
                    if (abs(zOrder(item)) < 1f) seen.add(rect(item, item.hostOffset[0], item.hostOffset[1]))
                    continue
                }
                if (item.paintHost != null && item !in wasLifted) continue // another host's
                if (item.isReleased || item.layoutFrame[2] < 0f) continue
                val s = if (item.isAnonymous) null else item.owner?.style
                val z = if (s == null) 0f else zOrder(item)
                if (z != 0f) { // positioned or a stacking context: its descendants paint with it
                    val nested = !top && z == 0.5f && s?.get(NNProp.position)?.keyword == "relative"
                    if (nested || top && item.offsetRelative) {
                        // its frame with the content overflowing it (a 10 px relative box whose 50 px static child covers the
                        // guest: it paints with the box; not past a clip) and the absolute boxes it hosts (an empty relative
                        // row holding an absolute badge)
                        val r = rect(item, x, y)
                        if (s?.clips != true) {
                            r[2] = maxOf(r[2], r[0] + item.contentExtent[0] * d); r[3] = maxOf(r[3], r[1] + item.contentExtent[1] * d)
                        }
                        val ax = x + px(item.layoutFrame[0], d)
                        val ay = y + px(item.layoutFrame[1], d)
                        for (g in item.guests) if (!g.isReleased && g.layoutFrame[2] >= 0f) {
                            val gr = rect(g, ax + g.hostOffset[0], ay + g.hostOffset[1])
                            r[0] = minOf(r[0], gr[0]); r[1] = minOf(r[1], gr[1]); r[2] = maxOf(r[2], gr[2]); r[3] = maxOf(r[3], gr[3])
                        }
                        if (nested && seen.any { overlaps(it, r) } && !(seedsOnly && item in out)) {
                            out[item] = Host(host, x, y)
                            seen.add(r) // a later box over it (not over the earlier one) must lift after it
                        }
                        if (top && item.offsetRelative) seen.add(r)
                    }
                    continue
                }
                if (s?.clips == true) continue // a static clip: its relative boxes stay in it
                walk(item, x + px(item.layoutFrame[0], d), y + px(item.layoutFrame[1], d), false)
            }
        }
        walk(host, 0, 0, true)
    }

    class Host(val host: NNBox, val x: Int, val y: Int)

    /** A box's paint host and its offset there (px). A box with a z-index: the first parent box (through re-hosted ones,
     *  from their hosts on) that is a stacking context, the document's or the fixed layer's root, or scrolls or clips it
     *  (CSS 2.1 §11.1.1: a clip whose box holds the box's containing block); a clip below the containing block of an
     *  absolute box does not clip it and is passed. An absolute box without one: its containing block's box or a stacking
     *  context before it (the first box up that is either), where it paints after the in-flow boxes (CSS 2.1 Appendix E
     *  step 8: not under a later in-flow sibling of a static box between them, nor clipped by one); its parent when that
     *  is it. Null: leave the box where it is (also in a virtual row or an overlay's content, which have no parent box). */
    private fun host(box: NNBox, d: Float, resolve: (NNBox) -> Unit): Host? {
        val s0 = box.style
        val zAuto = s0 == null || abs(NNPaint.zOrder(s0, box.placement?.flexOrGridItem == true, box.animatesStacking)) < 1f // absolute, no z-index
        val position = s0?.get(NNProp.position)?.keyword
        val fixed = position == "fixed" // placed in a container (`note`): its containing block contains fixed boxes
        if (zAuto && position != "absolute" && !fixed) return lineHost(box, d) // an atomic inline (`note`)
        var passedBlock = position != "absolute" && !fixed // else its containing block is its parent
        var x = 0
        var y = 0
        var p = box.parentBox
        while (p != null) {
            val cur = p
            if (cur.stackingCandidate) resolve(cur)
            val parent0 = cur.parentBox
            if (cur.isAnonymous && parent0 != null) { // a run of text (atomic inlines)
                x += px(cur.layoutFrame[0], d); y += px(cur.layoutFrame[1], d); p = parent0; continue
            }
            if (cur.kind == NNBox.Kind.VIRTUAL) return null
            val s = cur.owner?.style ?: // the fixed layer's root
                return Host(cur, x, y)
            val block = if (fixed) containsFixed(s) else isContainingBlock(s)
            if (zAuto && !passedBlock && block) return Host(cur, x, y) // its containing block
            if (!passedBlock && block) passedBlock = true
            // a stacking context; a <body> painting the canvas (its background is the root's, below the -z boxes)
            if (cur.placement?.isRoot == true || NNPaint.isStackingContext(s, cur.placement?.flexOrGridItem == true, cur.animatesStacking) ||
                cur.paintsCanvas || s.clips && passedBlock && !redundantClip(cur, s, box)) {
                return Host(cur, x, y)
            }
            val host = cur.paintHost
            if (host != null) { // its view is in its host's: on from there
                x += px(cur.layoutFrame[0], d) + cur.hostOffset[0]; y += px(cur.layoutFrame[1], d) + cur.hostOffset[1]
                p = host
                continue
            }
            val parent = parent0 ?: return null // a virtual row, an overlay's content: not re-hosted
            x += px(cur.layoutFrame[0], d); y += px(cur.layoutFrame[1], d)
            p = parent
        }
        return null // left the tree: not hosted
    }

    // Keep a negative layer below in-flow siblings in its stacking context. As on iOS,
    // the parent's clip must already enforce the wrapper's entire rectangular clip.
    private fun redundantClip(clip: NNBox, s: NNComputedStyle, item: NNBox): Boolean {
        if (zOrder(item) >= 0f ||
            s[NNProp.overflowX].keyword != "clip" || s[NNProp.overflowY].keyword != "clip" ||
            s[NNProp.overflowClipMargin].keyword != "padding-box 0px" || clip.paintHost != null ||
            NNProp.radii.any { s[it].number != 0.0 }) return false
        val parent = clip.parentBox ?: return false
        val outer = parent.owner?.style ?: return false
        val frame = clip.layoutFrame
        return outer[NNProp.overflowX].keyword == "hidden" && outer[NNProp.overflowY].keyword == "hidden" &&
            NNPaint.isStackingContext(outer, parent.placement?.flexOrGridItem == true, parent.animatesStacking) &&
            frame[0] == 0f && frame[1] == 0f && frame[2] == parent.layoutFrame[2] && frame[3] == parent.layoutFrame[3] &&
            listOf(NNProp.borderLeftWidth, NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth)
                .all { (s[it].number ?: 0.0) == 0.0 }
    }

    /** A positioned atomic inline, or one making a stacking context, at z-index auto or 0 paints at its stacking
     *  context's positioned level in tree order (CSS 2.1 Appendix E step 8); nested, it draws with its anonymous line box
     *  (z 0), under a positioned sibling before it: an item before the line, or an absolute box met earlier in the line's
     *  run (full-calendar's `backdrop-blur` pill under the absolute spinner before it; the run's absolute boxes are items
     *  after the line). Then into the line's parent, after the line (`mountChildren`: after those absolute boxes); else
     *  null (nested). */
    private fun lineHost(box: NNBox, d: Float): Host? {
        val line = box.parentBox ?: return null
        if (!line.isAnonymous || line.paintHost != null) return null
        val p = line.parentBox ?: return null
        var before = false
        for (item in p.items) {
            if (item === line) break
            if (item.paintHost == null && positionedAuto(item)) { before = true; break }
        }
        if (!before && lastRunAbsolute(box, line, p) == null) return null
        return Host(p, px(line.layoutFrame[0], d), px(line.layoutFrame[1], d))
    }

    private fun px(v: Float, d: Float): Int = (v * d).roundToInt() // as NNBox.pixelFrame rounds each level

    companion object {
        /** The containing block of absolutely positioned descendants (NNYoga.apply: positioned, transformed, contained). */
        /** Positioned at z-index auto or 0 (or a stacking context there). */
        private fun positionedAuto(b: NNBox): Boolean {
            if (b.isAnonymous || b.isReleased) return false
            val s = b.style ?: return false
            val z = NNPaint.zOrder(s, b.placement?.flexOrGridItem == true, b.animatesStacking)
            return z > 0f && z < 1f
        }

        /** The last absolute box of `line`'s run (an item of `parent` after the line) before `box` in tree order. */
        private fun lastRunAbsolute(box: NNBox, line: NNBox, parent: NNBox): NNBox? {
            val e = box.owner ?: return null
            return parent.items.lastOrNull { it.staticText === line && it.paintHost == null && positionedAuto(it) && it.owner?.let { o -> precedes(o, e) } == true }
        }

        /** `a` before `b` in tree order (an ancestor is before its descendants). */
        fun precedes(a: NNElement, b: NNElement): Boolean {
            fun path(e: NNElement): List<NNElement> { val out = ArrayList<NNElement>(); var c: NNElement? = e; while (c != null) { out.add(c); c = c.parent }; out.reverse(); return out }
            val pa = path(a); val pb = path(b)
            var k = 0
            while (k < pa.size && k < pb.size && pa[k] === pb[k]) k++
            if (k == 0 || k >= pa.size) return k == pa.size && k < pb.size // a is b's ancestor: before it
            if (k >= pb.size) return false
            val siblings = pa[k - 1].children
            return siblings.indexOfFirst { it === pa[k] } < siblings.indexOfFirst { it === pb[k] }
        }

        /** A relative box moved by an inset (not auto, not 0). */
        fun offsets(s: NNComputedStyle): Boolean = arrayOf(NNProp.top, NNProp.right, NNProp.bottom, NNProp.left).any {
            val v = s[it]
            v.keyword == null && v.number != 0.0 && !(v is NNStyleValue.Percent && v.value == 0.0)
        }

        /** `root`: the document's root element, where a filter is none (`transformsBlock`'s root rule, as Yoga's mapping). */
        fun isContainingBlock(s: NNComputedStyle, root: Boolean = false): Boolean =
            (s[NNProp.position].keyword ?: "static") != "static" || transformsBlock(s, root) || NNContainment.isContainer(s.containment())

        /** The containing block of fixed descendants (Transforms 1 §2, Contain 2 §3.2; NNDocument.fixedContainers). */
        fun containsFixed(s: NNComputedStyle): Boolean = transformsBlock(s) || NNContainment.isContainer(s.containment())

        /** A property other than position that makes the box the containing block of all its positioned descendants, fixed
         *  ones included: a transform (Transforms 1 §2), `perspective` or `transform-style: preserve-3d` (Transforms 2 §§6,
         *  9), a `filter` (Filter Effects 1 §5) or `backdrop-filter` (Filter Effects 2 §3) other than none (`root`: not on
         *  the root element, its containing block stays the initial one), or a `will-change` naming one of them (Will
         *  Change 1 §2.1: `will-change-transform`, motion's `will-change: transform`). */
        @JvmStatic fun transformsBlock(s: NNComputedStyle, root: Boolean = false): Boolean {
            if (!NNTransform.isIdentity(s) || s[NNProp.perspective].number != null || s[NNProp.transformStyle].keyword == "preserve-3d") return true
            if (!root && (!(s[NNProp.filter].list ?: emptyList()).isEmpty() || !(s[NNProp.backdropFilter].list ?: emptyList()).isEmpty())) return true
            val w = s[NNProp.willChange].keyword ?: return false
            if (w == "auto") return false
            return w.split(' ').any { it in willChangeBlocks && (!root || !it.endsWith("filter")) }
        }

        /** The `will-change` features whose non-initial values make a containing block for fixed boxes (`transformsBlock`;
         *  `contain` included: layout and paint containment do). */
        val willChangeBlocks = setOf("transform", "translate", "rotate", "scale", "perspective", "transform-style",
            "filter", "backdrop-filter", "contain")

        /** A box's mounted children: its items in painting order (NNFloats.paintOrder) but those another box hosts, each
         *  followed by the boxes it hosts that are inside it, in document order (z-order orders them; this is the order
         *  among equal z-indexes). */
        fun mountChildren(box: NNBox): Array<NNBox> {
            val items = NNFloats.paintOrder(box.items)
            if (box.guests.isEmpty() && items.none { it.paintHost != null }) return items.toTypedArray()
            val byAnchor = HashMap<NNBox, ArrayList<NNBox>>()
            if (box.guests.isNotEmpty()) collect(box, box.guests.toHashSet(), null, byAnchor)
            val out = ArrayList<NNBox>(items.size + box.guests.size)
            for (item in items) {
                if (item.paintHost != null) continue
                out.add(item)
                byAnchor[item]?.let { out.addAll(it) }
            }
            byAnchor[box]?.let { out.addAll(it) }
            // a line's guest after the absolute boxes of its run before it (`lineHost`: items after the line)
            for (item in items) {
                if (!item.isAnonymous) continue
                for (g in byAnchor[item] ?: continue) {
                    if (g.parentBox !== item) continue
                    val r = lastRunAbsolute(g, item, box) ?: continue
                    val from = out.indexOf(g); val at = out.indexOf(r)
                    if (from < 0 || at < 0 || from > at) continue
                    out.removeAt(from); out.add(at, g) // after r (r moved down by one)
                }
            }
            return out.toTypedArray()
        }

        private fun collect(box: NNBox, guests: Set<NNBox>, anchor: NNBox?, out: HashMap<NNBox, ArrayList<NNBox>>) {
            for (item in box.items) {
                val a = anchor ?: item
                if (item in guests) out.getOrPut(a) { ArrayList() }.add(item)
                collect(item, guests, a, out)
            }
        }
    }
}

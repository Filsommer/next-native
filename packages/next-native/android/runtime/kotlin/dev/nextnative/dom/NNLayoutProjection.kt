// Motion's layout animations (`layout`, `layoutId`, LayoutGroup, layoutRoot/Scroll/Anchor) on nn-core: the twin of
// ios/Runtime/DOM/NNLayoutProjection.swift (the model is described there). nn-core has every box before and after a
// commit: a re-rendered element's box is snapshotted before the layout (its visual box: mid-animation, where it is
// now) and animates to its new box; boxes inside a projecting one move relative to it; `layoutId` stacks crossfade a
// new lead in and its followers out. The drawn boxes are sampled at 60 Hz from the flush on into one track per box
// (NNLayoutTrack: scale, translation, opacity factor and corrected corner radii), which the mount transaction hands
// to main: render/NNAnimator plays it over the box's own matrix and alpha, so no JS and no layout run per frame.
// A commit that starts a layout animation reaches the screen after main mounts it: its tracks share an NNLayoutClock
// that main pins on the first frame drawing them (Motion's first frame shows progress 0), and their boxes' clocks here
// move by that lag once it is known (`settleClock`; iOS: Core Animation's commit time). Only the started boxes and the
// boxes drawn with them (`lateBoxes`) take it: a box already moving on its own keeps its absolute start, as in Motion.
//
// Pure Kotlin (no android.*): the JVM harness tests it (android/tests/kotlin).

package dev.nextnative.dom

import dev.nextnative.model.NNValue
import dev.nextnative.dom.NNLayoutMath.circOut
import dev.nextnative.dom.NNLayoutMath.compress
import dev.nextnative.dom.NNLayoutMath.map
import dev.nextnative.dom.NNLayoutMath.positionOnly
import kotlin.math.abs
import kotlin.math.sqrt

private typealias Box = NNLayoutMath.Box
private typealias Timing = NNLayoutMath.Timing
private typealias Arc = NNLayoutMath.Arc

class NNLayoutProjection(private val document: NNDocument) {
    // MARK: nodes

    class Node(el: NNElement) {
        var element: NNElement? = el
        var mode: String? = null
        var layoutId: String? = null; var group: String? = null; var dependency: String? = null
        var root = false; var scroll = false; var crossfade = true; var transformed = false
        var anchor: DoubleArray? = null; var anchorOff = false
        var timing = Timing(); var arc: Arc? = null
        var radius: Double? = null
        var tick = 0.0; var present = true
        var bulge: Double? = null
        var snapshot: Box? = null; var snapshotOpacity = 1.0; var snapshotRadius: Double? = null
        /** Where a drag drew it then (NNDrag): the box an element taking its layoutId resumes from. */
        var dragged: Box? = null
        var resumeFrom: Node? = null; var resumed = false
        var layout: Box? = null; var targetLayout: Box? = null
        var depth = 0
        var motion: Motion? = null
        var generation = 0
        var hidden = false
    }

    class Motion(var start: Double, var timing: Timing, var origin: Box, var layout: Box) {
        var parent: Node? = null
        var anchor: DoubleArray? = null
        var control: DoubleArray? = null; var from = doubleArrayOf(0.0, 0.0)
        var crossfade = false; var shared = false; var fromOpacity = 1.0
        /** The stack's only member (the one it resumes from has left): its opacity mixes from the leaver's. */
        var onlyMember = false
        var attached = false
        var fromRadius: Double? = null
    }

    class Stack {
        val members = ArrayList<Node>()
        var lead: Node? = null; var prevLead: Node? = null
    }

    private val nodes = HashMap<NNElement, Node>()
    private val stacks = HashMap<String, Stack>()
    private var pending = false
    /** Motion's updateBlockedByResize: until then (or the first commit after a resize) nothing is measured to animate. */
    private var blockedUntil = 0.0
    private var unblock = false
    /** The last commit's late tracks wait for main's first frame: their clock, the time sampled from and the boxes
     *  drawn late (`settleClock`). */
    private var unsettled: Triple<NNLayoutClock, Double, Set<Node>>? = null

    val isEmpty: Boolean get() = nodes.isEmpty() && stacks.isEmpty()
    fun node(el: NNElement): Node? = nodes[el]
    /** Tests: the last track per element id. */
    @JvmField val played = HashMap<Int, NNLayoutTrack>()

    /** Seconds on nn-core's clock (System.nanoTime, as main's Choreographer frames). */
    private fun now(): Double = System.nanoTime() / 1e9

    // MARK: props (the shim's `$layout`)

    fun update(el: NNElement, value: NNValue?) {
        val o = value?.obj
        if (o == null) { nodes.remove(el)?.let { removeFromStack(it) }; return }
        val isNew = nodes[el] == null
        val n = nodes[el] ?: Node(el)
        nodes[el] = n
        val tick = o["k"]?.number ?: 0.0
        val present = o["p"]?.number != 0.0 && o["p"]?.bool != false
        val oldId = n.layoutId
        n.mode = o["m"]?.string
        n.layoutId = o["id"]?.string
        n.group = o["g"]?.string
        n.dependency = o["d"]?.string
        n.root = o["root"] != null
        n.scroll = o["scroll"] != null
        n.crossfade = o["xf"]?.number != 0.0
        n.transformed = o["tf"] != null
        n.radius = o["r"]?.number
        val a = o["a"]
        if (a?.bool == false) { n.anchor = null; n.anchorOff = true }
        else { val list = a?.array?.mapNotNull { it.number }; n.anchor = if (list != null && list.size == 2) list.toDoubleArray() else null; n.anchorOff = false }
        val t = o["t"]?.obj
        n.timing = Timing(t)
        n.arc = t?.get("arc")?.obj?.let { Arc(it["s"]?.number ?: 0.5, it["pk"]?.number ?: 0.5, it["dir"]?.string, it["rot"]?.number ?: 0.0) }
        if (isNew) {
            n.tick = tick
            n.present = present
            n.layoutId?.let { add(n, it) }
            return
        }
        if (oldId != n.layoutId) {
            if (oldId != null) stacks[oldId]?.let { remove(n, it, oldId) }
            n.layoutId?.let { add(n, it) }
        }
        val blocked = now() < blockedUntil
        settleClock()
        if (tick != n.tick || present != n.present) { if (blocked) { unblock = true; markPending() } else willUpdate(n) }
        n.tick = tick
        if (present != n.present) {
            n.present = present
            val s = stack(n)
            if (present) { if (s != null) promote(n, s) }
            // blocked by a resize: Motion's willUpdate completes the exit at once
            else if (s == null || !relegate(n, s) || blocked) exitComplete(listOf(n))
        }
    }

    fun removed(child: NNElement) {
        settleClock()
        val it = nodes.entries.iterator()
        while (it.hasNext()) {
            val (el, n) = it.next()
            if (!isInside(el, child)) continue
            if (n.layoutId != null) willUpdate(n)
            it.remove()
            removeFromStack(n)
            n.element = null // gone: a stack keeps it (its snapshot) only until this commit's layout
        }
    }

    /** A Reorder group rendered (the shim's `$layoutTick` on its element): its items, the outermost `$layout` elements in
     *  it, are measured as if each re-rendered (Motion re-renders every Reorder.Item with its group; the shim ticks them
     *  with one prop). One with a layoutDependency is not. The twin of iOS NNLayoutProjection.groupTicked. */
    fun groupTicked(group: NNElement) {
        val blocked = now() < blockedUntil
        settleClock()
        for ((el, n) in nodes) {
            if (n.dependency != null || !n.present || !outermost(el, group)) continue
            if (blocked) { unblock = true; markPending() } else willUpdate(n)
        }
    }

    private fun outermost(el: NNElement, group: NNElement): Boolean {
        var e = el.parent
        while (e != null) {
            if (e === group) return true
            if (nodes.containsKey(e)) return false
            e = e.parent
        }
        return false
    }

    private fun isInside(el: NNElement, ancestor: NNElement): Boolean {
        var e: NNElement? = el
        while (e != null) { if (e === ancestor) return true; e = e.parent }
        return false
    }

    // MARK: stacks (Motion's NodeStack)

    private fun stack(n: Node): Stack? = n.layoutId?.let { stacks[it] }

    private fun add(n: Node, id: String) {
        val s = stacks.getOrPut(id) { Stack() }
        if (s.members.none { it === n }) s.members.add(n)
        s.members.removeAll { it !== n && it !== s.lead && it !== s.prevLead && it.element == null && it.snapshot == null }
        promote(n, s)
    }

    private fun removeFromStack(n: Node) {
        val id = n.layoutId ?: return
        val s = stacks[id] ?: return
        remove(n, s, id)
    }

    private fun remove(n: Node, s: Stack, id: String) {
        s.members.removeAll { it === n }
        if (s.prevLead === n) s.prevLead = null
        if (s.lead === n) s.members.lastOrNull()?.let { promote(it, s) }
        if (s.members.isEmpty() && (s.lead === n || s.lead == null) && n.snapshot == null) stacks.remove(id)
    }

    private fun promote(n: Node, s: Stack) {
        val prev = s.lead
        if (n === prev) return
        s.prevLead = prev
        s.lead = n
        n.hidden = false
        if (prev == null) return
        if (prev.snapshot == null) snapshot(prev)
        if (prev.dependency == null || prev.dependency != n.dependency) {
            n.resumeFrom = prev
            n.resumed = true
            (prev.dragged ?: prev.snapshot)?.let { snap ->
                n.snapshot = snap
                n.snapshotOpacity = prev.snapshotOpacity
                n.snapshotRadius = prev.radius
            }
            markPending()
        }
        if (!n.crossfade) prev.hidden = true
    }

    private fun relegate(n: Node, s: Stack): Boolean {
        val i = s.members.indexOfFirst { it === n }
        if (i < 0) return false
        for (j in i - 1 downTo 0) {
            val m = s.members[j]
            if (m.present && m.element?.parent != null) { promote(m, s); return true }
        }
        return false
    }

    // MARK: snapshots (before the commit's layout)

    private fun markPending() {
        if (pending) return
        pending = true
        document.setNeedsFlush()
    }

    private fun willUpdate(n: Node) {
        if (n.snapshot == null) snapshot(n)
        markPending()
        val g = n.group ?: return
        for (m in nodes.values) if (m.group == g && m.snapshot == null && m !== n) snapshot(m)
    }

    private fun snapshot(n: Node) {
        val el = n.element ?: return
        if (now() < blockedUntil) return
        val box = visualBox(n, now()) ?: return
        if (box.w == 0.0 && box.h == 0.0) return
        // a shared element a drag draws (NNDrag): where it is drawn, for the element resuming from it (Motion's shared
        // snapshot is the box with its transform; its own next layout keeps the laid-out one)
        val b = el.box
        val dd = b?.dragDrawn
        n.dragged = if (n.layoutId != null && b != null && dd != null) dragged(b, box, dd) else null
        n.snapshot = box
        n.snapshotOpacity = el.box?.paint()?.opacity?.toDouble() ?: 1.0
        markPending()
    }

    /** `laid` under the box's CSS transform and the drag's scale (around its transform-origin) and translation. */
    private fun dragged(b: NNBox, laid: Box, dd: NNDragDrawn): Box {
        val w = laid.w.toFloat()
        val h = laid.h.toFloat()
        val pts = floatArrayOf(0f, 0f, w, 0f, 0f, h, w, h)
        val t = System.nanoTime()
        // (as NNAnimator draws it)
        val sp = b.dragMounted
        val m = b.style?.let { dev.nextnative.render.NNTransform.matrix(it, w, h, 1f) } ?: floatArrayOf(1f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f)
        NNDrag.over(m, dd.at(t, 5), dd.at(t, 0), dd.at(t, 1), dd.at(t, 2), dd.at(t, 3), sp?.originX ?: (w / 2), sp?.originY ?: (h / 2), sp?.around)
        dev.nextnative.render.NNTransform.mapCorners(m, pts)
        val xs = (0 until 4).map { pts[it * 2].toDouble() }
        val ys = (0 until 4).map { pts[it * 2 + 1].toDouble() }
        return Box(laid.x0 + xs.min(), laid.y0 + ys.min(), laid.x0 + xs.max(), laid.y0 + ys.max())
    }

    private fun visualBox(n: Node, t: Double): Box? {
        drawnBox(n, t)?.let { return it }
        val laid = measure(n) ?: return null
        val p = renderParent(n) ?: return laid
        val pl = p.layout ?: return laid
        val pb = drawnBox(p, t) ?: return laid
        return map(laid, pl, pb)
    }

    private fun drawnBox(n: Node, t: Double): Box? {
        val s = stack(n)
        val lead = s?.lead
        if (lead != null && lead !== n && lead.element != null) {
            val lb = target(lead, t)
            if (lb != null) {
                val own = n.layout; val ll = lead.layout
                if (own == null || ll == null || !positionOnly(n.mode, own, ll)) return lb
                return Box(lb.x0, lb.y0, lb.x0 + own.w, lb.y0 + own.h)
            }
        }
        return target(n, t)
    }

    private fun target(n: Node, t: Double): Box? {
        val m = n.motion ?: return null
        if (t >= end(n)) return null
        val p = m.timing.progress(t - m.start)
        val parent = m.parent
        if (parent != null) {
            val pb = target(parent, t) ?: parent.layout ?: return null
            return Box.mix(m.origin, m.layout, p).placed(pb, m.anchor)
        }
        var b = Box.mix(m.origin, m.layout, p)
        val c = m.control
        if (c != null) {
            val q = 1 - p
            val tx = q * q * m.from[0] + 2 * q * p * c[0]; val ty = q * q * m.from[1] + 2 * q * p * c[1]
            val cx = (m.layout.x0 + m.layout.x1) / 2 + tx; val cy = (m.layout.y0 + m.layout.y1) / 2 + ty
            b = Box(cx - b.w / 2, cy - b.h / 2, cx + b.w / 2, cy + b.h / 2)
        }
        return b
    }

    private fun end(n: Node): Double {
        val m = n.motion ?: return 0.0
        val own = m.start + m.timing.end
        return m.parent?.let { maxOf(own, end(it)) } ?: own
    }

    private fun active(n: Node, t: Double): Boolean = n.motion != null && t < end(n)

    // MARK: measuring (page CSS px)

    /** The element's laid-out border box (its own transform left out) in page coordinates: through its ancestors'
     *  transforms and positions, less the scroll offsets of overflow boxes (but layoutScroll ones: their content's
     *  coordinates); a fixed box at the page's scroll. */
    fun measure(n: Node): Box? {
        val el = n.element ?: return null
        val box = el.box ?: return null
        if (box.isReleased || box.layoutFrame[2] < 0) return null
        val pts = floatArrayOf(0f, 0f, box.layoutFrame[2], 0f, 0f, box.layoutFrame[3], box.layoutFrame[2], box.layoutFrame[3])
        var b: NNBox? = box
        var fixed = false
        while (b != null) {
            if (b === document.positioning.fixedRoot || b === document.positioning.topRoot) { fixed = true; break }
            val s = b.style
            if (b !== box && s != null && !dev.nextnative.render.NNTransform.isIdentity(s)) dev.nextnative.render.NNTransform.matrix(s, b.layoutFrame[2], b.layoutFrame[3], 1f)?.let { dev.nextnative.render.NNTransform.mapCorners(it, pts) }
            var dx = b.layoutFrame[0]; var dy = b.layoutFrame[1]
            val p = b.parentBox
            if (p == null) document.sheets.origin(b)?.let { o -> dx += o[0]; dy += o[1]; fixed = true }
            else if (p.owner?.let { nodes[it]?.scroll } != true) {
                val k = p.scriptAxes
                if (p.scrollsVertically || k and 2 != 0) dy -= document.scrollOffset(p)
                if (p.style?.get(dev.nextnative.style.NNProp.overflowX)?.keyword.let { it == "auto" || it == "scroll" } || k and 1 != 0) dx -= document.scrollOffsetX(p)
            }
            for (i in 0 until 4) { pts[i * 2] += dx; pts[i * 2 + 1] += dy }
            b = p
        }
        if (fixed) { val top = document.pageScrollTop(); for (i in 0 until 4) pts[i * 2 + 1] += top }
        val xs = floatArrayOf(pts[0], pts[2], pts[4], pts[6]); val ys = floatArrayOf(pts[1], pts[3], pts[5], pts[7])
        return Box(xs.min().toDouble(), ys.min().toDouble(), xs.max().toDouble(), ys.max().toDouble())
    }

    /** The nearest ancestor node whose view draws this one's (its matrix applies to it). */
    private fun renderParent(n: Node): Node? {
        var b = n.element?.box?.let { it.paintHost ?: it.parentBox }
        while (b != null) {
            val p = b.owner?.let { nodes[it] }
            if (p != null && p.mode != null && !b.isAnonymous) return p
            b = b.paintHost ?: b.parentBox
        }
        return null
    }

    private fun projectingParent(n: Node, t: Double): Node? {
        var e = n.element?.parent
        while (e != null) {
            val p = nodes[e]
            if (p != null) {
                if (p.transformed) return null
                if (active(p, t) || p.root) return p
            }
            e = e.parent
        }
        return null
    }

    private fun depth(el: NNElement): Int { var d = 0; var e = el.parent; while (e != null) { d++; e = e.parent }; return d }

    // MARK: viewport (Motion's resize listener)

    /** The viewport's width changed (a rotation, a fold, a window resize): as Motion on `window.innerWidth`, running
     *  layout animations finish (drawn at their new layout box; no onLayoutAnimationComplete, leavers get their exit)
     *  and commits within 250 ms do not animate (the first one lifts the block, as Motion's update()). */
    fun viewportResized() {
        settleClock()
        val now = now()
        blockedUntil = now + 0.25
        unblock = false
        var finished = false
        for (s in stacks.values) { val lead = s.lead; if (lead != null && active(lead, now)) exitComplete(s.members.filter { !it.present }) }
        for (n in nodes.values) {
            if (n.motion != null) { n.motion = null; n.generation++; finished = true }
            n.snapshot = null; n.resumeFrom = null; n.resumed = false
        }
        for (s in stacks.values) for (m in s.members) m.snapshot = null
        if (finished) markPending() // the flush replays: the tracks go
    }

    // MARK: after the layout (Motion's didUpdate)

    fun didUpdate() {
        if (!pending) return
        pending = false
        settleClock()
        val now = now()
        if (unblock) { unblock = false; blockedUntil = 0.0 }
        val all = ArrayList(nodes.values)
        for (n in all) { n.layout = measure(n); n.element?.let { n.depth = depth(it) } }
        all.sortBy { it.depth }
        val started = ArrayList<Node>()
        for (n in all) if (n.snapshot != null || n.resumed) { if (decide(n, now)) started.add(n) }
        for (n in all) {
            if (n.motion?.attached == true) n.motion = null
            if (n.mode == null || active(n, now) || n.anchorOff) continue
            val l = n.layout ?: continue
            val p = projectingParent(n, now) ?: continue
            val pl = p.layout ?: continue
            val m = Motion(now, Timing().instant(), l.relative(pl, n.anchor), l.relative(pl, n.anchor))
            m.parent = p; m.anchor = n.anchor; m.attached = true
            n.motion = m
        }
        for (n in all) { n.snapshot = null; n.resumeFrom = null; n.resumed = false }
        for (s in stacks.values) s.lead?.snapshot = null
        val waiting = unsettled?.let { u -> all.filter { it in u.third } } ?: emptyList() // (not drawn yet)
        play(now, all, lateBoxes(started + waiting, all, now))
        for (n in started) events(n)
    }

    private fun decide(n: Node, now: Double): Boolean {
        if (n.mode == null) return false
        val layout = n.layout ?: return false
        var snap = n.snapshot ?: return false
        stack(n)?.let { if (it.lead !== n) return false }
        val shared = n.resumed
        if (n.mode == "size") snap = Box(layout.x0, layout.y0, layout.x0 + snap.w, layout.y0 + snap.h)
        else if (positionOnly(n.mode, snap, layout)) snap = Box(snap.x0, snap.y0, snap.x0 + layout.w, snap.y0 + layout.h)
        val changed = !layout.deltaIsZero(snap)
        var relativeChanged = false
        var rootRelative: Triple<Node, Box, Box>? = null
        if (!shared) {
            val rp = projectingParent(n, now)
            val ps = rp?.snapshot; val pl = rp?.layout
            if (rp != null && !rp.resumed && ps != null && pl != null) {
                val rs = snap.relative(ps, n.anchor); val rl = layout.relative(pl, n.anchor)
                relativeChanged = !rs.roundedEquals(rl)
                if (rp.root) rootRelative = Triple(rp, rs, rl)
            }
        }
        val targetChanged = n.targetLayout?.let { !it.roundedEquals(layout) } ?: true
        val onlyRelative = !changed && relativeChanged
        try {
            if (!(n.root || shared || onlyRelative || (changed && (targetChanged || !active(n, now))))) {
                if (!changed) n.motion = null
                return false
            }
            val m = Motion(now, if (n.root) Timing().instant() else n.timing, snap, layout)
            val rp = if (rootRelative == null && !onlyRelative && !n.anchorOff) projectingParent(n, now) else null
            val pt = rp?.let { drawnBox(it, now) ?: it.layout }
            if (rootRelative != null) {
                m.parent = rootRelative.first; m.origin = rootRelative.second; m.layout = rootRelative.third; m.anchor = n.anchor
            } else if (rp != null && rp.resumed == shared && !rp.scroll && m.timing.kind != NNLayoutMath.Timing.Kind.INSTANT && pt != null && rp.layout != null) {
                m.parent = rp; m.anchor = n.anchor
                m.origin = snap.relative(pt, n.anchor)
                m.layout = layout.relative(rp.layout!!, n.anchor)
            } else n.arc?.let { arc(m, it, n) }
            if (shared) {
                m.shared = true
                val members = stack(n)?.members?.size ?: 0
                m.crossfade = members > 1 && n.crossfade && !ancestorCrossfades(n, now)
                m.onlyMember = members <= 1
                m.fromOpacity = n.snapshotOpacity
                m.fromRadius = n.snapshotRadius
            }
            n.motion = m
            n.generation++
            return true
        } finally { n.targetLayout = layout }
    }

    private fun ancestorCrossfades(n: Node, t: Double): Boolean {
        var e = n.element?.parent
        while (e != null) { val p = nodes[e]; if (p != null && p.motion?.crossfade == true && active(p, t)) return true; e = e.parent }
        return false
    }

    private fun arc(m: Motion, a: Arc, n: Node) {
        val tx = (m.origin.x0 + m.origin.x1) / 2 - (m.layout.x0 + m.layout.x1) / 2
        val ty = (m.origin.y0 + m.origin.y1) / 2 - (m.layout.y0 + m.layout.y1) / 2
        if (sqrt(tx * tx + ty * ty) < 20) return
        val dx = -tx; val dy = -ty
        var signed = when (a.direction) { "cw" -> -a.strength; "ccw" -> a.strength; else -> if ((if (abs(dx) >= abs(dy)) dx else dy) < 0) -a.strength else a.strength }
        fun control(s: Double): DoubleArray {
            val d = sqrt(dx * dx + dy * dy)
            return doubleArrayOf(tx + dx * a.peak + (-dy / d) * s * d, ty + dy * a.peak + (dx / d) * s * d)
        }
        var c = control(signed)
        if (a.direction == null) {
            val vertical = abs(dx) < abs(dy)
            val off = if (vertical) c[0] - (tx + dx * a.peak) else c[1] - (ty + dy * a.peak)
            val sign = if (off > 0) 1.0 else if (off < 0) -1.0 else 0.0
            val prev = n.bulge
            if (prev != null && sign != 0.0 && sign != prev) { signed = -signed; c = control(signed) } else if (sign != 0.0) n.bulge = sign
        }
        m.control = c
        m.from = doubleArrayOf(tx, ty)
    }

    // MARK: events

    private fun events(n: Node) {
        val el = n.element ?: return
        val m = n.motion ?: return
        val generation = n.generation
        dispatch("layoutAnimationStart", el, "onLayoutAnimationStart")
        completion(n, generation, m.start + m.timing.end - now())
    }

    private fun completion(n: Node, generation: Int, delay: Double) {
        document.scheduleAfter(Math.ceil(maxOf(0.0, delay) * 1000).toLong(), Runnable {
            if (n.generation != generation) return@Runnable
            settleClock() // a start main drew later ends that much later
            val m = n.motion
            if (m != null) { val left = m.start + m.timing.end - now(); if (left > 0.002) { completion(n, generation, left); return@Runnable } }
            n.element?.let { dispatch("layoutAnimationComplete", it, "onLayoutAnimationComplete") }
            stack(n)?.let { s -> if (s.lead === n) exitComplete(s.members.filter { !it.present }) }
        })
    }

    private fun exitComplete(list: List<Node>) {
        for (n in list) n.element?.let { dispatch("layoutExitComplete", it, "onLayoutExitComplete") }
    }

    private fun dispatch(name: String, el: NNElement, handler: String) {
        if ((el.props["\$events"] as? NNValue.Arr)?.items?.any { it.string == handler } != true) return
        document.schedule(Runnable { if (document.element(el.id) === el) document.dispatch(name, el, emptyMap(), bubbles = false) })
    }

    // MARK: tracks for main

    /** The frame that drew the last late tracks is known: the late boxes' clocks move by the lag (snapshots,
     *  interruptions and the complete events then match what main draws). */
    private fun settleClock() {
        val (clock, base, boxes) = unsettled ?: return
        val shown = clock.shownNanos
        if (shown == 0L) return // not drawn yet: those boxes are late in the next tracks too
        unsettled = null
        val lag = shown / 1e9 - base
        if (lag <= 0 || lag >= 1) return
        for (n in nodes.values) if (n in boxes) n.motion?.let { it.start += lag }
    }

    /** The boxes drawn late (from main's first frame drawing them): `seeds` and every box drawn with one of them, either
     *  way (its projecting parent, its lead, the box it is drawn in, while that one moves), so the boxes drawn together
     *  share one clock. Any other box keeps its absolute start: a commit starting another animation does not set a box
     *  already moving back by its lag (Motion: a running animation carries on). The twin of iOS's lateBoxes. */
    private fun lateBoxes(seeds: List<Node>, all: List<Node>, now: Double): Set<Node> {
        val late = HashSet(seeds)
        if (late.isEmpty()) return late
        val links = all.flatMap { n -> listOfNotNull(n.motion?.parent, stack(n)?.lead, renderParent(n)).filter { it !== n && active(it, now) }.map { n to it } }
        var grew = true
        while (grew) {
            grew = false
            for ((a, b) in links) if ((a in late) != (b in late)) { late.add(a); late.add(b); grew = true }
        }
        return late
    }

    private fun play(now: Double, all: List<Node>, late: Set<Node>) {
        val clock = if (late.isNotEmpty()) NNLayoutClock() else null
        var drew = false
        val drawn = HashSet<Node>()
        var last = now
        for (n in all) {
            if (n.element?.box == null) continue
            val lead = stack(n)?.lead?.takeIf { it !== n }
            val follows = lead?.let { active(it, now) } ?: false
            if (active(n, now) || follows || renderParent(n)?.let { active(it, now) } == true) drawn.add(n)
            if (active(n, now)) last = maxOf(last, end(n))
            if (lead != null && active(lead, now)) last = maxOf(last, end(lead))
        }
        val count = maxOf(1, Math.ceil((last - now) * FPS - 1e-9).toInt())
        val d = document.density.toDouble()
        val startNanos = (now * 1e9).toLong()
        for (n in all) {
            val box = n.element?.box ?: continue
            val lead = stack(n)?.lead?.takeIf { it !== n && it.element != null }
            val laid = n.layout
            if (n !in drawn || laid == null) {
                setTrack(n, box, NNLayoutTrack(startNanos, 0, FloatArray(0), lead != null || n.hidden, false, false, if (n in late) clock else null))
                continue
            }
            val samples = FloatArray((count + 1) * NNLayoutTrack.STRIDE)
            var fades = false; var rounds = false
            val model = box.paint().opacity.toDouble()
            val parent = renderParent(n)
            for (i in 0..count) {
                val t = now + i / FPS
                val drawnBox = drawnBox(n, t) ?: laid
                var local = drawnBox
                val pl = parent?.layout; val pb = parent?.let { drawnBox(it, t) }
                if (pl != null && pb != null) local = map(drawnBox, pb, pl)
                val sx = if (laid.w == 0.0) 1.0 else local.w / laid.w
                val sy = if (laid.h == 0.0) 1.0 else local.h / laid.h
                val o = i * NNLayoutTrack.STRIDE
                samples[o] = sx.toFloat(); samples[o + 1] = sy.toFloat()
                samples[o + 2] = ((local.x0 - laid.x0) * d).toFloat(); samples[o + 3] = ((local.y0 - laid.y0) * d).toFloat()
                var f = 1.0
                val lm = lead?.motion
                if (n.hidden) { f = 0.0; fades = true }
                // crossfading out; under a crossfading ancestor (no crossfade of its own) it stays as it was
                else if (lead != null && lm != null && t < end(lead) && lm.shared) { f = if (lm.crossfade) 1 - compress(0.5, 0.95, lm.timing.progress(t - lm.start)) else 1.0; fades = true }
                else if (lead != null) { f = 0.0; fades = true }
                else {
                    val m = n.motion
                    if (m != null && m.shared && t < end(n)) {
                        val p = m.timing.progress(t - m.start)
                        if (m.crossfade) f = circOut(compress(0.0, 0.5, p)) else if (m.onlyMember && model > 0) f = (m.fromOpacity + (model - m.fromOpacity) * p) / model
                        fades = fades || f != 1.0
                    }
                }
                samples[o + 4] = f.toFloat()
                val r = n.radius
                if (r != null) {
                    var visual = r
                    val m = n.motion
                    val from = m?.fromRadius
                    if (m != null && m.shared && from != null && t < end(n)) visual = maxOf(0.0, from + (r - from) * m.timing.progress(t - m.start))
                    val total = if (pl != null && pb != null) map(local, pl, pb) else drawnBox
                    val tx = if (laid.w == 0.0) 1.0 else total.w / laid.w; val ty = if (laid.h == 0.0) 1.0 else total.h / laid.h
                    samples[o + 5] = ((if (tx > 0) visual / tx else visual) * d).toFloat(); samples[o + 6] = ((if (ty > 0) visual / ty else visual) * d).toFloat()
                    rounds = true
                } else { samples[o + 5] = Float.NaN; samples[o + 6] = Float.NaN }
            }
            setTrack(n, box, NNLayoutTrack(startNanos, count, samples, lead != null || n.hidden, fades, rounds, if (n in late) clock else null))
            if (n in late) drew = true
        }
        unsettled = if (drew && clock != null) Triple(clock, now, late) else null
    }

    private fun setTrack(n: Node, box: NNBox, track: NNLayoutTrack) {
        val old = box.layoutTrack
        if (track.count == 0 && !track.hideAfter && (old == null || old.count == 0 && !old.hideAfter)) { box.layoutTrack = null; if (old != null) box.mark(NNBox.MOUNT_LAYOUT_TRACK); return }
        box.layoutTrack = track
        box.mark(NNBox.MOUNT_LAYOUT_TRACK)
        n.element?.let { played[it.id] = track }
    }

    companion object {
        const val FPS = NNLayoutMath.FPS
    }
}

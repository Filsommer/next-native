// Motion's useScroll graphs drawn on the UI thread, the twin of ios/Runtime/DOM/NNMotionScroll.swift (its header has
// the model; lockstep): the `$mv` entries with a scroll source (parsed on nn-core into NNDragSpec's bindings, their
// scroller and target boxes resolved) are drawn on main from the scrollers' offsets, on each scroll of the page or an
// overflow box and each layout of the window (NNAnimator.scrolled: the triggers of CSS scroll() timelines), as an
// NNDragDrawn over the view's matrix and alpha (NNAnimator); a useSpring is sampled at 60 Hz until it rests from now.

package dev.nextnative.dom

import dev.nextnative.render.NNAnimator
import dev.nextnative.render.NNBoxView

/** Main: the box views with useScroll values (one per process, as NNDragTouches: value ids are the islands runtime's). */
object NNMotionScroll {
    private val bound = java.util.WeakHashMap<NNBoxView, Boolean>()
    /** useSpring values by id: where each is heading and from where. */
    private val springs = HashMap<Int, NNDrag.Follow>()
    /** At most 10 s of a spring's samples (Motion's springs rest well before). */
    private const val MAX_SAMPLES = 600

    /** A view's spec changed (NNBoxView.setDragSpec): drawn from now on while it has a value that follows a scroll. */
    fun mounted(view: NNBoxView, spec: NNDragSpec?) {
        if (spec?.bindings?.values?.any { it.source != null } == true) {
            bound[view] = true
            NNAnimator.observeLayout(view)
            draw()
        } else if (bound.remove(view) != null) view.setScrollDrawn(null)
    }

    /** A scroller moved, or a layout of a window with such views (NNAnimator.scrolled). */
    fun scrolled() { if (bound.isNotEmpty()) draw() }

    private fun draw() {
        val views = bound.keys.filter { it.isAttachedToWindow && it.dragSpec != null }
        if (views.isEmpty()) return
        val roots = HashMap<Int, Double?>()
        for (v in views) for (b in v.dragSpec!!.bindings.values) {
            val src = b.source ?: continue
            if (!roots.containsKey(b.root)) roots[b.root] = value(v, src, v.dragSpec!!.boxes)
        }
        val specs = views.map { v -> v.dragSpec!!.bindings.filterValues { it.source != null } }
        // (a % of x / y: the view's border box; vw / vh: the document's viewport, as CSS resolves them)
        val units = views.map { v -> val e = v.dragSpec!!.document.env; doubleArrayOf(v.width / v.density.toDouble(), v.height / v.density.toDouble(), e.width.toDouble(), e.height.toDouble()) }
        val now = System.nanoTime()
        val t0 = now / 1e9
        // the springs head for their inputs now (Motion restarts them at each change), then run on in a copy
        val frames = ArrayList<List<FloatArray?>>()
        frames.add(specs.mapIndexed { i, b -> NNDrag.delta(b, { id, input, p -> NNDrag.follow(springs, id, p, input, t0) }, units[i]) { roots[it] } })
        val sim = HashMap<Int, NNDrag.Follow>()
        springs.forEach { (id, s) -> sim[id] = s.copy() }
        while (frames.size <= MAX_SAMPLES && sim.values.any { !it.resting(t0 + (frames.size - 1) / NNDrag.FPS) }) {
            val t = t0 + frames.size / NNDrag.FPS
            frames.add(specs.mapIndexed { i, b -> NNDrag.delta(b, { id, input, p -> NNDrag.follow(sim, id, p, input, t) }, units[i]) { roots[it] } })
        }
        for ((i, v) in views.withIndex()) {
            if (frames[0][i] == null) { v.setScrollDrawn(null); continue }
            var list = frames.mapNotNull { it[i] }
            if (list.all { it.contentEquals(list[0]) }) list = listOf(list[0]) // (no spring moves it: held, not a track)
            val out = FloatArray(list.size * NNDragDrawn.STRIDE)
            list.forEachIndexed { j, d -> d.copyInto(out, j * NNDragDrawn.STRIDE) }
            v.setScrollDrawn(NNDragDrawn(out, list.size, now))
        }
    }

    // MARK: sources (Motion's scroll info and resolveOffsets)

    /** A source's value now: the scroller's offset, or its progress through the points (0…1). */
    private fun value(view: NNBoxView, s: NNScrollSource, boxes: Map<Int, NNBox?>): Double? {
        val scroller = if (s.scroller == 0) null else boxes[s.scroller] ?: return null
        val sv = (if (scroller == null) NNAnimator.pageScroller(view) else NNAnimator.scrollerOf(scroller, s.vertical)) ?: return null
        val at = NNAnimator.position(sv, s.vertical, view.density) ?: return null
        val range = maxOf(at[1], 0.0)
        // (scrollY / scrollTop as JS reads them: past 0…range only where a scroller bounces; only the progress is clamped)
        val offset = at[0]
        if (!s.progress) return offset
        var inset = 0.0
        var length = range + at[2] // (no target: the container's content, Motion's)
        if (s.target != null) {
            val tv = boxes[s.target]?.view ?: return null
            val sub = subject(tv, if (scroller == null) sv.getChildAt(0) else scroller.view, s.vertical) ?: return null
            inset = sub[0]; length = sub[1]
        }
        return NNDrag.scrollProgress(s.points, offset, inset, length, at[2])
    }

    /** A box view's place in its scroller's content (CSS px): its border box's offset on the axis from the scroller's
     *  padding box at scroll 0 (`stop`: the scroller box's view, or the page's scroll content), as layout places it
     *  (untransformed: the views' left / top), and its padding box's length (clientHeight / clientWidth). */
    private fun subject(view: NNBoxView, stop: android.view.View?, vertical: Boolean): DoubleArray? {
        stop ?: return null
        val d = view.density.toDouble()
        var p = (if (vertical) view.top else view.left).toDouble()
        var v = view.parent as? android.view.View
        while (v != null && v !== stop) { p += if (vertical) v.top else v.left; v = v.parent as? android.view.View }
        if (v == null) return null
        fun border(b: NNBox?, i: Int) = (b?.readLayout()?.get(i) ?: 0f).toDouble()
        val box = view.tag as? NNBox
        val sb = (stop as? NNBoxView)?.tag as? NNBox
        val inset = p / d - border(sb, if (vertical) 13 else 12)
        val size = (if (vertical) view.height else view.width) / d - border(box, if (vertical) 13 else 12) - border(box, if (vertical) 15 else 14)
        return doubleArrayOf(inset, maxOf(0.0, size))
    }
}

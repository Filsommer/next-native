// Motion 12.42's drag, the twin of ios/Runtime/DOM/NNDrag.swift (its header has the model; lockstep): the shim's
// `$drag` / `$mv` props are parsed on nn-core into an NNDragSpec, mounted on the element's box view (NNMount's
// `drag`), and main plays the gesture: NNInput hands it the touch (down, moves, the lift or a cancel), the dragged
// values draw every bound view through NNAnimator (an NNDragDrawn over the view's own matrix and alpha: one held
// sample while the finger moves, Motion's release sampled at 60 Hz, one release per value), and the drag's start, end,
// settle (and each move when JS follows the values: `live`) are dispatched on nn-core; the shim's `yield` (JS animates
// a released value) stops its release. A shared element's snapshot (NNLayoutProjection) is
// taken where the drag draws it (`NNBox.dragDrawn`, read on nn-core).

package dev.nextnative.dom

import dev.nextnative.app.NNSystemBars
import dev.nextnative.model.NNValue
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.hypot

/** What a box view needs of its element's `$drag` / `$mv` (immutable; made on nn-core). `bindings`: key → (shown value,
 *  root id, number maps). `originX` / `originY`: its transform-origin (CSS px from its top-left). */
class NNDragSpec(
    val element: NNElement,
    val document: NNDocument,
    val drag: Drag?,
    val bindings: Map<String, NNDragBinding>,
    /** Its element has `$drag` (`drag` null: it is leaving, Motion starts no drag then). */
    val hasDrag: Boolean,
    val originX: Float = 0f,
    val originY: Float = 0f,
    /** The CSS `rotate` / `scale` properties' matrix (CSS px, transform-origin folded in) when the box has them: outside
     *  Motion's keys (the `transform` property's). */
    val around: FloatArray? = null,
    /** The boxes of the element ids its useScroll sources name (scrollers, targets), resolved on nn-core. */
    val boxes: Map<Int, NNBox?> = emptyMap(),
    /** The yields JS had sent when it was made (NNDragTouches.yields): it shows what JS took back by them. */
    val yields: Int = NNDragTouches.yields,
) {
    class Drag(
        val axis: String, val x: Int, val y: Int, val vx: Double, val vy: Double, val elastic: DoubleArray,
        val constraints: Array<Double?>?, val ref: NNBox?, val momentum: Boolean, val power: Double, val timeConstant: Double,
        val stiffness: Double, val damping: Double, val restDelta: Double, val restSpeed: Double, val min: Double?, val max: Double?,
        val snap: String, val lock: Boolean, val live: Boolean, val listens: Boolean,
        /** Reorder.Item's (`as`): the scroll container scrolls near its edges while dragged (Motion's autoScrollIfNeeded). */
        val autoScroll: Boolean = false,
        /** The app hears the drag's end (onDragEnd, `w`): the release waits at the lift until JS has run it (`play`). */
        val waits: Boolean = false,
    )

    fun withOrigin(x: Float, y: Float, around: FloatArray?) = NNDragSpec(element, document, drag, bindings, hasDrag, x, y, around, boxes, yields)
    /** Root ids of the values a drag moves (a useScroll value's: dom/NNMotionScroll). */
    val roots: List<Int> get() = bindings.values.filter { it.source == null }.map { it.root }

    companion object {
        /** The element's spec, null without `$drag` / `$mv`. */
        fun of(el: NNElement, document: NNDocument): NNDragSpec? {
            val d = el.props["\$drag"] as? NNValue.Obj
            val mv = el.props["\$mv"] as? NNValue.Obj
            if (d == null && mv == null) return null
            val bindings = HashMap<String, NNDragBinding>()
            mv?.members?.forEach { (k, v) ->
                val a = (v as? NNValue.Arr)?.items ?: return@forEach
                val shown = a.getOrNull(0)?.number ?: return@forEach
                val root = a.getOrNull(1)?.number?.toInt() ?: return@forEach
                val steps = ((a.getOrNull(2) as? NNValue.Arr)?.items ?: emptyList()).mapNotNull { step(it) }
                bindings[k] = NNDragBinding(shown, root, steps, (a.getOrNull(3) as? NNValue.Obj)?.let { source(it.members) })
            }
            val drag = d?.members?.takeIf { it["off"] == null }?.let { o ->
                val t = (o["t"] as? NNValue.Obj)?.members ?: emptyMap()
                Drag(
                    axis = o["a"]?.string ?: "xy", x = o["x"]?.number?.toInt() ?: 0, y = o["y"]?.number?.toInt() ?: 0,
                    vx = o["vx"]?.number ?: 0.0, vy = o["vy"]?.number ?: 0.0,
                    elastic = ((o["e"] as? NNValue.Arr)?.items?.mapNotNull { it.number }?.takeIf { it.size == 4 } ?: listOf(0.35, 0.35, 0.35, 0.35)).toDoubleArray(),
                    constraints = (o["c"] as? NNValue.Arr)?.items?.takeIf { it.size == 4 }?.map { it.number }?.toTypedArray(),
                    ref = o["cr"]?.number?.toInt()?.let { document.element(it)?.box },
                    momentum = t["m"]?.number != 0.0, power = t["p"]?.number ?: 0.8, timeConstant = t["tc"]?.number ?: 750.0,
                    stiffness = t["k"]?.number ?: 200.0, damping = t["d"]?.number ?: 40.0, restDelta = t["rd"]?.number ?: 1.0,
                    restSpeed = t["rs"]?.number ?: 10.0, min = t["min"]?.number, max = t["max"]?.number,
                    snap = o["snap"]?.string ?: "", lock = o["lock"] != null, live = o["live"] != null, listens = o["listen"] == null,
                    autoScroll = o["as"] != null, waits = o["w"] != null,
                )
            }
            val boxes = HashMap<Int, NNBox?>()
            for (b in bindings.values) { val s = b.source ?: continue; for (id in listOfNotNull(s.scroller.takeIf { it != 0 }, s.target)) boxes[id] = document.element(id)?.box }
            return NNDragSpec(el, document, drag, bindings, d != null, boxes = boxes)
        }

        private fun nums(v: NNValue?) = (v as? NNValue.Arr)?.items?.mapNotNull { it.number }?.toDoubleArray()

        /** A `$mv` step: `[input, output]` (+ `{c: 0}` unclamped, `{e: […]}` eases), or `{s: [id, k, c, m, rd, rs]}`. */
        private fun step(m: NNValue): NNMvStep? {
            (m as? NNValue.Obj)?.members?.get("s")?.let { v -> val s = nums(v) ?: return null; return if (s.size == 6) NNMvStep.Spring(s[0].toInt(), s.copyOfRange(1, 6)) else null }
            val p = (m as? NNValue.Arr)?.items ?: return null
            val i = nums(p.getOrNull(0)) ?: return null
            val o = nums(p.getOrNull(1)) ?: return null
            if (i.size < 2 || i.size != o.size) return null
            val opts = (p.getOrNull(2) as? NNValue.Obj)?.members
            val eases = (opts?.get("e") as? NNValue.Arr)?.items?.map { nums(it) }
            return NNMvStep.Map(i, o, opts?.get("c")?.number != 0.0, eases, opts?.get("u")?.string)
        }

        /** A useScroll value's source (`{c, a, p, t, o}`). */
        private fun source(o: Map<String, NNValue>): NNScrollSource {
            val points = ((o["o"] as? NNValue.Arr)?.items ?: emptyList()).mapNotNull { p ->
                val e = (p as? NNValue.Arr)?.items ?: return@mapNotNull null
                val te = nums(e.getOrNull(0)); val ce = nums(e.getOrNull(1))
                if (te == null || ce == null || te.size != 2 || ce.size != 2) null else doubleArrayOf(te[0], te[1], ce[0], ce[1])
            }
            return NNScrollSource(o["c"]?.number?.toInt() ?: 0, o["a"]?.string != "x", o["p"] != null, o["t"]?.number?.toInt(), points)
        }
    }
}

/** A box view as the drag draws it (NNBoxView; the host JVM's check: tests/host-dom/DragTouches.kt). */
interface NNDragView {
    val dragSpec: NNDragSpec?
    val dragDrawn: NNDragDrawn?
    fun setDragDrawn(d: NNDragDrawn?)
    /** Dragged: a drag is a transform, so the box paints as a stacking context over later in-flow siblings (NNBoxView). */
    fun setDragLift(on: Boolean) {}
}

/** Main: the drag of the touch NNInput tracks, and what it draws (one per process: motion value ids are the islands
 *  runtime's). */
object NNDragTouches {
    private class Session(val view: NNDragView, val spec: NNDragSpec, val drag: NNDragSpec.Drag, val sx: Double, val sy: Double, t: Double) {
        val history = arrayListOf(doubleArrayOf(sx, sy, t))
        var origin = doubleArrayOf(0.0, 0.0)
        var bx: Pair<Double?, Double?> = null to null
        var by: Pair<Double?, Double?> = null to null
        var constrained = false
        var started = false
        var direction: String? = null
        var last = doubleArrayOf(sx, sy)
        /** What scroll containers scrolled under the finger since the down (auto-scroll; window points do not move with
         *  them): added to its points, as Motion's PanSession moves its origin by an element's scroll. */
        var shiftX = 0.0
        var shiftY = 0.0
        fun drags(axis: String) = drag.axis.contains(axis) && (direction == null || direction == axis)
    }
    /** `startNanos` Long.MAX_VALUE: held at the lift (its first samples) until it plays; `lift`: each value's velocity then. */
    private class Run(val samples: Map<Int, DoubleArray>, val count: Int, val lift: Map<Int, Double>) {
        @Volatile var startNanos = Long.MAX_VALUE
        /** Where a yield read on the JS thread stopped it (`drawn`): main's freeze stops it there too. */
        @Volatile var stopNanos = Long.MAX_VALUE
        fun value(id: Int, nanos: Long): Double? {
            val s = samples[id] ?: return null
            val f = ((minOf(nanos, stopNanos) - startNanos) / 1e9 * NNDrag.FPS).coerceAtLeast(0.0)
            val i = f.toInt().coerceAtMost(s.size - 1)
            val j = (i + 1).coerceAtMost(s.size - 1)
            return s[i] + (s[j] - s[i]) * (f - i).coerceIn(0.0, 1.0)
        }
        /** px/s at `nanos`: the lift's while held, else the samples' (0 once ended). */
        fun velocity(id: Int, nanos: Long): Double {
            val t = minOf(nanos, stopNanos)
            if (startNanos == Long.MAX_VALUE || t - startNanos < 8_000_000) return lift[id] ?: 0.0
            val a = value(id, t - 8_000_000) ?: return 0.0
            val b = value(id, t) ?: return 0.0
            return (b - a) / 0.008
        }
    }

    private val bound = HashMap<Int, MutableList<WeakReference<NNDragView>>>()
    private val live = HashMap<Int, Double>()
    private val settled = HashMap<Int, Double>()
    /** The release sampling each released value (one per drag's release: two elements' releases play side by side);
     *  concurrent: the JS thread reads where a release is drawn for a yield (`drawn`). */
    private val runs = java.util.concurrent.ConcurrentHashMap<Int, Run>()
    /** Values JS took back (`yield`), by that yield's number: their views' overrides end with the first spec made after it
     *  (which may reach main before it: a transaction's message is asynchronous, a frame's sync barrier holds back others). */
    private val yielded = HashMap<Int, Int>()
    /** nn-core: the yields sent so far. */
    @Volatile internal var yields = 0
    private var session: Session? = null
        set(v) { if (field !== v) stopAutoScroll(); field = v }
    private var down: DoubleArray? = null
    private val main by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }
    /** To nn-core; to main after ms (the host JVM's check sets its own). */
    internal var toCore: (() -> Unit) -> Unit = { dev.nextnative.app.NNCore.postInput(it) }
    internal var later: (Long, () -> Unit) -> Unit = { ms, f -> main.postDelayed(f, ms) }

    /** A view's spec changed (NNMount): registered under its roots; drawn again over what it shows now when driven, its
     *  override ended once it shows what the drag drew. */
    fun mounted(view: NNDragView, spec: NNDragSpec?) {
        if (spec == null) { clear(view); return }
        for (id in spec.roots) {
            val list = bound.getOrPut(id) { ArrayList() }
            list.removeAll { it.get() == null }
            if (list.none { it.get() === view }) list.add(WeakReference(view))
        }
        if (spec.roots.any { live[it] != null }) { runOf(spec)?.let { draw(it, listOf(view)) } ?: drawLive(listOf(view)); return }
        if (view.dragDrawn != null && (takenBack(spec) || shows(spec))) clear(view)
    }

    private fun takenBack(spec: NNDragSpec) = spec.roots.any { (yielded[it] ?: Int.MAX_VALUE) <= spec.yields }

    /** The release drawing its values (not one held at the lift: drawn as the drag left them). */
    private fun runOf(spec: NNDragSpec): Run? = spec.roots.firstNotNullOfOrNull { runs[it] }?.takeIf { it.startNanos != Long.MAX_VALUE }

    private fun shows(spec: NNDragSpec): Boolean = spec.bindings.values.all { b ->
        val r = settled[b.root] ?: return@all true
        abs(NNDrag.mapped(r, b.steps) - b.shown) <= 0.01
    }

    private fun views(ids: Collection<Int>): List<NNDragView> {
        val out = LinkedHashSet<NNDragView>()
        for (id in ids) bound[id]?.forEach { w -> w.get()?.let { out.add(it) } }
        return out.toList()
    }

    /** A finger went down on `view` (or nothing) at (x, y) CSS px, `t` ms. */
    fun down(view: android.view.View?, x: Double, y: Double, t: Double) {
        down = doubleArrayOf(x, y, t)
        session = null
        var v: android.view.View? = view
        while (v != null) {
            val spec = (v as? NNDragView)?.dragSpec
            if (spec?.hasDrag == true) { // the closest drag element (Motion's drag lock)
                val d = spec.drag
                if (d != null && d.listens) begin(v as NNDragView, spec, d, x, y, t)
                return
            }
            v = v.parent as? android.view.View
        }
    }

    private fun begin(view: NNDragView, spec: NNDragSpec, d: NNDragSpec.Drag, x: Double, y: Double, t: Double) {
        val s = Session(view, spec, d, x, y, t)
        val frozen = freeze(listOf(d.x, d.y))
        s.origin = doubleArrayOf(frozen[d.x] ?: live[d.x] ?: d.vx, frozen[d.y] ?: live[d.y] ?: d.vy)
        val c = d.constraints
        if (c != null) { s.bx = c[0] to c[1]; s.by = c[2] to c[3]; s.constrained = true }
        else if (d.ref != null) {
            val cb = rect(d.ref.view)
            val lb = rect(view)
            if (cb != null && lb != null) {
                fun axis(l0: Double, l1: Double, c0: Double, c1: Double): Pair<Double?, Double?> =
                    if (c1 - c0 < l1 - l0) (c1 - l1) to (c0 - l0) else (c0 - l0) to (c1 - l1)
                s.bx = axis(lb[0], lb[2], cb[0], cb[2]); s.by = axis(lb[1], lb[3], cb[1], cb[3]); s.constrained = true
            }
        }
        session = s
    }

    /** A view's laid-out box in the window (CSS px), without its own transform. */
    private fun rect(view: Any?): DoubleArray? {
        val v = view as? android.view.View ?: return null
        val at = IntArray(2)
        (v.parent as? android.view.View ?: return null).getLocationInWindow(at)
        val d = v.resources.displayMetrics.density
        val l = (at[0] + v.left) / d.toDouble()
        val t = (at[1] + v.top) / d.toDouble()
        return doubleArrayOf(l, t, l + v.width / d, t + v.height / d)
    }

    /** The dragged view's layout moved by (dx, dy) CSS px while the finger holds it (Reorder: the list re-rendered in a
     *  new order; NNBoxView.setFrame): the drag's origin and values move the other way, so it stays drawn under the
     *  finger and later moves are from its new place (Motion's VisualElementDragControls on a projection layout change;
     *  ios NNDrag.relaid). */
    fun relaid(view: NNDragView, dx: Double, dy: Double) {
        val s = session ?: return
        if (s.view !== view) return
        if (s.drag.axis.contains("x")) { s.origin[0] -= dx; live[s.drag.x]?.let { live[s.drag.x] = it - dx } }
        if (s.drag.axis.contains("y")) { s.origin[1] -= dy; live[s.drag.y]?.let { live[s.drag.y] = it - dy } }
        if (s.started) drawLive(listOf(view))
    }

    /** useDragControls (nn-core → main); the shim's yield: JS animates a released value (Motion's value.start / jump stop
     *  the inertia, no onDragTransitionEnd): the release stops where it is drawn, held until its views show JS's values
     *  (`nth`: the yield's number, counted when JS sent it). */
    /** JS thread (forms bridge, before it posts a yield): where the view's released values are drawn now (a state
     *  animation the shim starts then starts from them: a sheet's exit after onDragEnd; iOS: NNDrag.control's result). */
    fun drawn(view: NNDragView?): Map<String, Double> {
        val d = view?.dragSpec?.drag ?: return emptyMap()
        val now = System.nanoTime()
        // stopped here at once (the view draws it there, main's freeze too): a busy main thread would otherwise draw more
        // of the release before the posted yield, and the state animation starting from this value would jump back
        view.dragDrawn?.let { it.stopNanos = minOf(it.stopNanos, now) }
        val out = HashMap<String, Double>() // (and "v<id>": the velocity there, px/s: the state's spring starts with it)
        for (id in listOf(d.x, d.y)) {
            val r = runs[id] ?: continue
            r.stopNanos = minOf(r.stopNanos, now)
            r.value(id, now)?.let { out["$id"] = it; out["v$id"] = r.velocity(id, now) }
        }
        return out
    }

    fun control(view: NNDragView?, op: String, nth: Int = yields) {
        val spec = view?.dragSpec ?: return
        val d = spec.drag ?: return
        when (op) {
            "yield" -> { // (a settled release's too: a release done at once, values onDragTransitionEnd set)
                val idle = listOf(d.x, d.y).filter { live[it] == null && runs[it] == null }
                val ids = freeze(listOf(d.x, d.y)).keys + idle
                for (id in ids) { live.remove(id); yielded[id] = nth }
                for (v in views(ids)) { val sp = v.dragSpec; if (sp != null && sp.roots.none { live[it] != null } && takenBack(sp)) clear(v) }
                unlift() // (JS took the values back: no settle comes)
            }
            "start" -> { // the lift: the drag begins now, no move needed (Motion's 3 px threshold is a pointer's, not a lift's)
                val p = down ?: return
                if (session?.view !== view) begin(view, spec, d, p[0], p[1], p[2])
                session?.takeIf { !it.started }?.let { moved(it, it.last[0], it.last[1], p[2], lift = true) }
            }
            "stop" -> session?.takeIf { it.view === view }?.let { end(it, it.last[0], it.last[1], android.os.SystemClock.uptimeMillis().toDouble(), true) }
            else -> session?.takeIf { it.view === view }?.let { s ->
                session = null
                if (s.started) { dispatch("motionDragEnd", s, values(s)); settle(listOf(d.x, d.y), s) }
            }
        }
    }

    fun move(x: Double, y: Double, t: Double) {
        val s = session ?: return
        moved(s, x, y, t)
    }

    /** The finger at (rx, ry) CSS px in the window (with what scrolled under it: `shift`). `lift`: useDragControls' start
     *  begins the drag where the finger rests (natively a drag begins at its lift, the long press or a grip's touch, not
     *  at a move): lifted, whileDrag, onDragStart now; the values move from the next move on (ios NNDrag.moved). */
    private fun moved(s: Session, rx: Double, ry: Double, t: Double, lift: Boolean = false) {
        s.last = doubleArrayOf(rx, ry)
        val x = rx + s.shiftX
        val y = ry + s.shiftY
        val ox = x - s.sx
        val oy = y - s.sy
        if (!s.started) {
            if (!lift && hypot(ox, oy) < 3) return // PanSession's distanceThreshold
            s.started = true
            if (s.view.dragLift()) lifted.add(WeakReference(s.view))
            if (s.drag.autoScroll) startAutoScroll()
            if (!lift) s.history.add(doubleArrayOf(x, y, t))
            dispatch("motionDragStart", s, info(s, x, y, t))
            if (lift) return
        } else s.history.add(doubleArrayOf(x, y, t))
        // the drag's values again: the last release's `yield` may come after the down, or after the lift
        yielded.remove(s.drag.x); yielded.remove(s.drag.y)
        if (s.drag.lock && s.direction == null) {
            s.direction = if (abs(oy) > 10) "y" else if (abs(ox) > 10) "x" else null
            s.direction?.let { if (s.drag.live) dispatch("motionDirectionLock", s, mapOf("axis" to it)) }
            return
        }
        val e = s.drag.elastic
        if (s.drags("x")) live[s.drag.x] = NNDrag.constrain(s.origin[0] + ox, s.bx.first, s.bx.second, e[0], e[1], s.constrained)
        if (s.drags("y")) live[s.drag.y] = NNDrag.constrain(s.origin[1] + oy, s.by.first, s.by.second, e[2], e[3], s.constrained)
        drawLive(null)
        if (s.drag.live) dispatch("motionDrag", s, info(s, x, y, t))
    }

    /** The finger lifted at (x, y) (`lifted`), or a scroll / the system took the touch. */
    fun up(x: Double?, y: Double?, t: Double, lifted: Boolean) {
        down = null // (a useDragControls start after this is no lift: the finger is gone)
        val s = session ?: return
        end(s, x ?: s.last[0], y ?: s.last[1], t, lifted)
    }

    private fun end(s: Session, x: Double, y: Double, t: Double, lifted: Boolean) {
        session = null
        val ids = listOf(s.drag.x, s.drag.y).filter { live[it] != null }
        if (!s.started) {
            if (ids.isNotEmpty()) { if (s.drag.snap.isNotEmpty() || s.constrained) { if (release(s, 0.0, 0.0).first) settle(ids, s) } /* (no end event: not `instant`) */ else settle(ids, s) }
            return
        }
        // Motion's getPanInfo at the end: a lift's own point (a cancel's: the last move), the velocity of its history up to
        // the lift (a point per frame while down: a finger resting 100 ms before the lift has velocity 0)
        val payload = if (lifted) info(s, x + s.shiftX, y + s.shiftY, t) else info(s, s.last[0] + s.shiftX, s.last[1] + s.shiftY, t)
        val v = NNDrag.velocity(NNDrag.frames(s.history, t))
        // onDragEnd may animate the values (a sheet's exit): Motion's postRender call runs before its inertia's first frame,
        // so the release waits at the lift until JS has run it (nn-core, then main: after the yield its render posted), at
        // most 250 ms; a yield meanwhile (drawn) answers the lift's values and velocities
        val (atOnce, r) = release(s, v[0], v[1], s.drag.waits)
        dispatch("motionDragEnd", s, payload, then = r?.let { { play(it, s) } })
        if (r != null) later(250) { play(r, s) }
        if (atOnce) settle(listOf(s.drag.x, s.drag.y), s, true) // (after the end event: posted to nn-core in this order)
    }

    /** Motion's startAnimation; first: done at once (no move: Motion's inertia finishes on its first frame, before
     *  onDragEnd): the caller settles it after the drag's end event (JS taking the values back there does not cancel
     *  that settle, as in Chrome). `held`: it waits at the lift (second, drawn as the drag left it) until `play`. */
    private fun release(s: Session, vx: Double, vy: Double, held: Boolean = false): Pair<Boolean, Run?> {
        val d = s.drag
        freeze(listOf(d.x, d.y)) // (a release still sampling one of these values: replaced, from where it is)
        val samples = HashMap<Int, DoubleArray>()
        val lift = HashMap<Int, Double>()
        for ((axis, id, vel) in listOf(Triple("x", d.x, vx), Triple("y", d.y, vy))) {
            if (!s.drags(axis)) continue
            val from = live[id] ?: continue
            var mn = d.min
            var mx = d.max
            if (s.constrained) { val b = if (axis == "x") s.bx else s.by; mn = b.first; mx = b.second }
            if (d.snap.contains(axis)) { mn = 0.0; mx = 0.0 }
            samples[id] = NNDrag.samples(NNDrag.Inertia(from, if (d.momentum) vel else 0.0, d.power, d.timeConstant, d.stiffness, d.damping, d.restDelta, d.restSpeed, mn, mx))
            // the value's own velocity at the lift: the finger's, times the elasticity past a constraint
            val b = if (axis == "x") s.bx else s.by
            val i = if (axis == "x") 0 else 2
            lift[id] = vel * (if (!s.constrained) 1.0 else if (b.second?.let { from > it } == true) d.elastic[i + 1] else if (b.first?.let { from < it } == true) d.elastic[i] else 1.0)
        }
        val r = Run(samples, samples.values.maxOfOrNull { it.size } ?: 0, lift)
        for (id in samples.keys) runs[id] = r
        if (r.count <= 1 || !held) { play(r, s); return (r.count <= 1) to null }
        return false to r
    }

    /** The release plays from now (once; not when stopped or replaced meanwhile: a yield, a new touch). */
    private fun play(r: Run, s: Session) {
        if (r.startNanos != Long.MAX_VALUE || r.stopNanos != Long.MAX_VALUE) return
        if (r.samples.isNotEmpty() && r.samples.keys.none { runs[it] === r }) return
        r.startNanos = System.nanoTime()
        draw(r, views(r.samples.keys))
        val ids = r.samples.keys.toList()
        val duration = maxOf(r.count - 1, 0) * 1000 / NNDrag.FPS
        if (r.count <= 1) return
        if (s.drag.live) follow(s, r)
        later(duration.toLong()) { if (ids.any { runs[it] === r }) settle(ids, s) } // (stopped, replaced)
    }

    /** Live: the release's values to JS each frame. */
    private fun follow(s: Session, r: Run) {
        val c = android.view.Choreographer.getInstance()
        val cb = object : android.view.Choreographer.FrameCallback {
            override fun doFrame(n: Long) {
                if (runs[s.drag.x] !== r && runs[s.drag.y] !== r) return
                val now = System.nanoTime()
                if ((now - r.startNanos) / 1e9 * NNDrag.FPS > r.count) return
                dispatch("motionDrag", s, mapOf("vx" to (r.value(s.drag.x, now) ?: s.drag.vx), "vy" to (r.value(s.drag.y, now) ?: s.drag.vy)))
                c.postFrameCallback(this)
            }
        }
        c.postFrameCallback(cb)
    }

    /** Stops the releases of `ids` where they are now (each with the other values it samples); returns their values. */
    private fun freeze(ids: List<Int>): Map<Int, Double> {
        val now = System.nanoTime()
        val out = HashMap<Int, Double>()
        for (id in ids) {
            val r = runs[id] ?: continue
            for (rid in r.samples.keys) {
                if (runs[rid] !== r) continue
                r.value(rid, now)?.let { out[rid] = it; live[rid] = it }
                runs.remove(rid)
            }
        }
        if (out.isNotEmpty()) drawLive(views(out.keys))
        return out
    }

    private fun settle(ids: List<Int>, s: Session, instant: Boolean = false) {
        val final = HashMap<Int, Double>()
        for (id in ids) (runs[id]?.samples?.get(id)?.last() ?: live[id])?.let { final[id] = it }
        for (id in ids) { live.remove(id); runs.remove(id) }
        settled.putAll(final)
        val d = s.drag
        val payload = mapOf("vx" to (final[d.x] ?: d.vx), "vy" to (final[d.y] ?: d.vy)) +
            (if (instant) mapOf("instant" to true) else emptyMap()) // (right after the drag's end: what onDragEnd left stays, the shim)
        dispatch("motionDragSettle", s, payload)
        // overrides whose view shows the settled values end (not one still driven: another drag, its release); the others
        // with their next spec (mounted)
        for (v in views(final.keys)) { val sp = v.dragSpec; if (sp == null || (sp.roots.none { live[it] != null } && shows(sp))) clear(v) }
        unlift()
    }

    // Lift and auto-scroll (ios NNDrag's, lockstep)

    /** Dragged views drawn over their siblings from the drag's start until its release settles. */
    private val lifted = ArrayList<WeakReference<NNDragView>>()
    private fun NNDragView.dragLift(): Boolean { if (lifted.any { it.get() === this }) return false; setDragLift(true); return true }
    private fun unlift() {
        lifted.removeAll { w ->
            val v = w.get() ?: return@removeAll true
            val d = v.dragSpec?.drag
            if (d != null && (session?.view === v || listOf(d.x, d.y).any { live[it] != null || runs[it] != null })) return@removeAll false
            v.setDragLift(false)
            true
        }
    }

    /** Motion's autoScrollIfNeeded (Reorder.Item, `as`), each frame while the finger holds the drag: within 50 px of an
     *  edge of the closest scroll view that scrolls along the drag's axis (the page's: its area between the system bars),
     *  it scrolls towards that edge at up to 1.5 px/ms (the speed squared up to the edge), once a move heads there, up
     *  to where the content ended when it started; the finger stays, so the drag follows the content (`shift`) and JS
     *  hears it as a move. */
    private var autoOn = false
    private var autoTick = 0L
    private var autoEdge: Triple<android.view.View, String, Boolean>? = null
    private var autoLimit = 0
    private var autoRest = 0.0
    private val autoFrame = object : android.view.Choreographer.FrameCallback {
        override fun doFrame(n: Long) { if (autoOn) { autoScroll(); if (autoOn) android.view.Choreographer.getInstance().postFrameCallback(this) } }
    }
    private fun startAutoScroll() {
        if (autoOn) return
        autoOn = true
        autoTick = android.os.SystemClock.uptimeMillis()
        android.view.Choreographer.getInstance().postFrameCallback(autoFrame)
    }
    private fun stopAutoScroll() {
        if (!autoOn) return
        autoOn = false
        autoEdge = null
        autoRest = 0.0
        android.view.Choreographer.getInstance().removeFrameCallback(autoFrame)
    }
    private fun autoScroll() {
        val now = android.os.SystemClock.uptimeMillis()
        val dt = (now - autoTick).toDouble().coerceIn(0.0, 40.0) // (Motion's frame delta, capped)
        autoTick = now
        val s = session ?: return stopAutoScroll()
        val view = s.view as? android.view.View ?: return
        if (!s.started) return
        val v = NNDrag.velocity(NNDrag.frames(s.history, now.toDouble()))
        val axis = if (s.drag.axis == "xy") (if (abs(v[0]) > abs(v[1])) "x" else "y") else if (s.drag.axis == "x") "x" else "y"
        val vert = axis == "y"
        val sv = scroller(view, vert) ?: return
        var host: android.view.View? = view
        while (host != null && host !is dev.nextnative.app.NNScreenView) host = host.parent as? android.view.View
        host ?: return
        val dens = view.resources.displayMetrics.density.toDouble()
        val h = IntArray(2).also { host.getLocationInWindow(it) }
        val o = IntArray(2).also { sv.getLocationInWindow(it) }
        val finger = (if (vert) h[1] + s.last[1] * dens else h[0] + s.last[0] * dens) / dens
        var lo = (if (vert) o[1] else o[0]).toDouble()
        var hi = lo + if (vert) sv.height else sv.width
        sv.rootWindowInsets?.let { window ->
            val ins = NNSystemBars.insets(window, cutout = false)
            val root = sv.rootView
            if (vert) { lo = maxOf(lo, ins.top.toDouble()); hi = minOf(hi, (root.height - ins.bottom).toDouble()) }
            else { lo = maxOf(lo, ins.left.toDouble()); hi = minOf(hi, (root.width - ins.right).toDouble()) }
        }
        lo /= dens; hi /= dens
        val amount = NNDrag.autoScrollAmount(finger, lo, hi, dt) ?: run { autoEdge = null; return }
        val end = finger - lo >= 50
        val e = autoEdge
        if (e == null || e.first !== sv || e.second != axis || e.third != end) {
            val vel = if (vert) v[1] else v[0]
            if (if (end) vel <= 0 else vel >= 0) return // started by a move towards the edge
            autoEdge = Triple(sv, axis, end)
            val child = (sv as? android.view.ViewGroup)?.getChildAt(0)
            autoLimit = if (child == null) 0 else if (vert) maxOf(0, child.height + sv.paddingTop + sv.paddingBottom - sv.height)
                else maxOf(0, child.width + sv.paddingLeft + sv.paddingRight - sv.width)
        }
        val cur = if (vert) sv.scrollY else sv.scrollX
        if (amount > 0 && cur >= autoLimit) return // (Motion: up to where the content ended when it started)
        autoRest += amount * dens
        val step = autoRest.toInt() // whole pixels; the rest carries over to the next frame
        autoRest -= step
        val to = if (amount > 0) minOf(cur + step, autoLimit) else maxOf(cur + step, 0)
        if (to == cur) return
        if (vert) sv.scrollTo(sv.scrollX, to) else sv.scrollTo(to, sv.scrollY)
        scrolledUnder(if (vert) 0.0 else (to - cur) / dens, if (vert) (to - cur) / dens else 0.0, now.toDouble())
    }

    /** A scroll container moved its content by (dx, dy) CSS px under the finger: the drag follows it (a move). */
    fun scrolledUnder(dx: Double, dy: Double, t: Double) {
        val s = session ?: return
        s.shiftX += dx; s.shiftY += dy
        moved(s, s.last[0], s.last[1], t)
    }

    /** The closest scroll view around `view` that scrolls along the axis (Motion's findScrollableAncestor), else the page's. */
    private fun scroller(view: android.view.View, vertical: Boolean): android.view.View? {
        var v = view.parent as? android.view.View
        while (v != null) {
            if (v is dev.nextnative.app.NNPageScrollView) return v
            if ((v is android.widget.ScrollView || v is android.widget.HorizontalScrollView) &&
                (if (vertical) v.canScrollVertically(1) || v.canScrollVertically(-1) else v.canScrollHorizontally(1) || v.canScrollHorizontally(-1))) return v
            v = v.parent as? android.view.View
        }
        return null
    }

    /** The live values as held samples (the finger's drag, a stopped release); a view a release draws keeps it. */
    private fun drawLive(list: List<NNDragView>?) {
        val now = System.nanoTime()
        for (v in list ?: views(live.keys.filter { runs[it] == null })) {
            val spec = v.dragSpec ?: continue
            if (runOf(spec) != null) continue
            val dd = NNDrag.delta(spec.bindings) { live[it] } ?: continue
            v.setDragDrawn(NNDragDrawn(dd, 1, now))
        }
    }

    private fun draw(r: Run, list: List<NNDragView>) {
        for (v in list) {
            val spec = v.dragSpec ?: continue
            val n = maxOf(r.count, 1)
            val out = FloatArray(n * NNDragDrawn.STRIDE)
            var ok = true
            for (i in 0 until n) {
                val dd = NNDrag.delta(spec.bindings) { id -> r.samples[id]?.let { it[minOf(i, it.size - 1)] } ?: live[id] }
                if (dd == null) { ok = false; break }
                dd.copyInto(out, i * NNDragDrawn.STRIDE)
            }
            if (ok) v.setDragDrawn(NNDragDrawn(out, n, r.startNanos))
        }
    }

    private fun clear(v: NNDragView) { if (v.dragDrawn != null) v.setDragDrawn(null) }

    private fun values(s: Session) = mapOf("vx" to (live[s.drag.x] ?: s.origin[0]), "vy" to (live[s.drag.y] ?: s.origin[1]))

    /** Motion's PanInfo at `now` (ms), with the values now. */
    private fun info(s: Session, x: Double, y: Double, now: Double): Map<String, Any?> {
        val last = if (s.history.size > 1) s.history[s.history.size - 2] else s.history[0]
        val v = NNDrag.velocity(NNDrag.frames(s.history, now))
        return values(s) + mapOf("point" to mapOf("x" to x, "y" to y), "delta" to mapOf("x" to x - last[0], "y" to y - last[1]),
            "offset" to mapOf("x" to x - s.sx, "y" to y - s.sy), "velocity" to mapOf("x" to v[0], "y" to v[1]))
    }

    /** To the element's handler on nn-core (Motion's events); `then`: on main after JS ran it. */
    private fun dispatch(name: String, s: Session, payload: Map<String, Any?>, then: (() -> Unit)? = null) {
        val el = s.spec.element
        val handler = "on" + name.replaceFirstChar { it.uppercase() }
        // a move while the last one still waits for the core thread replaces it (Motion's onDrag runs once a frame, with
        // the latest point): a busy JS turn (a re-order's render) never leaves a backlog of old moves (iOS dispatch)
        if (name == "motionDrag") {
            val prev = queuedMove.getAndSet(el to payload)
            if (prev == null) toCore {
                val q = queuedMove.getAndSet(null) ?: return@toCore // (taken by the post of a later move)
                if ((q.first.props["\$events"] as? NNValue.Arr)?.items?.any { it.string == handler } != true) return@toCore
                s.spec.document.dispatch(name, q.first, q.second, bubbles = false)
            } else if (prev.first !== el) toCore { s.spec.document.dispatch(name, prev.first, prev.second, bubbles = false) } // (another drag's)
            return
        }
        toCore {
            if ((el.props["\$events"] as? NNValue.Arr)?.items?.any { it.string == handler } == true) s.spec.document.dispatch(name, el, payload, bubbles = false)
            if (then != null) later(0, then)
        }
    }
    /** The `motionDrag` waiting for the core thread (`dispatch`): set on the UI thread, taken on the core thread. */
    private val queuedMove = java.util.concurrent.atomic.AtomicReference<Pair<NNElement, Map<String, Any?>>?>(null)
}

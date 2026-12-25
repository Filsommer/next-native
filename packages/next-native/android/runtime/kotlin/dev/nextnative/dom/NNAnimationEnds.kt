// DOM end events observe CSS runs. They never hold fill, drive the players or settle an overlay.
// A run belongs to the element, even when layout and the view each play some of its keyframes.
package dev.nextnative.dom

import dev.nextnative.model.NNValue
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import java.lang.ref.WeakReference

internal class NNAnimationEnds(private val document: NNDocument) {
    companion object {
        fun mask(events: NNValue?): Int {
            var mask = 0
            val items = (events as? NNValue.Arr)?.items ?: return 0
            for (i in items.indices) when (items[i].string) {
                "onAnimationEnd" -> mask = mask or 1
                "onTransitionEnd" -> mask = mask or 2
            }
            return mask
        }
    }

    private val groups = arrayOf(
        listOf(NNProp.transform, NNProp.translate, NNProp.rotate, NNProp.scale, NNProp.transformOrigin),
        listOf(NNProp.opacity), listOf(NNProp.backgroundColor),
        listOf(NNProp.borderTopColor, NNProp.borderRightColor, NNProp.borderBottomColor, NNProp.borderLeftColor),
        // Continuous changes with computed values but no native interpolation still own a CSS clock.
        listOf(NNProp.color, NNProp.outlineColor, NNProp.textDecorationColor, NNProp.caretColor, NNProp.fontSize, NNProp.fontWeight,
            NNProp.lineHeight, NNProp.letterSpacing, NNProp.outlineWidth, NNProp.outlineOffset, NNProp.flexGrow, NNProp.flexShrink,
            NNProp.boxShadow, NNProp.textShadow, NNProp.borderTopLeftRadius, NNProp.borderTopRightRadius, NNProp.borderBottomRightRadius,
            NNProp.borderBottomLeftRadius),
        listOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth)
    )

    private val listeners = HashMap<NNElement, Int>()
    private var global = 0
    private var wake = Double.POSITIVE_INFINITY
    private var timer: Runnable? = null
    private var confirming = false
    private val pending = HashMap<NNElement, MutableMap<String, Run>>()

    private class Run(val name: String, var slot: Int?, var start: Double, var elapsed: Double, var delay: Double) {
        var end = start + elapsed + delay
        var paused: Double? = null
        var kind = -1
        var property: NNProp? = null
        var destination: NNStyleValue? = null
        var before: NNStyleValue? = null
        val duration = elapsed
        var away = false
    }

    // A pushed route can keep its mounted islands in a detached tree. Only that tree
    // has parkedEnv. Never treat an ordinary detached element as a pending navigation.
    private fun mounted(el: NNElement): Boolean =
        NNLayoutAnimations.rendered(el, document) ?: (el.closest { it.parkedEnv != null } != null)

    private fun interest(el: NNElement): Int {
        var mask = global
        var node: NNElement? = el
        while (node != null && mask != 3) {
            mask = mask or (listeners[node] ?: 0)
            node = node.parent
        }
        return mask
    }

    fun listen(el: NNElement?, mask: Int) {
        val before = if (el == null) global else listeners[el] ?: 0
        if (before == mask) return
        if (el == null) global = mask else if (mask == 0) listeners.remove(el) else listeners[el] = mask
        if (global == 0 && listeners.isEmpty()) stop()
        else (el ?: document.root)?.let { walk(it, mask and before.inv(), NNLayoutAnimations.now()) }
    }

    private fun stop() {
        timer?.let { document.delegate?.cancelAnimationTimer(it) }
        document.animationEnds = null
    }

    fun forget(el: NNElement) {
        pending.remove(el)
        if (listeners.remove(el) != null && listeners.isEmpty() && global == 0) stop()
    }

    // A ref can subscribe after the mount transaction. Adopt only clocks still playing.
    private fun walk(el: NNElement, adopt: Int, now: Double) {
        val s = el.cascadeStyle ?: return
        val mask = interest(el)
        pending[el]?.values?.removeAll { mask and (if (it.slot == null) 2 else 1) == 0 }
        if (adopt and mask != 0 && mounted(el)) {
            if (adopt and mask and 1 != 0) animations(el, null, s, now, true)
            if (adopt and mask and 2 != 0) {
                el.box?.transitions?.running?.forEachIndexed { kind, tr ->
                    if (tr != null && !tr.ended((now * 1e9).toLong())) tr.fromStyle?.let { transitions(el, it, s, now, kind) }
                }
                document.layoutAnimations.state(el)?.let { layout(el, it, now) }
            }
        }
        for (c in el.flowChildren) walk(c, adopt, now)
    }

    fun restyle(el: NNElement, old: NNComputedStyle?, s: NNComputedStyle, now: Double) {
        // An ancestor may have no listener of its own.
        if (pending.isNotEmpty() && s.display == "none" && el.style?.display != "none" && !document.presentsContent(el)) hide(el)
        val mask = interest(el)
        if (mask == 0 || NNLayoutAnimations.rendered(el, document, s) == false) return
        if (mask and 1 != 0) animations(el, el.style, s, now)
        if (mask and 2 != 0 && old != null) transitions(el, old, s, now)
    }

    fun shown(el: NNElement, s: NNComputedStyle, now: Double) {
        if (interest(el) and 1 != 0) animations(el, null, s, now)
    }

    private fun hide(el: NNElement) {
        pending.remove(el)
        for (c in el.flowChildren) hide(c)
    }

    // Reconcile after syncRow has resolved changes that were invisible while the row had no view.
    fun returned(el: NNElement) {
        val s = el.style
        if (s != null) pending[el]?.values?.removeAll { r ->
            if (r.property?.let { s[it] != r.destination || timing(it, s) == null } == true) true
            else {
                r.away = false
                if (r.paused == null) schedule(r.end)
                false
            }
        }
        for (c in el.flowChildren) returned(c)
    }

    private fun animations(el: NNElement, old: NNComputedStyle?, s: NNComputedStyle, now: Double, adopting: Boolean = false) {
        val names = s[NNProp.animationName].list ?: emptyList()
        if (pending[el] == null && names.all { it.keyword == "none" }) return
        val prior = if (old?.display == "none") null else old?.get(NNProp.animationName)?.list
        val changed = !adopting && prior != names
        val previous = if (changed && prior != null) NNAnimations.previousSlots(prior.map { it.keyword ?: "" }, names.map { it.keyword ?: "" }) else null
        val runs = if (changed) pending[el]?.toMap() else pending[el]
        fun at(p: NNProp, i: Int): NNStyleValue? = s[p].list?.let { if (it.isEmpty()) null else it[i % it.size] }
        if (changed) pending[el]?.values?.removeAll { it.slot != null }
        for ((i, n) in names.withIndex()) {
            val name = n.keyword
            val key = "#$i"
            val timeline = at(NNProp.animationTimeline, i)
            val count = at(NNProp.animationIterationCount, i)
            if (name == null || name == "none" || document.styles.keyframes[name] == null ||
                timeline != null && timeline.keyword != "auto" || count?.keyword == "infinite") {
                pending[el]?.remove(key)
                continue
            }
            val active = (at(NNProp.animationDuration, i)?.number ?: 0.0) * (count?.number ?: 1.0)
            val delay = at(NNProp.animationDelay, i)?.number ?: 0.0
            // Read the old slot before installing the new one. An absent finite run already sent its end.
            val j = if (changed) previous?.get(i) ?: -1 else i
            val existing = runs?.get("#$j")
            if (existing == null && !adopting && j >= 0) {
                val counts = old?.get(NNProp.animationIterationCount)?.list
                if (counts.isNullOrEmpty() || counts[j % counts.size].keyword != "infinite") continue
            }
            val r = existing ?: Run(name, j, now, active, delay)
            if (existing == null && !adopting && j >= 0) clock(el, r)?.takeIf { it > 0 }?.let { r.start = it }
            r.slot = i
            if (adopting) {
                if (existing != null) continue
                val start = clock(el, r) ?: continue
                if (start > 0 && start + delay + active <= now) continue
                if (start > 0) r.start = start
            }
            if (at(NNProp.animationPlayState, i)?.keyword == "paused") r.paused = r.paused ?: now
            else r.paused?.let { r.start += now - it; r.paused = null }
            r.elapsed = active
            r.delay = delay
            r.end = r.start + delay + active
            pending.getOrPut(el) { LinkedHashMap() }[key] = r
            if (r.paused == null && !r.away) schedule(r.end)
        }
    }

    // Zero denotes an unstamped clock. The view and layout may start on different frames.
    private fun clock(el: NNElement, r: Run): Double? {
        val i = r.slot ?: return null
        val occurrence = el.style?.get(NNProp.animationName)?.list?.take(i)?.count { it.keyword == r.name } ?: 0
        val layout = document.layoutAnimations.state(el)?.keyframes?.filter { it.name == r.name }?.getOrNull(occurrence)?.timeline?.start
        val box = el.box?.animations?.let { set ->
            set.names.indices.filter { set.names[it] == r.name }.getOrNull(occurrence)?.let { i ->
                val timeline = set.timelines[i]
                if (set.tracks.any { it.timeline === timeline }) timeline.startNanos else null
            }
        }
        if (layout?.isNaN() == true || box != null && box < 0) return 0.0
        return maxOf(layout ?: -1.0, box?.div(1e9) ?: -1.0).takeIf { it >= 0 }
    }

    private fun timing(p: NNProp, s: NNComputedStyle): NNAnimations.Timing? =
        NNAnimations.transitionTimings(s).lastOrNull { t -> t.names.any { n ->
            n == "all" || n == "background" && p == NNProp.backgroundColor || n == "border" && (p in groups[NNTrack.BORDER] || p in groups.last()) ||
                NNProp.byName[n]?.contains(p) == true
        } }?.takeIf { it.duration + it.delay > 0 }

    private fun transitions(el: NNElement, old: NNComputedStyle, s: NNComputedStyle, now: Double, adopting: Int = -1) {
        for ((kind, props) in groups.withIndex()) {
            if (adopting >= 0 && adopting != kind) continue
            for (p in props) {
                val key = p.name
                val existing = pending[el]?.get(key)
                if (old[p] == s[p] && existing == null) continue
                val t = timing(p, s)
                if (t == null) { pending[el]?.remove(key); continue }
                if (old[p] == s[p] || adopting >= 0 && existing != null) continue
                if (existing != null && now < existing.start + existing.delay && existing.before == s[p]) {
                    pending[el]?.remove(key) // reversed before leaving the start value
                    continue
                }
                val r = Run(NNHTMLSerializer.cssName(key), null, now, t.duration, t.delay)
                r.kind = kind
                r.property = p
                r.destination = s[p]
                r.before = old[p]
                pending.getOrPut(el) { LinkedHashMap() }[key] = r
                schedule(if (kind < NNTrack.KINDS) now else r.end) // read the native track after this transaction, including reversal shortening
            }
        }
    }

    fun layout(el: NNElement, state: NNLayoutAnimations.State, now: Double) {
        if (interest(el) and 2 == 0) return
        pending[el]?.entries?.removeAll { (key, r) ->
            r.slot == null && r.kind < 0 && r.end > now && state.running[NNProp.byName[key]?.firstOrNull()] == null && state.vars[key] == null
        }
        fun observe(key: String, tr: NNLayoutAnimations.Running) {
            if (tr.end <= now || pending[el]?.get(key)?.start == tr.start) return
            val name = if (key.startsWith("--")) key else NNHTMLSerializer.cssName(key)
            val r = Run(name, null, if (tr.start.isNaN()) now else tr.start, tr.duration, tr.delay)
            pending.getOrPut(el) { LinkedHashMap() }[key] = r
            schedule(r.end)
        }
        for ((p, tr) in state.running) observe(p.name, tr)
        for ((name, v) in state.vars) observe(name, v.first)
    }

    private fun schedule(end: Double) {
        if (!end.isFinite() || end >= wake) return
        timer?.let { document.delegate?.cancelAnimationTimer(it) }
        wake = end
        val owner = WeakReference(this)
        val task = Runnable { owner.get()?.let { if (it.wake == end) it.check(0.0) } }
        timer = task
        document.postDelayed?.invoke(((end - NNLayoutAnimations.now()) * 1000).toLong().coerceAtLeast(0) + 1, task)
    }

    private fun check(frame: Double) {
        if (document.animationEnds !== this) return
        if (frame == 0.0) { timer = null; wake = Double.POSITIVE_INFINITY }
        val now = NNLayoutAnimations.now()
        var confirm = false
        // Dispatch can synchronously unmount, replace or restart any of these runs.
        for ((el, runs) in pending.toMap()) {
            val target = if (el.isPseudo) el.parent else el
            if (target == null || document.element(target.id) !== target || !mounted(el) ||
                el.tag == "::before" && target.pseudoBefore !== el || el.tag == "::after" && target.pseudoAfter !== el) {
                pending.remove(el)
                continue
            }
            for ((key, r) in runs.toSortedMap()) {
                if (pending[el]?.get(key) !== r || r.paused != null || r.away) continue
                if (interest(el) and (if (r.slot == null) 2 else 1) == 0) { runs.remove(key); continue }
                if (el.box == null && el.closest { it.virtual != null } != null) { r.away = true; continue }
                if (r.slot != null) {
                    val start = clock(el, r)
                    if (start != null && r.elapsed > 0) {
                        if (start == 0.0 && !document.layoutAnimations.hidden && now < r.end + 0.5) { schedule(now + 0.016); continue }
                        if (start > 0) r.end = start + r.delay + r.elapsed
                    }
                } else if (r.kind >= 0) {
                    val tr = el.box?.transitions?.running?.getOrNull(r.kind)
                    if (tr != null && tr.startNanos >= 0) {
                        r.elapsed = r.duration * tr.shortening
                        r.end = tr.startNanos / 1e9 + (tr.delayMs + tr.durationMs) / 1000
                    }
                } else {
                    val state = document.layoutAnimations.state(el)
                    val tr = state?.running?.get(NNProp.byName[key]?.firstOrNull()) ?: state?.vars?.get(key)?.first
                    if (tr != null && tr.end.isFinite()) r.end = tr.end
                }
                if (now < r.end) { schedule(r.end); continue }
                if (frame < r.end && !document.layoutAnimations.hidden && document.delegate != null) { confirm = true; continue }
                runs.remove(key)
                val pseudo = if (el.isPseudo) el.tag else ""
                if (r.slot != null) document.dispatch("animationEnd", target, mapOf("animationName" to r.name, "elapsedTime" to r.elapsed, "pseudoElement" to pseudo))
                else document.dispatch("transitionEnd", target, mapOf("propertyName" to r.name, "elapsedTime" to r.elapsed, "pseudoElement" to pseudo))
                if (document.animationEnds !== this) return
            }
            if (runs.isEmpty() && pending[el] === runs) pending.remove(el)
        }
        if (confirm && !confirming) {
            confirming = true
            document.delegate?.afterAnimationFrame { confirming = false; check(it) }
        }
    }
}

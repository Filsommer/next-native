// Toasts of the islands' `sonner` and Base UI `toast` shims (src/runtime/shims/sonner.js, shims/base-ui/toast.js) on
// Android, the nn-core half; main stacks, animates and swipes them (app/NNToastLayer). The twin of
// ios/Runtime/Presentation/NNToast.swift (NNToasters and NNToastLayer.layout): JS renders an `nn-toaster` element,
// `display: none` in the page, holding
//   * the viewport: an empty element with `$nnToastViewport` {edge: "bottom" | "top", gap, peek, scale, origin, visible,
//     expanded, enter, fit, list: the config while the cards are in flow, UI SDK's <ol>}, styled by the app's CSS (Base
//     UI's Toast.Viewport classes; sonner's toaster box), laid out as the only item of a viewport-sized Yoga root: its
//     frame is where the stack sits;
//   * one card per toast, newest first, with `$nnToast` {id, swipe: ["down", "right"…], ending}: the app's markup and
//     CSS (shadcn's Base UI toast; sonner's own look with the app's toastOptions), each card the item of a Yoga root of
//     the viewport's width, its own positioning replaced by the stack's (`adjust`: main moves it).
// Events to JS, dispatched on the nn-toaster after main reports them (main → nn-core): toastSwipe {id, direction},
// toastClosed {id} (its exit animation ended), toastInteract {active} (a finger is on a toast: timers pause), toastTap
// {id | null} (a tap on a toast outside its buttons expands the stack, a touch elsewhere collapses it).

package dev.nextnative.dom

import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNTimingFunction
import java.util.IdentityHashMap

/** One toast card as main shows it (immutable once in a transaction). */
class NNToastSpec(
    @JvmField val id: String,
    /** The card's Yoga root (its view goes into the toast's slot). */
    @JvmField val root: NNBox,
    /** The card's height, px. */
    @JvmField val height: Int,
    /** Directions a swipe may dismiss it in ("down", "right", "top"…); empty: not swipeable (a loading toast). */
    @JvmField val swipe: List<String>,
    /** JS started its exit: null (not), "" (closed, timed out), or the direction it was swiped away in. */
    @JvmField val ending: String?,
    /** The card's CSS transition: the stack moves with it (seconds; 0 = at once: `transition: none`, reduced motion). */
    @JvmField val duration: Double,
    @JvmField val easing: NNTimingFunction,
)

/** The toasts of a document's toaster, laid out (px; the anchor in the viewport's coordinates). */
class NNToastStack(
    @JvmField val toasts: List<NNToastSpec>,
    /** The viewport element's frame: left, top, width, height (px). */
    @JvmField val anchor: IntArray,
    /** Bottom edge above a tab bar, in viewport pixels. Null when there is no bar. */
    @JvmField val barTop: Int?,
    @JvmField val bottom: Boolean,
    @JvmField val gap: Float,
    @JvmField val peek: Float,
    @JvmField val scale: Float,
    /** Collapsed cards scale about their edge-side middle (Base UI's `origin-bottom`), else about their center (sonner). */
    @JvmField val edgeOrigin: Boolean,
    @JvmField val visible: Int,
    /** How far beyond the edge a card comes in from, in its heights (sonner 1, Base UI 1.5). */
    @JvmField val enter: Float,
    @JvmField val expanded: Boolean,
    /** The viewport element's stack level in the page (level): a sheet whose parts stack at or above it covers the
     *  toasts, as the web paints a Drawer portaled after the toaster over a toast viewport of the same z-index
     *  (shadcn's Base UI toast, z-50); sonner's toaster (z-index 999999999) stays above. */
    @JvmField val z: Int,
)

class NNToasts internal constructor(private val document: NNDocument) {
    companion object {
        /** A box's stack level in the page's root stacking context, as toasts and sheets compare it: a positioned box's
         *  z-index, else 0 (`auto`). On a tie the sheet is above: its portal is appended to the body when it opens,
         *  after the toaster's. */
        internal fun level(s: NNComputedStyle): Int {
            val position = s[NNProp.position].keyword
            if (position == null || position == "static") return 0
            return (s[NNProp.zIndex].number ?: return 0).coerceIn(-2e9, 2e9).toInt()
        }

        private val NONE = NNStyleValue.Keyword("none")
        private val RELATIVE = NNStyleValue.Keyword("relative")
        /** A card's root: a block, the card in its block flow (its width the viewport's). */
        private val BLOCK_STYLE: NNComputedStyle by lazy {
            NNComputedStyle.initial.also {
                it[NNProp.display] = NNStyleValue.Keyword("block"); it[NNProp.boxSizing] = NNStyleValue.Keyword("border-box")
                // no borders: the initial widths are `medium` (3 px), which count only with a border style (the
                // resolver zeroes them for `border-style: none`); this style is not resolved
                for (p in arrayOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth)) it[p] = NNStyleValue.Num(0.0)
            }
        }
        /** What the stack replaces in a card's CSS (iOS NNToasters.adjust): its place, transform, animation, opacity and
         *  height (Base UI's `h-(--height)` and per-frame vars, which native does not set). */
        private val UNPOSITIONED = arrayOf(NNProp.top, NNProp.right, NNProp.bottom, NNProp.left, NNProp.marginTop, NNProp.marginRight,
            NNProp.marginBottom, NNProp.marginLeft, NNProp.zIndex, NNProp.transform, NNProp.translate, NNProp.rotate, NNProp.scale,
            NNProp.animationName, NNProp.opacity, NNProp.height, NNProp.minHeight, NNProp.maxHeight)
    }

    /** `nn-toaster` elements created in this document (the first one in the tree shows). */
    private val toasters = ArrayList<NNElement>()
    /** Each card's CSS transition (seconds, easing), read before `adjust` clears it. */
    private val timings = IdentityHashMap<NNElement, Pair<Double, NNTimingFunction>>()
    /** Cards whose CSS positions them itself (`position: absolute` / `fixed`, read before `adjust` clears it): the app's
     *  own pile (shadcn's), which a viewport's `list` config does not apply to. */
    private val positioned = IdentityHashMap<NNElement, Boolean>()
    /** A Yoga root per card, by toast id. */
    private val roots = HashMap<String, NNBox>()
    private var anchorRoot: NNBox? = null
    /** The last layout's stack (null: no toaster). */
    var stack: NNToastStack? = null
        private set
    /** The cards laid out last (the debugging dump), by toast id. */
    private val cards = LinkedHashMap<String, NNElement>()

    internal fun created(el: NNElement) {
        if (el.tag == "nn-toaster") toasters.add(el)
    }

    /** The toaster shown: the first one in the document's tree. */
    val toaster: NNElement?
        get() {
            toasters.removeAll { document.element(it.id) !== it }
            val root = document.root ?: return null
            return toasters.firstOrNull { t -> t.closest { it === root } != null }
        }

    /** A card's own positioning is replaced by the stack's: laid out unpositioned (its absolutely positioned parts, such
     *  as sonner's close button, still place against it), and main animates where it goes. */
    internal fun adjust(el: NNElement, s: NNComputedStyle) {
        // no transition (`transition: none`, `motion-reduce:transition-none`, sonner under reduced motion): no animation
        val none = s[NNProp.transitionProperty].keyword == "none"
        val duration = if (none) 0.0 else maxOf(0.0, s[NNProp.transitionDuration].let { d -> d.list?.mapNotNull { it.number }?.maxOrNull() ?: d.number } ?: 0.0)
        timings[el] = duration to NNTimingFunction.from(s[NNProp.transitionTimingFunction])
        val own = s[NNProp.position].keyword
        if (own == "absolute" || own == "fixed") positioned[el] = true else positioned.remove(el)
        s[NNProp.position] = RELATIVE
        for (p in UNPOSITIONED) s[p] = NNProp.initial[p.ordinal]
        s[NNProp.transitionProperty] = NONE
    }

    /** After the page's layout (NNDocument.flush): the viewport's frame and every card at the viewport's width. */
    internal fun layout() {
        val toaster = toaster
        if (toaster == null) {
            if (roots.isNotEmpty()) dropAll()
            stack = null
            return
        }
        val found = ArrayList<NNElement>()
        val viewport = collect(toaster, found)
        val w = document.env.width.toFloat()
        // Keep the viewport's CSS gap above a bottom tab bar, as on iOS.
        val bar = document.sheets.tabBarHeight()
        val h = (document.env.height.toFloat() - bar).coerceAtLeast(0f)
        val vh = document.env.height
        // the viewport: an empty `position: fixed` box placed by the app's CSS in the viewport
        var anchor = floatArrayOf(16f, h - 16f, maxOf(0f, w - 32f), 0f)
        if (viewport?.style != null && viewport.style?.display != "none") {
            val box = document.ensureBox(viewport)
            document.sync(viewport, box, NNYoga.Placement(viewportHeight = vh), true)
            val r = anchorRoot ?: NNBox(NNBox.Kind.CONTAINER, null, false, document).also { anchorRoot = it }
            r.setItems(listOf(box))
            NNYogaNative.set(r.yoga, NNYogaNative.SET_WIDTH, 0, w)
            NNYogaNative.set(r.yoga, NNYogaNative.SET_HEIGHT, 0, h)
            NNYogaNative.calculate(r.yoga, w, h)
            r.applyLayout()
            anchor = box.layoutFrame.copyOf()
            viewport.style?.let { centre(it, anchor, w, h) }
        }
        var width = anchor[2]
        val d = document.density
        val base = viewport?.props?.get("\$nnToastViewport")?.obj ?: emptyMap()
        // `list` (UI SDK's <ol>, web.css's toast-list): its config when the cards are in the list's flow; cards the app's
        // CSS positions itself (shadcn's `absolute` pile on UI SDK) keep the viewport's pile (iOS NNToastLayer.layout)
        val list = base["list"]?.obj
        val config = if (list != null && found.isNotEmpty() && positioned[found[0]] != true) base + list else base
        val expanded = config["expanded"]?.bool == true
        class Laid(val el: NNElement, val id: String, val root: NNBox, val box: NNBox, val ending: String?)
        val laid = ArrayList<Laid>()
        cards.clear()
        for (el in found) {
            val id = id(el) ?: continue
            if (cards.containsKey(id)) continue
            cards[id] = el
            val root = roots.getOrPut(id) { NNBox(NNBox.Kind.CONTAINER, null, false, document) }
            val box = document.ensureBox(el)
            val mark = document.inlineBlockCount()
            document.sync(el, box, NNYoga.Placement(inBlockFlow = true, viewportHeight = vh), true)
            val blocks = document.takeInlineBlocks(mark) // the card's inline-blocks are aligned once it is laid out
            if (root.style == null) root.apply(BLOCK_STYLE, NNYoga.Placement(isRoot = true, viewportHeight = vh))
            root.setItems(listOf(box))
            NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, 0f)
            layoutRoot(root, width)
            val lines = NNIntrinsic.LineAlignment(blocks) // inline-blocks alone on their lines, as in the document
            while (lines.next()) layoutRoot(root, width)
            val ending = el.props["\$nnToast"]?.obj?.get("ending")?.let { v -> v.string ?: if (v.bool == true) "" else null }
            laid.add(Laid(el, id, root, box, ending))
        }
        // `fit` (UI SDK's toast list: a shrink-to-fit <ol> at the region's start): the cards as wide as the widest one's
        // max-content, at most the viewport's width (iOS NNToastLayer.layout)
        val live = laid.filter { it.ending == null }
        if (config["fit"]?.bool == true && live.isNotEmpty()) {
            var widest = 0f
            val frame = FloatArray(16)
            for (c in live) {
                NNYogaNative.set(c.root.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
                NNYogaNative.calculate(c.root.yoga, Float.NaN, Float.NaN)
                NNYogaNative.layout(c.root.yoga, frame)
                widest = maxOf(widest, frame[2])
            }
            width = minOf(width, Math.ceil(widest.toDouble()).toFloat())
            anchor[2] = width
            for (c in live) layoutRoot(c.root, width)
        }
        // collapsed, the cards behind the front one are as tall as it (sonner's and Base UI's
        // `height: var(--front-toast-height)`): their box shows below the front card of a top stack too
        val front = laid.firstOrNull { it.ending == null }
        if (!expanded && front != null) {
            val fh = front.box.layoutFrame[3]
            for (c in laid) if (c !== front && c.ending == null && c.box.layoutFrame[3] < fh) {
                NNYogaNative.set(c.box.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, fh)
                layoutRoot(c.root, width)
            }
        }
        val specs = ArrayList<NNToastSpec>()
        for (c in laid) {
            val cfg = c.el.props["\$nnToast"]?.obj ?: emptyMap()
            val swipe = cfg["swipe"]?.array?.mapNotNull { it.string } ?: emptyList()
            val timing = timings[c.el] ?: (0.4 to NNTimingFunction.ease)
            specs.add(NNToastSpec(c.id, c.root, Math.round(c.box.layoutFrame[3] * d), swipe, c.ending, timing.first, timing.second))
        }
        // cards that went (JS removed them without an exit, or after it): main lets what it shows go
        for ((id, root) in roots.entries.toList()) if (!cards.containsKey(id)) {
            roots.remove(id)
            root.setItems(emptyList())
            document.releaseLater(root)
        }
        timings.keys.removeAll { document.element(it.id) !== it }
        positioned.keys.removeAll { document.element(it.id) !== it }
        fun num(k: String, fallback: Double) = config[k]?.number ?: fallback
        stack = NNToastStack(specs,
            intArrayOf(Math.round(anchor[0] * d), Math.round(anchor[1] * d), Math.round(anchor[2] * d), Math.round(anchor[3] * d)),
            barTop = if (bar > 0) Math.round(h * d) else null,
            bottom = config["edge"]?.string != "top", gap = (num("gap", 14.0) * d).toFloat(), peek = (num("peek", 14.0) * d).toFloat(),
            scale = num("scale", 0.05).toFloat(), edgeOrigin = config["origin"]?.string == "edge", visible = num("visible", 3.0).toInt(),
            enter = num("enter", 1.0).toFloat(), expanded = expanded, z = viewport?.style?.let { level(it) } ?: 0)
    }

    /** CSS centres an absolutely positioned box between its two insets when both its margins on that axis are auto
     *  (CSS 2.1 §10.3.7, §10.6.4: shadcn's toast viewport `inset-x-4 mx-auto max-w-sm` on a phone wider than the
     *  max-width); Yoga takes the auto margins as 0 and leaves it at the start inset. `f`: its frame (px of the
     *  viewport `w` × `h`, Yoga's), moved in place. iOS NNToastLayer.centre. */
    private fun centre(s: NNComputedStyle, f: FloatArray, w: Float, h: Float) {
        fun auto(p: NNProp) = s[p].keyword == "auto"
        fun px(p: NNProp, basis: Float): Float? = when (val v = s[p]) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Percent -> (v.value / 100 * basis).toFloat()
            is NNStyleValue.Keyword -> NNYoga.calcPx(v.value)?.toFloat()
            else -> null
        }
        val position = s[NNProp.position].keyword
        if (position != "fixed" && position != "absolute") return
        if (auto(NNProp.marginLeft) && auto(NNProp.marginRight)) {
            val end = px(NNProp.right, w)
            if (end != null && !auto(NNProp.left)) { val free = w - end - (f[0] + f[2]); if (free > 0) f[0] += free / 2 }
        }
        if (auto(NNProp.marginTop) && auto(NNProp.marginBottom)) {
            val end = px(NNProp.bottom, h)
            if (end != null && !auto(NNProp.top)) { val free = h - end - (f[1] + f[3]); if (free > 0) f[1] += free / 2 }
        }
    }

    private fun layoutRoot(root: NNBox, width: Float) {
        NNYogaNative.set(root.yoga, NNYogaNative.SET_WIDTH, 0, width)
        NNYogaNative.calculate(root.yoga, width, Float.NaN)
        root.applyLayout()
    }

    /** The viewport (the first `$nnToastViewport` element) and the cards under the toaster (a card's content is not
     *  searched). */
    private fun collect(el: NNElement, cards: ArrayList<NNElement>, viewport0: NNElement? = null): NNElement? {
        var viewport = viewport0
        for (c in el.children) {
            if (c.isText) continue
            if (c.props["\$nnToast"] != null) {
                if (c.style?.display != "none") cards.add(c)
            } else if (c.props["\$nnToastViewport"] != null) {
                if (viewport == null) viewport = c
            } else {
                viewport = collect(c, cards, viewport)
            }
        }
        return viewport
    }

    private fun id(el: NNElement): String? {
        val v = el.props["\$nnToast"]?.obj?.get("id") ?: return null
        return v.string ?: v.number?.let { if (it == Math.floor(it)) it.toLong().toString() else it.toString() }
    }

    /** Debugging dump (NNScreen.dump): the cards laid out, by id, with their roots. */
    fun dumpCards(): List<Pair<String, NNBox>> = cards.keys.mapNotNull { id -> roots[id]?.let { id to it } }

    // MARK: events from main (nn-core)

    /** Dispatches a toast event on the toaster (JS commits inside the call). */
    fun send(event: String, payload: Map<String, Any?>) {
        val el = toaster ?: return
        document.dispatch(event, el, payload, bubbles = false)
    }

    /** A tap on a toast: its buttons and links get their click (NNInput); a tap anywhere else on it expands the stack. */
    fun tapped(id: String, target: NNElement?) {
        if (target != null && target.closest { pressable(it) } != null) return
        send("toastTap", mapOf("id" to id))
    }

    private fun pressable(e: NNElement): Boolean = (e.tag == "a" && e.href != null) || e.tag == "button" ||
        e.props["role"]?.string == "button" || e.props["\$events"]?.array?.any { it.string == "onClick" } == true

    private fun dropAll() {
        for (root in roots.values) { root.setItems(emptyList()); document.releaseLater(root) }
        roots.clear()
        cards.clear()
    }

    fun dispose() {
        for (root in roots.values) root.release()
        roots.clear()
        anchorRoot?.release()
        anchorRoot = null
        cards.clear()
        toasters.clear()
    }
}

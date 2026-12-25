// View transitions (React 19.3's <ViewTransition>, CSS View Transitions 1/2 as Chrome runs them
// , SPEC §10.4): the twin of ios/Runtime/Render/NNViewTransition.swift.
//
// nn-core names what a commit animates with React's rules (`<nn-vt>` boundaries from Flight: enter / exit / share /
// update with their props' classes for the transition's types; island elements React named, `$nnVTName`; elements the
// CSS names once one does), pairs the old and the new state by name and builds the overlay: a small document of the
// overlay's pseudo-elements (nn-vt-root > nn-vt-group > nn-vt-pair > nn-vt-old + nn-vt-new; compiler selectors.ts
// VT_TAGS) styled by the app's style table with Chrome's UA rules (ua.ts UA_VT_CSS), so the app's ::view-transition-*
// rules, @keyframes, var()s and @media (prefers-reduced-motion) run on the existing animation engine; no JavaScript per
// frame. Main shows it above the page: each old / new image is a mirror that draws its element's own view, scaled to the
// image's box, every frame, while that view is invisible in place (so it is left out of a named ancestor's image, as
// Chrome paints nested names apart, and hit testing skips it). A navigation's old page is still there (screens stack:
// it is frozen below), so its views are drawn as they are; an in-place commit (an island's transition, a streamed
// reveal) draws pictures of the old state taken on main before its mutations are mounted. The new state stays live.
// Nothing named → null: the navigation keeps its native animation.

package dev.nextnative.render

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.flight.FlightTreeBuilder
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import java.util.IdentityHashMap

class NNViewTransition private constructor(val types: List<String>) {
    private class Named(val el: NNElement, val name: String, val classes: List<String>)
    /** One name's old or new state: its box (its view on main) and border box in the viewport (CSS px). */
    private class Shot(val name: String, val classes: List<String>, val box: NNBox, val frame: FloatArray, val order: Int, val el: NNElement) {
        @Volatile var bitmap: Bitmap? = null
    }

    private val autoNames = IdentityHashMap<NNElement, String>()
    private val paired = HashSet<String>()
    private var deleted: ((NNElement) -> Boolean)? = null
    private var inserted: ((NNElement) -> Boolean)? = null
    private var insertedIds: Set<String>? = null
    private var old: List<Shot> = emptyList()

    // MARK: React's naming rules (react-dom-client: commitExitViewTransitions, commitEnterViewTransitions, …)

    /** `getClassNameByType`: a class (or `none`) for the active types, else the value as given. */
    private fun byType(value: NNValue?): String? = when (value) {
        is NNValue.Str -> value.value
        is NNValue.Obj -> {
            var name: String? = null
            var none = false
            for (t in types) {
                val m = (value.members[t] as? NNValue.Str)?.value ?: continue
                if (m == "none") { none = true; break }
                name = if (name == null) m else "$name $m"
            }
            if (none) "none" else name ?: (value.members["default"] as? NNValue.Str)?.value
        }
        else -> null
    }

    /** `getViewTransitionClassName`: "none" (no animation), null (auto: Chrome's default), or the classes. */
    private fun className(props: Map<String, NNValue>, event: String): String? {
        val d = byType(props["default"])
        val e = byType(props[event])
        if (e == null) return if (d == "auto") null else d
        return if (e == "auto") null else e
    }

    private fun name(b: NNElement): String = explicitName(b.props) ?: autoNames.getOrPut(b) { "-nn-vt-auto-${++autoCounter}" }

    /** Names the hosts of `b` (`name`, `name_1`, … as React suffixes them). */
    private fun apply(b: NNElement, name: String, cls: String?, out: MutableList<Named>, stopAtNested: Boolean = false): Boolean {
        val hs = ArrayList<NNElement>()
        hosts(b, stopAtNested, hs)
        val classes = cls?.split(' ')?.filter { it.isNotEmpty() } ?: emptyList()
        hs.forEachIndexed { i, h -> out.add(Named(h, if (i == 0) name else "${name}_$i", classes)) }
        return hs.isNotEmpty()
    }

    /** Whether the walk for exits and enters goes into `el`: a navigation's page only through our wrappers (only the
     *  boundaries at the root of the page's content exit or enter, as Chrome does with Next; named ones anywhere pair),
     *  an in-place render anywhere (iOS NNViewTransition.descends). */
    private fun descends(el: NNElement) = deleted != null || el.tag in NNElement.WRAPPER_TAGS

    private fun exits(el: NNElement, appearing: Set<String>, out: MutableList<Named>) {
        for (c in el.children) {
            if (c.isText) continue
            if (c.tag != "nn-vt" || deleted?.invoke(c) == false) { if (descends(c)) exits(c, appearing, out); continue }
            val n = name(c)
            val pair = explicitName(c.props) != null && n in appearing && n !in paired
            val cls = className(c.props, if (pair) "share" else "exit")
            if (cls != "none" && apply(c, n, cls, out) && pair) paired.add(n)
            boundaries(c, true) { b ->
                val bn = explicitName(b.props)
                if (bn != null && bn in appearing && bn !in paired) {
                    val bc = className(b.props, "share")
                    if (bc != "none" && apply(b, bn, bc, out)) paired.add(bn)
                }
            }
        }
    }

    /** Named boundaries anywhere in a deleted subtree that pair with an inserted one (`commitDeletedPairViewTransitions`). */
    private fun deletedPairs(el: NNElement, appearing: Set<String>, out: MutableList<Named>) {
        boundaries(el, true) { b ->
            val bn = explicitName(b.props)
            if (bn != null && bn in appearing && bn !in paired && deleted?.invoke(b) != false) {
                val bc = className(b.props, "share")
                if (bc != "none" && apply(b, bn, bc, out)) paired.add(bn)
            }
        }
    }

    /** Named boundaries anywhere in an inserted subtree that paired (`commitAppearingPairViewTransitions`). */
    private fun appearingPairs(el: NNElement, out: MutableList<Named>) {
        boundaries(el, true) { b ->
            val bn = explicitName(b.props)
            if (bn != null && bn in paired && inserted?.invoke(b) != false) {
                val bc = className(b.props, "share")
                if (bc != "none") apply(b, bn, bc, out)
            }
        }
    }

    private fun enters(el: NNElement, out: MutableList<Named>) {
        for (c in el.children) {
            if (c.isText) continue
            if (c.tag != "nn-vt" || inserted?.invoke(c) == false) { if (descends(c)) enters(c, out); continue }
            val n = name(c)
            val isPaired = explicitName(c.props) != null && n in paired
            val cls = className(c.props, if (isPaired) "share" else "enter")
            if (cls != "none") apply(c, n, cls, out)
            boundaries(c, true) { b ->
                val bn = explicitName(b.props)
                if (bn != null && bn in paired) {
                    val bc = className(b.props, "share")
                    if (bc != "none") apply(b, bn, bc, out)
                }
            }
        }
    }

    /** The persisting boundaries around `el` (a layout's) animated as updates, named by their place among the
     *  boundaries (the same one in the old and the new screen's document pairs with itself). */
    private fun updates(el: NNElement?, out: MutableList<Named>) {
        var p = el?.parent
        val list = ArrayList<NNElement>()
        while (p != null) { if (p.tag == "nn-vt") list.add(p); p = p.parent }
        if (list.isEmpty()) return
        var root: NNElement = el!!
        while (true) root = root.parent ?: break
        val ids = IdentityHashMap<NNElement, String>()
        identities(root, "", HashMap()) { e, id -> ids[e] = id }
        for (b in list) {
            val cls = className(b.props, "update")
            if (cls != "none") apply(b, explicitName(b.props) ?: "-nn-vt-u-${ids[b].hashCode().toUInt()}", cls, out, stopAtNested = true)
        }
    }

    // MARK: Capture (nn-core)

    private fun shots(named: List<Named>, document: NNDocument, viewport: Boolean): List<Shot> {
        val out = ArrayList<Shot>()
        val seen = HashSet<String>()
        named.forEachIndexed { i, n ->
            if (n.name in seen) return@forEachIndexed
            val box = n.el.box ?: return@forEachIndexed
            if (box.isReleased) return@forEachIndexed
            val f = dev.nextnative.forms.NNFormsBridge.viewportFrame(n.el, document) ?: return@forEachIndexed
            if (f[2] <= 0f && f[3] <= 0f) return@forEachIndexed
            if (viewport && !intersects(f, document)) return@forEachIndexed
            seen.add(n.name)
            out.add(Shot(n.name, n.classes, box, f, i, n.el))
        }
        return out
    }

    private fun intersects(f: FloatArray, d: NNDocument): Boolean =
        f[0] < d.env.width && f[1] < d.env.height && f[0] + f[2] > 0 && f[1] + f[3] > 0

    // MARK: The overlay (built on nn-core, shown on main)

    private class Group(val name: String, val old: Shot?, val new: Shot?) {
        var groupEl: NNElement? = null
        var pairEl: NNElement? = null
        var oldEl: NNElement? = null
        var newEl: NNElement? = null
    }

    /** Builds the overlay document from the pairs and hands it to main (`show`: the caller's switch of what the page
     *  shows, run in the same frame the overlay appears). */
    private fun build(page: NNDocument, new: List<Shot>, show: (() -> Unit)?, done: (() -> Unit)?) {
        val newByName = new.associateBy { it.name }
        val groups = ArrayList<Group>()
        for (o in old.sortedBy { it.order }) groups.add(Group(o.name, o, newByName[o.name]))
        for (n in new) if (old.none { it.name == n.name }) groups.add(Group(n.name, null, n))
        if (groups.isEmpty()) { main.post { show?.invoke(); done?.invoke() }; return }
        val env = page.env.copy()
        val doc = NNDocument(page.styles, page.fonts, env)
        doc.schedule = { r -> NNCore.post(r) }
        doc.scheduleAfter = { ms, r -> NNCore.postDelayed(r, ms) }
        doc.postFrame = { r -> Choreographer.getInstance().postFrameCallback { r() } }
        val runner = Runner(doc, groups, page.density, show, done)
        doc.onTransaction = { t -> main.post { runner.apply(t) } }
        val root = doc.createElement("nn-vt-doc")
        root.nativeVars = page.root?.style?.inheritedVars ?: emptyMap() // the root's custom properties, as pseudo-elements inherit them
        doc.setRoot(root)
        val vroot = doc.createElement("nn-vt-root")
        doc.append(vroot, root)
        runner.root = vroot
        fun px(v: Float) = "${v.toDouble()}px"
        for (g in groups) {
            val o = g.old
            val n = g.new
            val classes = ArrayList<String>()
            classes.add("-nn-vtn-${g.name}")
            for (c in n?.classes ?: o?.classes ?: emptyList()) classes.add("-nn-vtc-$c")
            if (o != null && n != null) {
                classes.add("-nn-vt-both")
                if (o.frame[2] != n.frame[2] || o.frame[3] != n.frame[3]) classes.add("-nn-vt-resize")
            }
            val props = mapOf<String, NNValue>("className" to NNValue.Str(classes.joinToString(" ")))
            val group = doc.createElement("nn-vt-group", props)
            val to = n?.frame ?: o!!.frame
            val from = o?.frame ?: to
            group.nativeVars = mapOf("--nn-vt-w" to px(to[2]), "--nn-vt-h" to px(to[3]), "--nn-vt-t" to "translate(${px(to[0])}, ${px(to[1])})",
                "--nn-vt-w0" to px(from[2]), "--nn-vt-h0" to px(from[3]), "--nn-vt-t0" to "translate(${px(from[0])}, ${px(from[1])})")
            val pair = doc.createElement("nn-vt-pair", props)
            group.nativeDecls = listOf(PAUSED)
            pair.nativeDecls = listOf(PAUSED)
            doc.append(group, vroot)
            doc.append(pair, group)
            g.groupEl = group
            g.pairEl = pair
            fun image(tag: String, s: Shot): NNElement {
                val el = doc.createElement(tag, props)
                // a replaced element's natural aspect (`width: 100%; height: auto`)
                el.nativeDecls = listOfNotNull(PAUSED, if (s.frame[2] > 0 && s.frame[3] > 0) NNDecl(NNProp.aspectRatio, NNStyleValue.Num((s.frame[2] / s.frame[3]).toDouble())) else null)
                doc.append(el, pair)
                return el
            }
            if (o != null) g.oldEl = image("nn-vt-old", o)
            if (n != null) g.newEl = image("nn-vt-new", n)
        }
        doc.flush()
        val end = groups.flatMap { listOfNotNull(it.groupEl, it.pairEl, it.oldEl, it.newEl) }.maxOfOrNull { animationEnd(it.style, page.styles) } ?: 0.0
        runner.endMs = (end * 1000).toLong() + 16
    }

    /** Main: the overlay over the page, the mirrors in its images, the originals invisible meanwhile. */
    private inner class Runner(val doc: NNDocument, val groups: List<Group>, val density: Float, val show: (() -> Unit)?, val done: (() -> Unit)?) {
        var root: NNElement? = null
        /** When every animation of the overlay has ended (ms after it shows); -1 until nn-core computed it. */
        @Volatile var endMs = -1L
        /** The overlay is up on main but its animations still wait for the resume (`PAUSED`) to come back mounted. */
        private var resuming = false
        private var mounter: NNMounter? = null
        private var host: FrameLayout? = null
        private val hidden = ArrayList<Pair<View, Int>>()
        private val mirrors = ArrayList<Mirror>()
        private var drawn: List<View> = emptyList()
        private var started = 0L
        private var ended = false
        private val frame = object : Choreographer.FrameCallback {
            override fun doFrame(t: Long) {
                if (ended) return
                for (m in mirrors) m.follow()
                if (dev.nextnative.app.NNDiagnostics.ON && trace && !resuming) traceFrame() // (the clock starts with the resumed animations)
                val end = endMs
                if (end >= 0 && android.os.SystemClock.uptimeMillis() - started >= end) return finish()
                Choreographer.getInstance().postFrameCallback(this)
            }
        }

        fun apply(t: NNMountTransaction) {
            if (ended) return
            val first = mounter == null
            val m = mounter ?: NNMounter(overlayParent?.context ?: return finish(), density).also { mounter = it }
            m.apply(t)
            if (!first) {
                // the resumed animations are mounted: the transition's clock starts now (nn-core's layout animations of the
                // groups and main's opacity / transform ones together)
                if (resuming) { resuming = false; started = android.os.SystemClock.uptimeMillis() }
                return
            }
            val parent = overlayParent ?: return finish()
            val rootBox = t.root ?: return finish()
            val h = object : FrameLayout(parent.context) {
                // `::view-transition { pointer-events: none }` (the guide's recipe): touches reach the page
                override fun dispatchTouchEvent(ev: android.view.MotionEvent) = root?.style?.get(NNProp.pointerEvents)?.keyword != "none"
            }
            host = h
            drawn = groups.flatMap { listOfNotNull(it.old?.takeIf { o -> o.bitmap == null }, it.new) }.mapNotNull { it.box.view }
            mirrored = drawn // (before `show` hides the leaving page)
            show?.invoke() // (the screens switch first: the overlay goes above them)
            val origin = overlayOrigin()
            parent.addView(h, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            val rv = m.viewFor(rootBox)
            (rv.parent as? ViewGroup)?.removeView(rv)
            h.addView(rv)
            rv.translationX = origin[0]
            rv.translationY = origin[1]
            for (g in groups) {
                g.old?.let { s -> mirror(g.oldEl, s, s.bitmap) }
                g.new?.let { s -> mirror(g.newEl, s, null) }
            }
            for (g in groups) {
                for (s in listOfNotNull(g.old, g.new)) {
                    val v = s.box.view ?: continue
                    if (hidden.none { it.first === v }) { hidden.add(v to v.visibility); v.visibility = View.INVISIBLE }
                }
            }
            running?.finish()
            running = this
            if (trace) android.util.Log.i("next-native-vt", "NNVT start types ${types.joinToString(" ")} groups ${groups.joinToString(" ") { it.name }}")
            started = android.os.SystemClock.uptimeMillis()
            resuming = true
            NNCore.post { // every overlay element was built paused at its first frame: they all start together now
                for (g in groups) for (el in listOfNotNull(g.groupEl, g.pairEl, g.oldEl, g.newEl)) el.nativeDecls = el.nativeDecls.filter { it !== PAUSED }
                root?.let { doc.markSubtreeDirty(it) }
                doc.flush()
            }
            Choreographer.getInstance().postFrameCallback(frame)
        }

        private fun mirror(el: NNElement?, s: Shot, bitmap: Bitmap?) {
            val box = el?.box ?: return
            val holder = mounter?.viewFor(box) ?: return
            val target = s.box.view ?: if (bitmap == null) return else null
            val mv = Mirror(holder.context, target, bitmap, s.frame[2] * density, s.frame[3] * density)
            holder.addView(mv)
            mirrors.add(mv)
            mv.follow()
        }

        fun finish() {
            if (ended) return
            ended = true
            if (mirrored === drawn) mirrored = emptyList() // (else a newer transition's)
            Choreographer.getInstance().removeFrameCallback(frame)
            for ((v, vis) in hidden) v.visibility = vis
            hidden.clear()
            host?.let { (it.parent as? ViewGroup)?.removeView(it) }
            host = null
            if (running === this) running = null
            done?.invoke()
            if (trace) android.util.Log.i("next-native-vt", "NNVT end")
        }

        private fun traceFrame() {
            val t = (android.os.SystemClock.uptimeMillis() - started) / 1000.0
            for (g in groups) {
                val gv = g.groupEl?.box?.view ?: continue
                val o = g.oldEl?.box?.view?.alpha?.let { "%.3f".format(it) } ?: "-"
                val n = g.newEl?.box?.view?.alpha?.let { "%.3f".format(it) } ?: "-"
                val m = FloatArray(9).also { (gv.animationMatrix ?: android.graphics.Matrix()).getValues(it) } // the CSS transform (NNAnimator)
                val x = (gv.left + gv.translationX + m[android.graphics.Matrix.MTRANS_X]) / density
                val y = (gv.top + gv.translationY + m[android.graphics.Matrix.MTRANS_Y]) / density
                android.util.Log.i("next-native-vt", "NNVT t=%.4f %s group %.1f %.1f %.1f %.1f old %s new %s".format(t, g.name, x, y, gv.width / density, gv.height / density, o, n))
            }
        }
    }

    /** `::view-transition-old` / `-new`: its element's view (or the old state's picture) drawn scaled to the image's box. */
    private class Mirror(context: Context, val target: View?, val bitmap: Bitmap?, val naturalW: Float, val naturalH: Float) : View(context) {
        fun follow() {
            val p = parent as? View ?: return
            if (width != p.width || height != p.height) layout(0, 0, p.width, p.height)
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            if (naturalW <= 0f) return
            val s = width / naturalW
            canvas.save()
            canvas.scale(s, s)
            if (bitmap != null) canvas.drawBitmap(bitmap, 0f, 0f, null) else target?.draw(canvas)
            canvas.restore()
        }
    }

    companion object {
        /** The transition types of the next navigation (an island's Link `transitionTypes`, `router.push(href, {transitionTypes})`). */
        @Volatile @JvmStatic var pendingTypes: List<String>? = null
        /** `--ez NNViewTransitions false`: never (measurements, the zero-cost A/B). */
        @JvmField var enabled = true
        /** `--ez NNVTBack true`: going back plays the reverse view transition. Off by default: Chrome with Next plays none
         *  on a history back (React commits a popstate synchronously: no view transition), so back keeps the native pop. */
        @JvmField var animatesBack = false
        /** `--ez NNVTTrace true`: logs every frame's overlay geometry (logcat next-native-vt `NNVT t=…`). */
        @JvmField var trace = false
        /** Main: the parent the overlay goes in (the navigator's container) and where the page's viewport starts in it (px). */
        @JvmStatic var overlayParent: ViewGroup? = null
        @JvmStatic var overlayOrigin: () -> FloatArray = { floatArrayOf(0f, 0f) }

        /** Main: ends the running transition at once (a navigation during one). */
        @JvmStatic fun finishRunning() { running?.finish() }
        private var running: Runner? = null
        /** The views the running transition draws in its overlay each frame: INVISIBLE in place, their animations go on
         *  (NNAnimator.inSight). */
        @Volatile var mirrored: List<View> = emptyList()
            private set
        /** Overlay elements are built paused (their first frame) until main shows them (Runner.apply). */
        private val PAUSED = NNDecl(NNProp.animationPlayState, NNStyleValue.Lst(listOf(NNStyleValue.Keyword("paused"))))
        private var autoCounter = 0
        private val mainHandler = Handler(Looper.getMainLooper())
        private val main get() = mainHandler

        private fun explicitName(props: Map<String, NNValue>): String? =
            (props["name"] as? NNValue.Str)?.value?.takeIf { it != "auto" }

        /** The host instances of a boundary: its nearest elements (through `nn-*` wrappers and, unless `stopAtNested`,
         *  nested boundaries), as `applyViewTransitionToHostInstances`. */
        private fun hosts(el: NNElement, stopAtNested: Boolean, out: MutableList<NNElement>) {
            for (c in el.children) {
                if (c.isText) continue
                if (c.tag == "nn-vt") { if (!stopAtNested) hosts(c, false, out) }
                else if (c.tag in NNElement.WRAPPER_TAGS) hosts(c, stopAtNested, out)
                else out.add(c)
            }
        }

        private fun boundaries(el: NNElement, nested: Boolean, visit: (NNElement) -> Unit) {
            for (c in el.children) {
                if (c.isText) continue
                if (c.tag == "nn-vt") { visit(c); if (nested) boundaries(c, true, visit) } else boundaries(c, nested, visit)
            }
        }

        /** Elements the CSS names (`view-transition-name`), or an island's React names (`$nnVTName`). */
        private fun styled(root: NNElement?, out: MutableList<Named>) {
            val stack = ArrayList<NNElement>()
            root?.let { stack.add(it) }
            while (stack.isNotEmpty()) {
                val el = stack.removeAt(stack.size - 1)
                if (el.isText) continue
                val rn = (el.props["\$nnVTName"] as? NNValue.Str)?.value
                if (rn != null) {
                    out.add(Named(el, rn, (el.props["\$nnVTClass"] as? NNValue.Str)?.value?.split(' ')?.filter { it.isNotEmpty() } ?: emptyList()))
                } else {
                    val s = el.style
                    val n = s?.get(NNProp.viewTransitionName)?.keyword
                    if (s != null && n != null && n != "none" && n != "auto" && n != "match-element") {
                        val c = s[NNProp.viewTransitionClass].keyword ?: "none"
                        out.add(Named(el, n, if (c == "none") emptyList() else c.split(' ').filter { it.isNotEmpty() }))
                    }
                }
                for (i in el.children.indices.reversed()) stack.add(el.children[i])
            }
        }

        /** A boundary's identity among the boundaries of a tree: its ancestors', then its key, else its name, else its
         *  props with its rank among siblings that have the same ones (iOS NNViewTransition.identity). */
        private fun identity(props: Map<String, NNValue>): String {
            (props["key"] as? NNValue.Str)?.let { return "k:" + it.value }
            explicitName(props)?.let { return "n:$it" }
            return "p:" + props.entries.filter { it.key != "key" }.joinToString(",") { "${it.key}=${it.value}" }
        }

        private fun identities(el: NNElement, parent: String, counts: HashMap<String, Int>, visit: (NNElement, String) -> Unit) {
            for (c in el.children) {
                if (c.isText) continue
                if (c.tag == "nn-vt") {
                    val sig = parent + "/" + identity(c.props)
                    val n = counts[sig] ?: 0
                    counts[sig] = n + 1
                    visit(c, "$sig#$n")
                    identities(c, "$sig#$n", HashMap(), visit)
                } else identities(c, parent, counts, visit)
            }
        }

        private fun identities(nodes: List<NNNode>, parent: String, counts: HashMap<String, Int>, visit: (Map<String, NNValue>, String) -> Unit) {
            for (node in nodes) {
                when (node) {
                    is NNNode.Element -> if (node.tag == "nn-vt") {
                        val sig = parent + "/" + identity(node.props)
                        val n = counts[sig] ?: 0
                        counts[sig] = n + 1
                        visit(node.props, "$sig#$n")
                        identities(node.children, "$sig#$n", HashMap(), visit)
                    } else identities(node.children, parent, counts, visit)
                    is NNNode.Client -> identities(node.children, parent, counts, visit)
                    is NNNode.Suspense -> identities(if (dev.nextnative.dom.NNTreeRenderer.isComplete(node.children)) node.children else node.fallback, parent, counts, visit)
                    else -> {}
                }
            }
        }

        /** The route segments of a document (`nn-segment` of the `children` slot, outermost first). */
        private fun segments(root: NNElement?): List<NNElement> {
            val out = ArrayList<NNElement>()
            fun walk(el: NNElement) {
                for (c in el.children) {
                    if (c.isText) continue
                    if (c.tag == "nn-segment" && (c.props["slot"] as? NNValue.Str)?.value == "children") { out.add(c); walk(c); return }
                    walk(c)
                }
            }
            root?.let { walk(it) }
            return out
        }

        private fun sameSegment(a: NNElement, b: NNElement) =
            a.props["segment"] == b.props["segment"] && a.props["param"] == b.props["param"] && a.props["depth"] == b.props["depth"]

        private fun animationEnd(s: NNComputedStyle?, table: NNStyleTable): Double {
            val names = s?.get(NNProp.animationName)?.list ?: return 0.0
            val durations = s[NNProp.animationDuration].list ?: emptyList()
            val delays = s[NNProp.animationDelay].list ?: emptyList()
            val counts = s[NNProp.animationIterationCount].list ?: emptyList()
            var end = 0.0
            names.forEachIndexed { i, n ->
                val k = n.keyword ?: return@forEachIndexed
                if (k == "none" || table.keyframes[k] == null) return@forEachIndexed
                val d = if (durations.isEmpty()) 0.0 else durations[i % durations.size].number ?: 0.0
                val delay = if (delays.isEmpty()) 0.0 else delays[i % delays.size].number ?: 0.0
                val c = if (counts.isEmpty()) 1.0 else counts[i % counts.size].number ?: 1.0
                end = maxOf(end, delay + d * (if (c.isFinite()) c else 1.0))
            }
            return end
        }

        private class IslandBoundary(val name: String, val props: Map<String, NNValue>, val hosts: List<NNElement>)

        /** nn-core: the named `<ViewTransition>`s of the islands inside `root` (their React trees,
         *  `__nnViewTransitionBoundaries`), asked only when `root` has islands (iOS islandBoundaries). */
        private fun islandBoundaries(root: NNElement?, document: NNDocument): List<IslandBoundary> {
            if (root == null || !hasIslands(root)) return emptyList()
            val json = dev.nextnative.js.NNIslands.engine?.call("__nnViewTransitionBoundaries") as? String ?: return emptyList()
            val list = (try { dev.nextnative.model.NNJSON.parse(json) } catch (e: Exception) { null }) as? List<*> ?: return emptyList()
            fun value(v: Any?): NNValue? = when (v) {
                is String -> NNValue.Str(v)
                is Map<*, *> -> NNValue.Obj(v.entries.mapNotNull { (k, x) -> value(x)?.let { (k as String) to it } }.toMap())
                else -> null
            }
            return list.mapNotNull { b ->
                val m = b as? Map<*, *> ?: return@mapNotNull null
                val name = m["name"] as? String ?: return@mapNotNull null
                val hosts = ((m["ids"] as? List<*>) ?: emptyList<Any>()).mapNotNull { (it as? Number)?.let { id -> document.element(id.toInt()) } }
                    .filter { h -> h.closest { it === root } != null }
                if (hosts.isEmpty()) return@mapNotNull null
                val props = LinkedHashMap<String, NNValue>()
                value(m["share"])?.let { props["share"] = it }
                value(m["default"])?.let { props["default"] = it }
                IslandBoundary(name, props, hosts)
            }
        }

        private fun hasIslands(el: NNElement): Boolean = el.tag == "nn-island" || el.children.any { !it.isText && hasIslands(it) }

        private fun append(b: IslandBoundary, cls: String?, out: MutableList<Named>) {
            val classes = cls?.split(' ')?.filter { it.isNotEmpty() } ?: emptyList()
            b.hosts.forEachIndexed { i, h -> out.add(Named(h, if (i == 0) b.name else "${b.name}_$i", classes)) }
        }

        /** nn-core: a navigation from the screen showing `from` to the one showing `to` (both laid out; `from` stays as
         *  it is: screens stack). The segment the routes do not share leaves and comes (the layouts above it persist:
         *  their boundaries update); `show` switches the screens once the overlay is up, `done` when it ends. False when
         *  nothing animates: the caller keeps its native animation. */
        @JvmStatic
        fun navigation(from: NNDocument, to: NNDocument, types: List<String>, show: () -> Unit, done: () -> Unit): Boolean {
            if (!enabled || !FlightTreeBuilder.viewTransitionsSeen || from.root == null || to.root == null) return false
            val a = segments(from.root)
            val b = segments(to.root)
            var d = 0
            while (d < a.size && d < b.size && sameSegment(a[d], b[d])) d++
            val leaving = a.getOrNull(d) ?: from.root!!
            val entering = b.getOrNull(d) ?: to.root!!
            val vt = NNViewTransition(types)
            val appearing = HashSet<String>()
            var active = false
            boundaries(entering, true) { bd -> explicitName(bd.props)?.let { appearing.add(it) } }
            val enteringIslands = islandBoundaries(entering, to)
            for (b in enteringIslands) appearing.add(b.name)
            boundaries(entering, false) { bd -> if (vt.className(bd.props, "enter") != "none" || vt.className(bd.props, "share") != "none") active = true }
            val oldNames = ArrayList<Named>()
            vt.exits(leaving, appearing, oldNames)
            vt.deletedPairs(leaving, appearing, oldNames) // the named ones anywhere in it
            for (b in islandBoundaries(leaving, from)) if (b.name in appearing && b.name !in vt.paired) {
                val cls = vt.className(b.props, "share")
                if (cls != "none") { append(b, cls, oldNames); vt.paired.add(b.name) }
            }
            vt.updates(leaving, oldNames)
            if (oldNames.isEmpty() && !active) return false
            styled(from.root, oldNames)
            val newNames = ArrayList<Named>()
            vt.enters(entering, newNames)
            vt.appearingPairs(entering, newNames)
            for (b in enteringIslands) if (b.name in vt.paired) { // islands mounted in what came (a page shown again)
                val cls = vt.className(b.props, "share")
                if (cls != "none") append(b, cls, newNames)
            }
            vt.updates(entering, newNames)
            styled(to.root, newNames)
            vt.old = vt.shots(oldNames, from, viewport = true)
            vt.build(to, vt.shots(newNames, to, viewport = true), show, done)
            return true
        }

        /** nn-core, before an island's commit (op 9, phase 1): React named the old state's elements; main takes their
         *  pictures before the commit's mutations are mounted. */
        @JvmStatic
        fun beginIsland(document: NNDocument, types: List<String>): NNViewTransition? {
            if (!enabled) return null
            val vt = NNViewTransition(types)
            val names = ArrayList<Named>()
            styled(document.root, names)
            vt.old = vt.shots(names, document, viewport = false)
            vt.takePictures()
            return vt
        }

        /** nn-core, before a render that replaces a segment's content in place (a streamed payload, a refresh): the
         *  boundaries both trees have persist, the others are deleted / inserted (a Suspense reveal). */
        @JvmStatic
        fun beginReplace(document: NNDocument, current: NNElement?, incoming: List<NNNode>?): NNViewTransition? {
            if (!enabled || !FlightTreeBuilder.viewTransitionsSeen || current == null || incoming == null) return null
            val oldIds = IdentityHashMap<NNElement, String>()
            identities(current, "", HashMap()) { e, id -> oldIds[e] = id }
            val newIds = LinkedHashMap<String, Map<String, NNValue>>()
            identities(incoming, "", HashMap()) { p, id -> newIds[id] = p }
            val kept = oldIds.values.toSet().intersect(newIds.keys)
            if (oldIds.values.toSet() == kept && newIds.keys == kept) return null
            val vt = NNViewTransition(emptyList())
            vt.deleted = { e -> oldIds[e]?.let { it !in kept } ?: true }
            val ins = newIds.keys - kept
            val appearing = HashSet<String>()
            var active = false
            for (id in ins) {
                val p = newIds[id] ?: continue
                explicitName(p)?.let { appearing.add(it) }
                if (vt.className(p, "enter") != "none" || vt.className(p, "share") != "none") active = true
            }
            val names = ArrayList<Named>()
            vt.exits(current, appearing, names)
            vt.deletedPairs(current, appearing, names)
            if (names.isEmpty() && !active) return null
            vt.insertedIds = ins
            styled(document.root, names)
            vt.old = vt.shots(names, document, viewport = true)
            vt.takePictures()
            return vt
        }
    }

    /** Main, before the commit's mutations are mounted (posted from nn-core ahead of them): the old state's pictures. */
    private fun takePictures() {
        val shots = old
        main.post { for (s in shots) s.box.view?.let { v -> s.bitmap = NNViewSnapshot.take(v) } }
    }

    /** nn-core, after an in-place commit (laid out): names the new state (`entering`: the segment that came, null for an
     *  island's commit) and animates. */
    fun run(document: NNDocument, entering: NNElement?) {
        document.flush()
        val names = ArrayList<Named>()
        val ins = insertedIds
        if (ins != null && entering != null) {
            val ids = IdentityHashMap<NNElement, String>()
            identities(entering, "", HashMap()) { e, id -> ids[e] = id }
            inserted = { e -> ids[e]?.let { it in ins } ?: true }
            enters(entering, names)
            appearingPairs(entering, names)
        }
        styled(document.root, names)
        val new = shots(names, document, viewport = true)
        // an old-only name on an element still there: React named it, then cancelled it (an update that did not change);
        // Chrome hides that group, so it is none here (iOS NNViewTransition.run)
        val root = document.root
        if (root != null) old = old.filter { o -> new.any { it.name == o.name } || o.el.closest { it === root } == null }
        build(document, new, null, null)
    }
}

/** A picture of a view as it is drawn now (its display lists rendered on the GPU: hardware bitmaps draw too). */
object NNViewSnapshot {
    fun take(view: View): Bitmap? {
        val w = view.width
        val h = view.height
        if (w <= 0 || h <= 0) return null
        return try {
            val node = android.graphics.RenderNode("nn-vt")
            node.setPosition(0, 0, w, h)
            val c = node.beginRecording(w, h)
            view.draw(c)
            node.endRecording()
            render(node, w, h)
        } catch (e: Exception) {
            null
        }
    }

    /** `node` (a recording of views: their display lists) drawn on the GPU now, while its views are still there. */
    fun render(node: android.graphics.RenderNode, w: Int, h: Int): Bitmap? {
        return try {
            val reader = android.media.ImageReader.newInstance(w, h, android.graphics.PixelFormat.RGBA_8888, 1,
                android.hardware.HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE or android.hardware.HardwareBuffer.USAGE_GPU_COLOR_OUTPUT)
            val renderer = android.graphics.HardwareRenderer()
            renderer.setSurface(reader.surface)
            renderer.setContentRoot(node)
            renderer.createRenderRequest().setWaitForPresent(true).syncAndDraw()
            val image = reader.acquireNextImage()
            val buffer = image?.hardwareBuffer
            val bitmap = buffer?.let { Bitmap.wrapHardwareBuffer(it, android.graphics.ColorSpace.get(android.graphics.ColorSpace.Named.SRGB)) }
            buffer?.close()
            image?.close()
            renderer.destroy()
            reader.close()
            bitmap
        } catch (e: Exception) {
            null
        }
    }
}

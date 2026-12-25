// A client component replaced by the app's native view (SPEC §4.9; the twin of ios/Runtime/Overrides/NNOverrideViews.swift
// for NNUIKitComponent): the `nn-override` element NNTreeRenderer makes for a client reference whose module has a
// `<name>.android.kt` (modules/NNViewComponent.kt). Its box is a block (NNDocument's UA rule) whose content is the
// view: the view fills the box; where CSS leaves a side auto, the view's own measurement decides it (View.measure with
// the width Yoga offers: EXACTLY for a definite width, AT_MOST for a fit-content one, UNSPECIFIED when unconstrained;
// the height UNSPECIFIED), as iOS asks the view's sizeThatFits.
//
// Threads: layout runs on nn-core, views live on main. A measurement is asked of main and the box takes the result in
// a re-layout (until then the last one, 0 × 0 at first): an override takes its room one frame after it appears, as
// iOS hosts the launch screen's overrides after its first frame. New props (NNTreePatch: a refresh of the same screen)
// reach the same view through `update(props)` and measure it again; so does a `requestLayout()` of the view (its
// content changed by itself). A re-render that builds the tree again (a full render, a patch's replaced subtree) hands
// the old overrides' views to the new tree's overrides of the same component, in document order, as iOS's
// NNOverridePool does by type (`reuse`): a stateful view (a player, a map, a counter) keeps its state. An island's server
// children and the overrides passed to it as props are in its JS content, parked for the new placeholder: they hand
// their views over when the islands mount again (NNIslandScreen.beginMount).

package dev.nextnative.render

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.modules.NNProps
import dev.nextnative.modules.NNViewComponent
import dev.nextnative.modules.NNViewComponentFactory

/** What main shows (immutable): the override and the props of this transaction. */
class NNOverrideSpec(@JvmField val override: NNOverride, @JvmField val props: NNProps)

class NNOverride(element: NNElement, private val document: NNDocument, val factory: NNViewComponentFactory, props: NNProps) {
    /** Its element (nn-core): another one after `reuse`. */
    var element = element
        private set
    /** A width offered by Yoga: -1 unconstrained; `exact` when it is the box's width. */
    private data class Offer(val width: Float, val exact: Boolean)

    // nn-core
    var spec = NNOverrideSpec(this, props)
        private set
    private val sizes = LinkedHashMap<Offer, Long>()
    private val asked = HashSet<Offer>()
    private var last = NNYogaNative.pack(0f, 0f)
    @Volatile var isReleased = false
        private set
    /** It moved to a re-render's element (`reuse`): a second pool of the same render (the parked islands' content,
     *  NNIslandScreen.beginMount) leaves it there. */
    private var rebound = false

    // main
    /** The component's view (created by the first measurement or the first transaction), inside `host`. */
    @JvmField var view: View? = null
    @JvmField var host: NNOverrideHost? = null

    private var synced: NNOverrideSpec? = null

    /** Every flush of its box (nn-core): true when the spec is new for main (the first, or new props). */
    fun sync(): Boolean {
        if (synced === spec) return false
        synced = spec
        return true
    }

    /** Yoga's measurement (nn-core, CSS px). */
    fun measure(maxWidth: Float, exact: Boolean): Long {
        val offer = Offer(if (maxWidth < 0 || maxWidth.isInfinite()) -1f else maxWidth, exact && maxWidth >= 0 && !maxWidth.isInfinite())
        sizes[offer]?.let { return it }
        ask(offer)
        return last
    }

    /** New props (nn-core): the view gets them, then is measured again. */
    fun update(props: NNProps) {
        if (props == spec.props) return
        spec = NNOverrideSpec(this, props)
        document.setNeedsFlush()
        remeasure()
    }

    /** A re-render's element for the same component (`reuse`, nn-core): the view stays, the new element's box hosts it
     *  (sync() true again), with that element's props. */
    private fun rebind(el: NNElement, props: NNProps) {
        element = el
        rebound = true
        synced = null
        if (props != spec.props) {
            spec = NNOverrideSpec(this, props)
            remeasure()
        }
    }

    /** Every offer measured so far, again (nn-core); a size that changed re-lays the box out. */
    fun remeasure() {
        if (isReleased) return
        for (offer in sizes.keys.toList()) ask(offer)
    }

    private fun ask(offer: Offer) {
        if (isReleased || !asked.add(offer)) return
        val props = spec.props
        main.post {
            val v = view ?: dev.nextnative.app.NNNavigator.activity?.let { make(it, props) }
            val size = v?.let { measureOnMain(it, offer, document.density) }
            NNCore.post {
                asked.remove(offer)
                if (isReleased || size == null) return@post
                val old = sizes.remove(offer)
                sizes[offer] = size // the latest last (the oldest goes past 8 offers: an animated width)
                if (sizes.size > 8) sizes.remove(sizes.keys.first())
                last = size
                if (old != size) relayout()
            }
        }
    }

    private fun relayout() {
        val box = element.box ?: return
        if (!box.isReleased) NNYogaNative.markDirty(box.yoga)
        document.setNeedsFlush()
    }

    /** Main: the component's view, made once. */
    fun make(context: Context, props: NNProps): View? {
        view?.let { return it }
        return try {
            factory(context, props).also { view = it }
        } catch (e: Throwable) {
            Log.e("next-native", "override ${element.island?.client?.modulePath}: $e", e)
            null
        }
    }

    /** The element left the document (nn-core): its view goes. */
    fun release() {
        if (isReleased) return
        isReleased = true
        main.post { host?.let { (it.parent as? ViewGroup)?.removeView(it) }; host = null; view = null }
    }

    companion object {
        private val main by lazy { Handler(Looper.getMainLooper()) } // (lazy: a patch's reuse runs on the host JVM too)

        /** A re-render replaces the elements `old` with `new` (nn-core, before `old` leave the document): each override
         *  under `new` takes the view of the first override under `old` of the same component (iOS: NNOverridePool by
         *  type, in order); the overrides made for `new` are dropped before they made a view. The rest of `old`'s go
         *  with their elements. */
        fun reuse(old: List<NNElement>, new: List<NNElement>) {
            if (dev.nextnative.modules.NNOverrides.generated.isEmpty()) return // an app without overrides: no walk
            val pool = ArrayList(LinkedHashSet<NNElement>().also { l -> old.forEach { collect(it, l) } }) // roots may nest
            pool.removeAll { it.override!!.isReleased }
            if (pool.isEmpty()) return
            for (el in ArrayList<NNElement>().also { l -> new.forEach { collect(it, l) } }) {
                val made = el.override ?: continue
                if (made.rebound) continue
                val i = pool.indexOfFirst { it.override?.factory === made.factory }
                if (i < 0) continue
                val from = pool.removeAt(i)
                val kept = from.override ?: continue
                from.override = null // not released with its element
                made.release()
                kept.rebind(el, made.spec.props)
                el.override = kept
            }
        }

        private fun collect(el: NNElement, out: MutableCollection<NNElement>) {
            if (el.override != null) { out.add(el); return } // its children are not built
            for (c in el.children) collect(c, out)
        }

        private fun measureOnMain(v: View, offer: Offer, density: Float): Long {
            val unspecified = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
            val w = if (offer.width < 0) unspecified else View.MeasureSpec.makeMeasureSpec(Math.round(offer.width * density),
                if (offer.exact) View.MeasureSpec.EXACTLY else View.MeasureSpec.AT_MOST)
            if (v.layoutParams == null) v.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            v.measure(w, unspecified)
            return NNYogaNative.pack(v.measuredWidth / density, v.measuredHeight / density)
        }
    }
}

/** A view group whose children all fill it (the size its parent gives it): NNOverrideHost, NNSheetLayer, NNWebOverlayHost. */
open class NNFillGroup(context: Context) : ViewGroup(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        for (i in 0 until childCount) getChildAt(i).measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        for (i in 0 until childCount) getChildAt(i).layout(0, 0, r - l, b - t)
    }
}

/** Main: holds the component's view in its box, filling it; a `requestLayout()` from inside measures it again. */
class NNOverrideHost(context: Context, val override: NNOverride) : NNFillGroup(context) {
    private var spec: NNOverrideSpec? = null
    private var laying = false

    fun apply(next: NNOverrideSpec) {
        val v = override.view ?: override.make(context, next.props) ?: return
        if (v.parent !== this) {
            (v.parent as? ViewGroup)?.removeView(v)
            addView(v)
        }
        val previous = spec
        spec = next
        if (previous != null && previous.props != next.props) (v as? NNViewComponent)?.update(next.props)
    }

    fun layoutTo(w: Int, h: Int) {
        laying = true
        try {
            measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
            layout(0, 0, w, h)
        } finally {
            laying = false
        }
    }

    /** The view's content changed by itself (a text set later): its box may need another size. */
    override fun requestLayout() {
        super.requestLayout()
        if (laying || spec == null) return
        NNCore.post { override.remeasure() }
        post { if (width > 0) layoutTo(width, height) }
    }
}

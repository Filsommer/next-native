// CSS grid through the shared C++ module (ios/Vendor/yoga/yoga/nngrid: a port of Taffy's grid algorithm, in libnn.so
// with the JNI of runtime/jni/nn_grid_jni.cpp), the default grid engine since (with its
// measurement cache and compute-once's per-pass packing and scratch arena); the old engine's fallback switch went with
//. Grids with subgrids (Taffy has none) keep NNGridLayout. The twin of ios DOM/NNGridCpp.swift: the same packing (nn_grid.h), the same measurements.
// nn-core only (the measure upcall comes back on the calling thread).

package dev.nextnative.dom

import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.max
import kotlin.math.min

/** `grid`: the grid box's Yoga node (the compute-once arm's key within a page layout pass; 0: none). */
/** `baseline`: the layout measures its first baseline item's own baseline (nn_grid.h NN_GRID_FIRST_BASELINE: NNBox.gridBaseline). */
class NNGridCpp(s: NNComputedStyle, items: List<NNBox>, contentWidth: Float, exact: Boolean, contentHeight: Float? = null, layout: Boolean, grid: Long = 0L,
                baseline: Boolean = false) {
    /** Content-box size. */
    val width: Float
    val height: Float
    /** Each item's border box (x, y, w, h) then grid area (x, y, w, h), in content-box coordinates. */
    val out: FloatArray
    /** A laid-out grid's lines and line names: its absolutely positioned children's grid areas (Grid §9.1). */
    internal var lines: NNGridLines? = null
        private set
    internal var names: NNGridNames? = null
        private set
    /** A laid-out grid's first baseline from its content box's top (Grid §10.7; nn_grid.h's output [2]): null when not
     *  laid out or without items. */
    var firstBaseline: Float? = null
        private set

    init {
        val finite = contentWidth.isFinite() && contentWidth < 1e9f
        val mode = if (layout) 1 or (if (baseline) 2 else 0) else 0
        val result = FloatArray(OUT_HEADER + OUT_ITEM * items.size)
        val key = if (once) grid else 0L
        val c = ArrayList<Float>(64)
        repeat(CONTAINER_HEADER) { c.add(0f) }
        val flow = s[NNProp.gridAutoFlow].keyword ?: "row"
        c[0] = ((if (flow.contains("column")) 1 else 0) + (if (flow.contains("dense")) 2 else 0)).toFloat()
        length(s[NNProp.columnGap]).let { c[1] = it.first; c[2] = it.second }
        length(s[NNProp.rowGap]).let { c[3] = it.first; c[4] = it.second }
        c[5] = keyword(s[NNProp.alignContent], CONTENT) ?: 0f; c[6] = keyword(s[NNProp.justifyContent], CONTENT) ?: 0f
        c[7] = keyword(s[NNProp.alignItems], ITEMS) ?: 0f; c[8] = keyword(s[NNProp.justifyItems], ITEMS) ?: 0f
        c[9] = if (finite && (exact || layout)) contentWidth else Float.NaN
        c[10] = contentHeight ?: Float.NaN
        c[11] = if (finite) contentWidth else -2f
        c[12] = -2f
        val insetY = inset(s, NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth)
        // the content box's px min- and max-width, or what the aspect-ratio transfers to an auto width from a px min- and
        // max-height (Sizing 4 §5.1): an indefinite width's auto-repeat count fills the minimum / fits the maximum (Grid
        // §7.2.3.2; WPT grid-auto-repeat-aspect-ratio-001). iOS's twin.
        val insetX = inset(s, NNProp.paddingLeft, NNProp.paddingRight, NNProp.borderLeftWidth, NNProp.borderRightWidth)
        val ratio = if (s[NNProp.width] == NNStyleValue.Keyword("auto")) s[NNProp.aspectRatio].number?.takeIf { it > 0 } else null
        val minW = listOfNotNull(s[NNProp.minWidth].number, ratio?.let { r -> s[NNProp.minHeight].number?.let { it * r } }).maxOrNull()
        val maxW = listOfNotNull(s[NNProp.maxWidth].number, ratio?.let { r -> s[NNProp.maxHeight].number?.let { it * r } }).minOrNull()
        c[13] = minW?.let { max(0.0, it - insetX).toFloat() } ?: Float.NaN; c[14] = maxW?.let { max(0.0, it - insetX).toFloat() } ?: Float.NaN
        c[15] = s[NNProp.minHeight].number?.let { max(0.0, it - insetY).toFloat() } ?: Float.NaN
        c[16] = s[NNProp.maxHeight].number?.let { max(0.0, it - insetY).toFloat() } ?: Float.NaN
        val names = NNGridNames(s, if (finite && (exact || layout)) contentWidth else null, contentHeight)
        c[17] = names.columns.areas.toFloat(); c[18] = names.rows.areas.toFloat() // the areas' explicit grid (nn_grid.h)
        tracks(s[NNProp.gridTemplateColumns], c)
        tracks(s[NNProp.gridTemplateRows], c)
        tracks(s[NNProp.gridAutoColumns], c)
        tracks(s[NNProp.gridAutoRows], c)

        val container = c.toFloatArray()
        contexts.add(items)
        val status = try {
            // compute-once: the grid's items were packed by its first computation in this pass (1: not yet)
            var r = if (key != 0L && items.isNotEmpty()) compute(container, null, items.size, null, mode, contexts.size - 1, result, key) else 1
            if (r == 1) {
                val data = FloatArray(items.size * ITEM_FLOATS)
                for ((i, item) in items.withIndex()) pack(item, data, i * ITEM_FLOATS, names)
                val nodes = LongArray(items.size) { items[it].yoga } // the cache's keys (nn_grid_cache.cpp)
                r = compute(container, data, items.size, nodes, mode, contexts.size - 1, result, key)
            }
            r
        } finally {
            contexts.removeAt(contexts.size - 1)
        }
        if (status != 0) result.fill(0f)
        width = result[0]
        height = result[1]
        out = result
        if (layout && status == 0) { lines = NNGridLines.last(); this.names = names; firstBaseline = result[2].takeIf { it.isFinite() } }
    }

    /** Item `i`'s border box (x, y, w, h) at `k` = 0, its grid area at `k` = 4. */
    fun rect(i: Int, k: Int): FloatArray { val o = OUT_HEADER + OUT_ITEM * i + k; return floatArrayOf(out[o], out[o + 1], out[o + 2], out[o + 3]) }

    companion object {
        private const val CONTAINER_HEADER = 24
        private const val ITEM_FLOATS = 52 // NN_GRID_ITEM_FLOATS
        private const val REQUEST_FLOATS = 8
        private const val RESULT_FLOATS = 3
        private const val OUT_HEADER = 3
        private const val OUT_ITEM = 8

        /** The intent has an `NNGridBench` extra: the measurements go into nn-bench.json (afterLaunch). */
        @JvmField var requested = false
        /** Warm relayouts after launch (the intent's `NNGridBench` extra). */
        @JvmField var benchRuns = 0
        /** The measurement cache (nn_grid_cache.cpp): the intent's `NNGridCache` extra,
         *  `0` off, `direct` on + the item layouts done in C++ (diagnostic), else on. */
        @JvmField var cacheMode = 1

        /** Compute once per page layout (nn_grid_once.cpp): the intent's
         *  `NNGridOnce` extra: on by default (the per-pass packing + the scratch arena), `0` off, `memo` or `arena`
         *  alone (diagnostic). `once`: the per-pass packing is on. */
        @JvmField var onceMode = 0
        @JvmField var once = false

        /** At launch, before any layout (main; nn-core starts later). */
        fun setCache(extra: String?, onceExtra: String? = null) {
            cacheMode = when (extra) { "0" -> 0; "direct" -> 2; else -> 1 }
            onceMode = when (onceExtra) { "0" -> 0; "memo" -> 1; "arena" -> 2; else -> 3 }
            once = onceMode and 1 != 0
            applyModes()
        }

        private var modesApplied = false
        /** The modes into the C++ side once libnn.so is loaded (NNYogaNative.load calls it too: the activity can start
         *  before the library is loaded, and a JNI call then throws), once per process: setting a mode drops the
         *  cache and the pass memo, which must not happen under a layout. */
        @Synchronized
        fun applyModes() {
            if (modesApplied || !NNYogaNative.isLoaded) return
            setCacheMode(cacheMode)
            setOnceMode(onceMode)
            modesApplied = true
        }

        /** One layout pass of a page (a Yoga layout and the application of its frames): the compute-once arm's scope. */
        inline fun <T> pass(body: () -> T): T {
            if (!once) return body()
            passBegin()
            try { return body() } finally { passEnd() }
        }
        /** A new viewport: the cached measurements go (they would also miss: new sizes, restyled items). */
        fun clearCache() = clearCacheNative()

        // Pilot measurements: the outermost grid computations of either engine (nested grids count in their parent's)
        @JvmField var ms = 0.0
        @JvmField var layouts = 0
        /** Yoga layouts of grid items (NNYogaNative.calculate: a JNI call, plus one to read it back) by either engine. */
        @JvmField var yogaLayouts = 0
        private var depth = 0
        /** The document whose page the launch laid out last (the warm bench relays it out). */
        @JvmField var document: java.lang.ref.WeakReference<NNDocument>? = null

        inline fun <T> timed(body: () -> T): T {
            if (!dev.nextnative.app.NNDiagnostics.ON) return body() // NNDiagnostics: only
            val t0 = enter()
            try { return body() } finally { exit(t0) }
        }
        fun enter(): Long { depth++; return if (depth == 1) System.nanoTime() else 0L }
        fun exit(t0: Long) { depth--; if (depth == 0) { ms += (System.nanoTime() - t0) / 1e6; layouts++ } }

        /** After the first content frame (any thread): on nn-core, the counters into nn-bench.json; with benchRuns,
         *  that many warm relayouts of the page with every grid dirty (`gridWarmMs`: the grids' ms per relayout). */
        fun afterLaunch() { if (dev.nextnative.app.NNDiagnostics.ON && requested) dev.nextnative.app.NNCore.post { measuredAfterLaunch() } }

        private fun measuredAfterLaunch() {
            val st = LongArray(3)
            stats(st)
            val cache = LongArray(7)
            cacheStats(cache)
            val onceSt = LongArray(5)
            onceStats(onceSt)
            val keys = org.json.JSONObject().put("gridMs", Math.round(ms * 100) / 100.0)
                .put("gridLayouts", layouts).put("gridCppComputations", st[0]).put("gridCppMeasureCalls", st[1]).put("gridCppMeasured", st[2])
                .put("gridYogaLayouts", yogaLayouts).put("gridCache", cacheMode).put("gridOnce", onceMode)
            cacheKeys(cache, keys, "gridCache", 1)
            onceKeys(onceSt, keys, "gridOnce", 1)
            val doc = document?.get()
            if (benchRuns > 0 && doc != null) {
                val warm = org.json.JSONArray()
                val total = org.json.JSONArray()
                resetStats()
                cacheStatsReset()
                onceStatsReset()
                yogaLayouts = 0
                var grids = 0
                for (i in 0 until benchRuns) {
                    ms = 0.0
                    val t0 = System.nanoTime()
                    grids = doc.relayoutGridsForBench()
                    total.put(Math.round((System.nanoTime() - t0) / 1e4) / 100.0)
                    warm.put(Math.round(ms * 100) / 100.0)
                }
                stats(st)
                cacheStats(cache)
                onceStats(onceSt)
                cacheKeys(cache, keys, "gridWarmCache", benchRuns)
                onceKeys(onceSt, keys, "gridWarmOnce", benchRuns)
                keys.put("gridWarmCppComputations", st[0] / benchRuns)
                // one grid changed (it and the grids around it dirty): the relayout a state change costs
                val one = org.json.JSONArray()
                for (i in 0 until benchRuns) {
                    ms = 0.0
                    if (doc.relayoutOneGridForBench() == 0) break
                    one.put(Math.round(ms * 100) / 100.0)
                }
                keys.put("gridWarmOneMs", one)
                // one card's text changed (a text item of that grid dirty, then it and the grids around it): the
                // incremental update where a cross-layout cache keeps every other item's sizes
                val text = org.json.JSONArray()
                for (i in 0 until benchRuns) {
                    ms = 0.0
                    if (doc.relayoutOneTextForBench() == 0) break
                    text.put(Math.round(ms * 100) / 100.0)
                }
                keys.put("gridWarmTextMs", text)
                keys.put("gridWarmMs", warm).put("layoutWarmMs", total).put("gridBoxes", grids)
                    .put("gridWarmCppMeasureCalls", st[1] / benchRuns).put("gridWarmCppMeasured", st[2] / benchRuns)
                    .put("gridWarmYogaLayouts", yogaLayouts / benchRuns)
            }
            dev.nextnative.bench.NNBenchMarker.mergeLater(keys)
        }

        private fun cacheKeys(c: LongArray, keys: org.json.JSONObject, prefix: String, runs: Int) {
            for ((i, name) in listOf("Seen", "Hits", "Reused", "Direct", "Calls", "Sent").withIndex()) keys.put(prefix + name, c[i] / runs)
            keys.put(prefix + "Items", c[6])
        }

        private fun onceKeys(c: LongArray, keys: org.json.JSONObject, prefix: String, runs: Int) {
            for ((i, name) in listOf("Computed", "PackSkipped", "Seen", "Hits").withIndex()) keys.put(prefix + name, c[i] / runs)
            keys.put(prefix + "Grids", c[4])
        }

        /** Whether the C++ engine lays out this grid: no subgrid on either side. */
        fun usesCpp(s: NNComputedStyle, items: List<NNBox>): Boolean =
            !NNGridLayout.isAnySubgrid(s) && items.none { it.kind == NNBox.Kind.GRID && it.gridStyle?.let { g -> NNGridLayout.isAnySubgrid(g) } == true }

        /** The items of the computations in progress (nested grids push their own); the JNI context is the index. */
        private val contexts = ArrayList<List<NNBox>>()

        /** nn_grid_compute_pass (`grid` 0: nn_grid_compute_cached); `items`/`nodes` null: the pass's packed items (1: none). */
        @JvmStatic external fun compute(container: FloatArray, items: FloatArray?, count: Int, nodes: LongArray?, mode: Int, context: Int, out: FloatArray, grid: Long): Int
        @JvmStatic private external fun setOnceMode(mode: Int)
        @JvmStatic external fun passBegin()
        @JvmStatic external fun lastLines(out: FloatArray?): Int
        @JvmStatic external fun passEnd()
        @JvmStatic external fun onceStats(out: LongArray)
        @JvmStatic external fun onceStatsReset()
        @JvmStatic private external fun setCacheMode(mode: Int)
        @JvmStatic private external fun clearCacheNative()
        /** nn_grid_cache_stats: seen, hits, reused, direct layouts, callbacks, sent, items held. */
        @JvmStatic external fun cacheStats(out: LongArray)
        @JvmStatic external fun cacheStatsReset()
        /** [0] computations, [1] measure upcalls (batches), [2] items measured, since the last reset. */
        @JvmStatic external fun stats(out: LongArray)
        @JvmStatic external fun resetStats()

        /** nn_grid's measure callback (from nn_grid_jni.cpp): a batch of requests for the items of `context`. */
        @JvmStatic
        fun measure(context: Int, count: Int, requests: FloatArray, results: FloatArray) {
            val items = contexts.getOrNull(context) ?: return
            for (i in 0 until count) {
                val q = i * REQUEST_FLOATS
                val item = items.getOrNull(requests[q].toInt()) ?: continue
                val size = measureItem(item, requests[q + 1], requests[q + 2], requests[q + 3], requests[q + 5], requests[q + 7].toInt() and 4 != 0, requests[q + 7].toInt() and 8 != 0)
                results[i * RESULT_FLOATS] = size.first
                results[i * RESULT_FLOATS + 1] = size.second
                // the item's first baseline when asked (baseline alignment's shims, the grid's own baseline: Grid §11.5
                // step 1, §10.7); it was never given, so every `items-baseline` row aligned its items' bottom edges
                results[i * RESULT_FLOATS + 2] = if (requests[q + 7].toInt() and 1 != 0)
                    baseline(item, size.first, if (requests[q + 2].isNaN()) size.second else requests[q + 2], requests[q + 5]) else Float.NaN
            }
        }

        /** `item`'s first baseline from its border box's top (nn_inline.h's NNBaseline: Yoga's, as a flex row aligns it;
         *  a nested grid's from its first row, NNBox.gridBaseline), its Yoga root laid out at `width` (and `height`, NaN:
         *  auto) as `measureItem` lays it out. */
        fun baseline(item: NNBox, width: Float, height: Float, parentWidth: Float): Float {
            if (!width.isFinite()) return Float.NaN
            val s = if (item.isAnonymous) null else item.owner?.style
            areaPaddings(item, s, if (parentWidth.isNaN()) null else parentWidth)
            val basis = if (parentWidth.isNaN()) 0f else parentWidth
            val m = margins(s, basis)
            val owner = if (s?.get(NNProp.width) is NNStyleValue.Percent && !parentWidth.isNaN()) basis else width + m[0] + m[1]
            yogaLayouts++; NNYogaNative.calculate(item.yoga, owner, if (height.isFinite()) height + m[2] + m[3] else Float.NaN)
            return NNYogaNative.firstBaseline(item.yoga)
        }

        /** The border-box size of `item` for a measure request (nn_grid.h): known sizes win, else min-content, max-content
         *  or a fit into the available width; the height at that width. */
        /** `wantHeight`: the grid asked for the height too (a width alone costs no layout at that width). */
        /** `contentHeight`: the content's height at the known width, the aspect-ratio not applied (the engine's ratio minimum). */
        fun measureItem(item: NNBox, knownWidth: Float, knownHeight: Float, availableWidth: Float, parentWidth: Float, wantHeight: Boolean,
                        contentHeight: Boolean = false): Pair<Float, Float> {
            val s = if (item.isAnonymous) null else item.owner?.style
            areaPaddings(item, s, if (parentWidth.isNaN()) null else parentWidth)
            val basis = if (parentWidth.isNaN()) 0f else parentWidth
            val m = margins(s, basis)
            var width: Float
            var maxContentHeight = Float.NaN // the unconstrained layout's height, when the width is its width
            if (!knownWidth.isNaN()) {
                width = knownWidth
            } else if (!knownHeight.isNaN() && (item.kind == NNBox.Kind.IMAGE || item.kind == NNBox.Kind.HOSTED && item.owner?.tag == "svg" && availableWidth != -1f)) {
                // a picture or an inline svg of a known height (a px height, a percentage of fixed rows, or stretched by an
                // explicit `align-self: stretch`): its width through its natural ratio (Sizing 4 §5.1; WPT
                // replaced-alignment-with-aspect-ratio-009), not its natural width. iOS's twin (the svg case there).
                width = java.lang.Float.intBitsToFloat((item.measureContent(-1f, false, knownHeight) ushr 32).toInt()) + NNIntrinsic.horizontalEdges(s)
            } else if (availableWidth == -1f) {
                width = NNIntrinsic.minContentWidth(item)
            } else {
                yogaLayouts++; NNYogaNative.calculate(item.yoga, Float.NaN, Float.NaN)
                val l = item.readLayout()
                width = l[2]
                maxContentHeight = l[3]
                if (availableWidth >= 0 && width > availableWidth) {
                    width = max(NNIntrinsic.minContentWidth(item), availableWidth)
                    maxContentHeight = Float.NaN
                }
            }
            // a percentage width resolves against the grid area, as in CSS; other widths are the border box asked for
            val owner = if (s?.get(NNProp.width) is NNStyleValue.Percent && !parentWidth.isNaN()) basis else width + m[0] + m[1]
            var ownerHeight = Float.NaN
            val ratio = s?.get(NNProp.aspectRatio)?.number
            if (!contentHeight && s != null && ratio != null && ratio > 0 && s[NNProp.height].number == null) ownerHeight = (width / ratio + m[2] + m[3]).toFloat()
            // the content height of a ratio item with a child of a percentage height: that percentage resolves against the
            // height the ratio gives (definite, CSS Sizing 4 §5.1), not as auto (commerce's `aspect-square` tiles, whose `h-full`
            // inline-block link sits on a line with the strut below it: 6 px taller than the ratio's height, as in Chrome)
            if (contentHeight) ratioOverPercent(item, s)?.let { r ->
                yogaLayouts++
                return Pair(width, NNYogaNative.ratioContentHeight(item.yoga, width, owner, (width / r).toFloat()))
            }
            // the unconstrained layout's height is the height at its width: given even when not asked (free; the C++
            // cache keeps it for a height request at this width, nn_grid_cache.cpp)
            if (!maxContentHeight.isNaN() && knownHeight.isNaN() && ownerHeight.isNaN() && owner == width + m[0] + m[1]) return Pair(width, maxContentHeight)
            if (!wantHeight) return Pair(width, Float.NaN)
            if (!knownHeight.isNaN()) return Pair(width, knownHeight)
            // a Yoga root with an auto width and a max-width is laid out at most the max-width, its content's width (Yoga
            // sizes it fit-content), not at the width asked for: pinned to it, as `place` does (shadcn-admin's `max-w-sm`
            // description in its 338 px column was measured one line high at 384, then drawn on two)
            val pin = NNGridLayout.fills(s, NNProp.width, NNProp.maxWidth)
            if (pin) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, pinned(width, s, true))
            yogaLayouts++; NNYogaNative.calculate(item.yoga, owner, ownerHeight)
            if (pin) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
            return Pair(width, item.readLayout()[3])
        }

        /** Lays the item's Yoga root out at its border box (a percentage size against its grid area); returns the origin
         *  to apply its layout at. */
        fun place(item: NNBox, frame: FloatArray, area: FloatArray): FloatArray {
            val s = if (item.isAnonymous) null else item.owner?.style
            areaPaddings(item, s, area[2])
            val m = margins(s, area[2])
            val ow = if (s?.get(NNProp.width) is NNStyleValue.Percent) area[2] else frame[2] + m[0] + m[1]
            // a ratio item over an in-flow child of a percentage height that its content grew (`ratioMinimum`): laid out at
            // the ratio's height, which that percentage resolves against, its own box kept at the frame (Chrome 157: an
            // `aspect-square` tile's `h-full` link as tall as the tile is wide, the tile as tall as its content); not when
            // stretched (the stretched height is definite: the percentage resolves against it)
            val height = (if (stretched(item, s)) null else ratioOverPercent(item, s))?.let { min(frame[3], (frame[2] / it).toFloat()) } ?: frame[3]
            val oh = if (s?.get(NNProp.height) is NNStyleValue.Percent) area[3] else height + m[2] + m[3]
            // a Yoga root with an auto size and a max size is sized at most the max (it would shrink-wrap): the frame's size
            val fillX = NNGridLayout.fills(s, NNProp.width, NNProp.maxWidth)
            val fillY = NNGridLayout.fills(s, NNProp.height, NNProp.maxHeight)
            if (fillX) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, pinned(frame[2], s, true))
            if (fillY) NNYogaNative.set(item.yoga, NNYogaNative.SET_HEIGHT, 0, pinned(height, s, false))
            val percent = areaHeights(item, s, area[3])
            yogaLayouts++; NNYogaNative.calculate(item.yoga, ow, oh)
            if (percent) areaHeights(item, s, null)
            if (fillX) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
            if (fillY) NNYogaNative.set(item.yoga, NNYogaNative.SET_HEIGHT, 0, Float.NaN)
            if (height < frame[3]) NNYogaNative.set(item.yoga, NNYogaNative.SET_LAYOUT_HEIGHT, 0, frame[3])
            val l = item.readLayout()
            // (the engine aligned a `calc(% ± px)` height as auto, at its content's height: aligned at the resolved one)
            val dy = if (percent && s != null && item.documentRef.hasMixedPercentHeight(s)) alignShare(item, s) * (frame[3] - l[3]) else 0f
            return floatArrayOf(frame[0] - l[4], frame[1] + dy - l[5])
        }

        /** A grid item's `calc(% + px)` paddings, set before each Yoga layout of it: the percentage against `basis`, its
         *  grid area's width (Grid §6.1, all four sides), or 0 while the area is not known (its contribution to a
         *  content-sized track: a cyclic percentage, CSS Sizing 3 §5.2.1). Never from an earlier layout's area: a
         *  contribution read from one grew an `auto` column at every layout. Both engines (NNGridLayout too). iOS's twin. */
        fun areaPaddings(item: NNBox, s: NNComputedStyle?, basis: Float?) {
            if (s == null) return
            for ((k, p) in PADDINGS.withIndex()) {
                val v = s[p]
                if (v !is NNStyleValue.Lst) continue
                val px = NNEnvLength.resolve(v, (basis ?: 0f).toDouble()) ?: continue
                NNYogaNative.set(item.yoga, NNYogaNative.SET_PADDING, PADDING_EDGES[k], max(0.0, px).toFloat())
            }
        }
        /** The share of its area's free height above an item for its block-axis alignment: 0 start (and stretch, normal,
         *  baseline), 0.5 center, 1 end. iOS's twin. */
        private fun alignShare(item: NNBox, s: NNComputedStyle?): Float {
            val k = (s?.get(NNProp.alignSelf)?.keyword?.takeIf { it != "auto" } ?: item.parentBox?.owner?.style?.get(NNProp.alignItems)?.keyword ?: "normal")
                .split(" ").last()
            return if (k == "center") 0.5f else if (k == "end" || k == "flex-end" || k == "self-end") 1f else 0f
        }

        /** A grid item's percentage height, min-height and max-height, plain or `calc(% ± px)`, against `basis`, its grid
         *  area's height, for its placement (Grid §6.2); null puts back what NNYoga gave them. True when it has one. Both
         *  engines (NNGridLayout too). iOS's twin (the why there). */
        fun areaHeights(item: NNBox, s: NNComputedStyle?, basis: Float?): Boolean {
            if (s == null) return false
            fun percent(p: NNProp) = s[p].let { it is NNStyleValue.Percent || it is NNStyleValue.Lst && it.items.any { q -> q is NNStyleValue.Percent } }
            if (!percent(NNProp.height) && !percent(NNProp.minHeight) && !percent(NNProp.maxHeight)) return false
            val auto = item.documentRef.hasMixedPercentHeight(s) // NNYoga's percentHeightAuto
            fun px(p: NNProp): Float? = if (basis == null) null else NNEnvLength.resolve(s[p], basis.toDouble())?.let { max(0.0, it).toFloat() }
            fun plain(p: NNProp): Float? = (s[p] as? NNStyleValue.Percent)?.value?.toFloat()
            val y = item.yoga
            // (a plain height: against the owner height `place` lays the root out at, the area)
            if (auto && percent(NNProp.height)) NNYogaNative.set(y, NNYogaNative.SET_HEIGHT, 0, px(NNProp.height) ?: Float.NaN)
            if (percent(NNProp.minHeight)) {
                val v = px(NNProp.minHeight); val q = plain(NNProp.minHeight)
                if (v != null) NNYogaNative.set(y, NNYogaNative.SET_MIN_HEIGHT, 0, v)
                else if (q != null) { if (auto) NNYogaNative.set(y, NNYogaNative.SET_MIN_HEIGHT, 0, Float.NaN) else NNYogaNative.set(y, NNYogaNative.SET_MIN_HEIGHT, 1, q) }
                else NNYogaNative.set(y, NNYogaNative.SET_MIN_HEIGHT, 0, NNEnvLength.resolve(s[NNProp.minHeight], 0.0)?.let { max(0.0, it).toFloat() } ?: Float.NaN)
            }
            if (percent(NNProp.maxHeight)) {
                val v = px(NNProp.maxHeight); val q = plain(NNProp.maxHeight)
                if (v != null) NNYogaNative.set(y, NNYogaNative.SET_MAX_HEIGHT, 0, v)
                else if (q != null && !auto) NNYogaNative.set(y, NNYogaNative.SET_MAX_HEIGHT, 1, q)
                else NNYogaNative.set(y, NNYogaNative.SET_MAX_HEIGHT, 0, Float.NaN)
            }
            return true
        }

        private val PADDINGS = listOf(NNProp.paddingLeft, NNProp.paddingRight, NNProp.paddingTop, NNProp.paddingBottom)
        private val PADDING_EDGES = intArrayOf(NNYogaNative.EDGE_LEFT, NNYogaNative.EDGE_RIGHT, NNYogaNative.EDGE_TOP, NNYogaNative.EDGE_BOTTOM)

        /** A border-box size pinned on an item's Yoga root: a content-box item's is its content box there (a bordered
         *  `max-w-sm` card in a 195 px column was 197 wide). iOS's twin. */
        private fun pinned(size: Float, s: NNComputedStyle?, horizontal: Boolean): Float {
            if (s?.get(NNProp.boxSizing)?.keyword != "content-box") return size
            return max(0f, size - if (horizontal) NNIntrinsic.horizontalEdges(s) else NNIntrinsic.verticalEdges(s))
        }

        /** An aspect-ratio item of an auto height with an in-flow child of a percentage height (commerce's `aspect-square`
         *  tiles over an `h-full` link): its ratio, else null. (An absolute child's percentage resolves against the box.)
         *  iOS's twin. */
        private fun ratioOverPercent(item: NNBox, s: NNComputedStyle?): Double? {
            val ratio = s?.get(NNProp.aspectRatio)?.number ?: return null
            if (ratio <= 0 || s[NNProp.height] != NNStyleValue.Keyword("auto")) return null
            return ratio.takeIf {
                item.items.any { kid ->
                    val k = if (kid.isAnonymous) null else kid.owner?.style
                    val p = k?.get(NNProp.position)?.keyword
                    k != null && p != "absolute" && p != "fixed" &&
                        k[NNProp.height].let { h -> h is NNStyleValue.Percent || h is NNStyleValue.Lst && h.items.any { it is NNStyleValue.Percent } }
                }
            }
        }

        /** `align-self: stretch`, or `auto` under the grid's `align-items: stretch` (`normal` keeps a ratio item at its height). */
        private fun stretched(item: NNBox, s: NNComputedStyle?): Boolean =
            ((s?.get(NNProp.alignSelf)?.keyword?.takeIf { it != "auto" }) ?: item.parentBox?.owner?.style?.get(NNProp.alignItems)?.keyword) == "stretch"

        private fun margins(s: NNComputedStyle?, basis: Float): FloatArray {
            fun m(p: NNProp): Float = when (val v = s?.get(p)) {
                is NNStyleValue.Num -> v.value.toFloat()
                is NNStyleValue.Percent -> (v.value / 100).toFloat() * basis
                else -> 0f
            }
            return floatArrayOf(m(NNProp.marginLeft), m(NNProp.marginRight), m(NNProp.marginTop), m(NNProp.marginBottom))
        }

        private fun inset(s: NNComputedStyle, vararg props: NNProp): Double =
            if (s[NNProp.boxSizing].keyword != "border-box") 0.0 else props.sumOf { s[it].number ?: 0.0 }

        /** A length as (tag, value): px, percent (as a fraction), auto otherwise. */
        private fun length(v: NNStyleValue?, none: Boolean = false): Pair<Float, Float> = when (v) {
            is NNStyleValue.Num -> Pair(1f, v.value.toFloat())
            is NNStyleValue.Percent -> Pair(2f, (v.value / 100).toFloat())
            else -> Pair(if (none) 8f else 0f, 0f)
        }

        private fun breadth(v: NNStyleValue?): Pair<Float, Float> = when {
            v is NNStyleValue.Num -> Pair(1f, v.value.toFloat())
            v is NNStyleValue.Percent -> Pair(2f, (v.value / 100).toFloat())
            v?.keyword?.endsWith("fr") == true -> Pair(3f, v.keyword!!.dropLast(2).toDoubleOrNull()?.toFloat() ?: 1f)
            v?.keyword == "min-content" -> Pair(4f, 0f)
            v?.keyword == "max-content" -> Pair(5f, 0f)
            else -> Pair(0f, 0f)
        }

        private fun track(v: NNStyleValue, c: ArrayList<Float>) {
            val o = (v as? NNStyleValue.Obj)?.members
            val lo = o?.get("min")
            val hi = o?.get("max")
            if (lo != null && hi != null) {
                val a = breadth(lo); val b = breadth(hi)
                c.add(a.first); c.add(a.second); c.add(b.first); c.add(b.second)
                return
            }
            val limit = o?.get("fitContent")
            if (limit != null) { // fit-content(<length-percentage>): minmax(auto, fit-content)
                c.add(0f); c.add(0f)
                if (limit is NNStyleValue.Percent) { c.add(7f); c.add((limit.value / 100).toFloat()) }
                else { c.add(6f); c.add((limit.number ?: 0.0).toFloat()) }
                return
            }
            val b = breadth(v)
            if (b.first == 3f) { c.add(0f); c.add(0f) } else { c.add(b.first); c.add(b.second) } // a bare fr is minmax(auto, fr)
            c.add(b.first); c.add(b.second)
        }

        private fun tracks(v: NNStyleValue, c: ArrayList<Float>) {
            val list = NNGridNames.tracks(v)
            c.add(list.size.toFloat())
            for (t in list) {
                val o = (t as? NNStyleValue.Obj)?.members
                val kind = o?.get("repeat")
                val repeated = o?.get("tracks")?.list
                if (kind != null && repeated != null) {
                    c.add(if (kind.keyword == "auto-fit") 2f else 1f)
                    c.add(repeated.size.toFloat())
                    for (r in repeated) track(r, c)
                } else {
                    c.add(0f)
                    track(t, c)
                }
            }
        }

        private val CONTENT = mapOf("normal" to 0, "start" to 1, "end" to 2, "flex-start" to 3, "flex-end" to 4, "center" to 5, "stretch" to 6,
            "space-between" to 7, "space-around" to 8, "space-evenly" to 9, "left" to 1, "right" to 2)
        private val ITEMS = mapOf("normal" to 0, "start" to 1, "end" to 2, "flex-start" to 3, "flex-end" to 4, "center" to 5, "stretch" to 6,
            "baseline" to 7, "first baseline" to 7, "self-start" to 8, "self-end" to 9, "left" to 1, "right" to 2)

        private fun keyword(v: NNStyleValue?, table: Map<String, Int>): Float? {
            var k = v?.keyword ?: return null
            var safe = 0
            if (k.startsWith("safe ")) { safe = 16; k = k.substring(5) } else if (k.startsWith("unsafe ")) k = k.substring(7)
            return table[k]?.let { (it + safe).toFloat() }
        }

        private fun line(v: NNStyleValue?): Pair<Float, Float> {
            v?.number?.let { return Pair(1f, it.toFloat()) }
            (v as? NNStyleValue.Obj)?.members?.get("span")?.number?.let { return Pair(2f, it.toFloat()) }
            return Pair(0f, 0f)
        }

        private val OVERFLOW = mapOf("visible" to 0, "clip" to 1, "hidden" to 2, "scroll" to 3, "auto" to 4)

        private fun pack(item: NNBox, d: FloatArray, o: Int, names: NNGridNames) {
            val s = if (item.isAnonymous) null else item.owner?.style
            fun set(i: Int, p: Pair<Float, Float>) { d[o + i] = p.first; d[o + i + 1] = p.second }
            val (c0, c1) = names.lines(s, true)
            val (r0, r1) = names.lines(s, false)
            set(0, line(c0)); set(2, line(c1))
            set(4, line(r0)); set(6, line(r1))
            set(8, length(s?.get(NNProp.width))); set(10, length(s?.get(NNProp.height)))
            set(12, length(s?.get(NNProp.minWidth))); set(14, length(s?.get(NNProp.minHeight)))
            set(16, length(s?.get(NNProp.maxWidth), none = true)); set(18, length(s?.get(NNProp.maxHeight), none = true))
            for ((k, p) in listOf(NNProp.marginLeft, NNProp.marginRight, NNProp.marginTop, NNProp.marginBottom).withIndex()) {
                val v = length(s?.get(p))
                set(20 + 2 * k, if (s?.get(p)?.keyword == "auto") Pair(0f, 0f) else if (v.first == 0f) Pair(1f, 0f) else v)
            }
            for ((k, p) in listOf(NNProp.paddingLeft, NNProp.paddingRight, NNProp.paddingTop, NNProp.paddingBottom).withIndex()) {
                // (a `calc(% + px)` one: its percentage, its px part in 48 + k; one not linear in its basis: that at 0)
                val l = s?.get(p)
                if (l is NNStyleValue.Lst) {
                    val lin = NNYoga.linearPercent(l)
                    if (lin != null) { set(28 + 2 * k, Pair(2f, (lin.first / 100).toFloat())); d[o + 48 + k] = lin.second.toFloat() }
                    else set(28 + 2 * k, Pair(1f, max(0.0, NNEnvLength.resolve(l, 0.0) ?: 0.0).toFloat()))
                    continue
                }
                val v = length(s?.get(p)); set(28 + 2 * k, if (v.first == 0f) Pair(1f, 0f) else v)
            }
            for ((k, p) in listOf(NNProp.borderLeftWidth, NNProp.borderRightWidth, NNProp.borderTopWidth, NNProp.borderBottomWidth).withIndex()) {
                d[o + 36 + k] = (s?.get(p)?.number ?: 0.0).toFloat() // the computed widths, as NNYoga gives them to Yoga
            }
            d[o + 40] = if (s == null || s[NNProp.boxSizing].keyword == "border-box") 0f else 1f
            d[o + 41] = s?.get(NNProp.aspectRatio)?.number?.toFloat() ?: Float.NaN
            d[o + 42] = (OVERFLOW[s?.get(NNProp.overflowX)?.keyword ?: "visible"] ?: 0).toFloat()
            d[o + 43] = (OVERFLOW[s?.get(NNProp.overflowY)?.keyword ?: "visible"] ?: 0).toFloat()
            d[o + 44] = s?.let { keyword(it[NNProp.alignSelf], ITEMS) } ?: -1f
            d[o + 45] = s?.let { keyword(it[NNProp.justifySelf], ITEMS) } ?: -1f
            // nn_grid's flags: 1 replaced (start-aligned under justify-self: normal, and compressible): pictures and inline
            // svg; 2 compressible only (Sizing 3 §5.2.2): form controls, which stretch as divs; web islands, native views: 0
            d[o + 46] = when (item.kind) { NNBox.Kind.IMAGE, NNBox.Kind.HOSTED -> 1f; NNBox.Kind.CONTROL -> 2f; else -> 0f }
        }
    }
}

/** The lines of the last grid the C++ engine laid out (nn_grid_last_lines), for its absolutely positioned children: their
 *  containing block is the grid area their lines give (Grid §9.1); a side that is `auto`, a line outside the grid or a
 *  span alone is the grid's padding edge. */
internal class NNGridLines(private val data: FloatArray) {
    companion object {
        fun last(): NNGridLines? {
            val n = NNGridCpp.lastLines(null)
            if (n <= 0) return null
            val out = FloatArray(n)
            return if (NNGridCpp.lastLines(out) == n) NNGridLines(out) else null
        }
    }

    /** The content-box edges of an absolutely positioned child's grid area on one axis, from its (named lines resolved)
     *  start and end: null for a padding edge. Two lines in the wrong order swap, equal ones leave the end auto (§8.3.1). */
    fun edges(start: NNStyleValue?, end: NNStyleValue?, column: Boolean): Pair<Float?, Float?> {
        if (data.size < 3) return Pair(null, null)
        val o = if (column) 0 else 3 + 2 * data[2].toInt()
        if (data.size < o + 3) return Pair(null, null)
        val neg = data[o].toInt(); val explicit = data[o + 1].toInt(); val n = data[o + 2].toInt()
        if (data.size < o + 3 + 2 * n) return Pair(null, null)
        fun index(v: NNStyleValue?): Int? {
            val k = v?.number?.toInt() ?: return null
            if (k == 0) return null
            val i = (if (k > 0) k - 1 else explicit + k + 1) + neg
            return if (i in 0 until n) i else null
        }
        fun span(v: NNStyleValue?): Int? = ((v as? NNStyleValue.Obj)?.members?.get("span")?.number)?.let { max(1, it.toInt()) }
        var a = index(start); var b = index(end)
        val sa = a; val sb = b
        if (sa != null && sb != null) {
            if (sa > sb) { a = sb; b = sa } else if (sa == sb) b = null
        } else if (sa != null) {
            span(end)?.let { k -> b = if (k < n - sa) sa + k else null } // (not sa + k: a span of 1e20 is Int.MAX_VALUE, which wrapped)
        } else if (sb != null) {
            span(start)?.let { k -> a = if (k <= sb) sb - k else null }
        }
        return Pair(a?.let { data[o + 3 + 2 * it] }, b?.let { data[o + 4 + 2 * it] })
    }
}

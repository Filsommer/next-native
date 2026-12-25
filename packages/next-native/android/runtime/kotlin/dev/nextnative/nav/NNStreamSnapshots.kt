// The snapshots of one route answer as it streams (SPEC §4.2), and which of them replace what a page shows: the twin
// of iOS's NNStreamState and its guard in NNRouter.refresh (ios/Runtime/Navigation/NNRouter.swift). A snapshot shows
// while what is on screen is nothing, a loading state, an incomplete page (a prefetched or bundled shell with holes) or
// an earlier snapshot of the same answer; the first one only when it renders everything outside Suspense boundaries
// (React commits nothing of a tree with a hole outside every boundary: a page without Suspense renders once, complete),
// and over a loading state or a shell only when it leaves fewer holes or shows more ([fillsMore]); never one whose answer has no row outstanding
// (the parser's `isComplete`: the complete payload follows from the same parser), and none once the answer is complete
// (its payload replaces whatever snapshot still waits). Over complete content only for another URL of the page shown,
// and only where React's transition would commit a fallback (`commitsFallback`: a new boundary, never an old one).
// Pure (JVM tests): app/NNRouteRequest feeds it, app/NNNavigator asks it.

package dev.nextnative.nav

import dev.nextnative.flight.FlightDataBytes
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.flight.NNModuleMap
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload

class NNStreamSnapshots(moduleMap: NNModuleMap?) {
    private val parser = FlightStreamParser(moduleMap)

    /** A snapshot of this answer is on screen: the later ones show without the guard (iOS `streamed`). */
    @Volatile var streamed = false
    /** The answer is complete: no snapshot shows any more (iOS `finished`). */
    @Volatile var finished = false

    // (feed, snapshot and finish hold this object's lock: a launch's last paced snapshot may run on its own thread
    // while nn-core feeds the parts after the hold: Paced)

    /** The answer's next bytes, handed over (the parser keeps slices of them). */
    @Synchronized fun feed(bytes: ByteArray) = parser.feedOwned(bytes)

    /** The best tree for the rows so far; null until row 0 has arrived. */
    @Synchronized fun snapshot(): NNRoutePayload? = parser.snapshot().takeIf { it.tree.isNotEmpty() }

    /** The complete answer from the same parser (`body`: every byte fed; throws FlightPayloadError.Truncated as
     *  Flight.parseResponse does). */
    @Synchronized fun finish(body: ByteArray): NNRoutePayload {
        parser.finish()
        return parser.finalPayload(FlightDataBytes(body), response = true)
    }

    /** The parts of an answer while nn-core cannot take them (the launch's first-frame hold, app/NNLaunch.Held: nn-core
     *  waits for these rows): fed on the caller's thread (the network's), their snapshots taken on a thread of their own
     *  (a 16 MB stack, Flight's: FlightStack), as the navigation's on nn-core (app/NNRouteRequest.Feeder): right away,
     *  then at most every `everyMs`, always including the rows before a pause; and after a snapshot that took t, not
     *  before 4 t more (the parts wait while one builds: at most a fifth of the time). A big answer that arrives at once
     *  is so built a few times instead of once per part (a snapshot after each part: 249 ms instead of 1 ms on the host JVM for
     *  327 kB in 160 parts, the answer read 2-3.5 s later on the emulator: android-streaming-parity-skeptic §1).
     *  `take`: each snapshot (from row 0 on), on the snapshot thread; none once `stop`ped or the answer is complete. */
    class Paced(private val stream: NNStreamSnapshots, private val everyMs: Long = 50, private val take: (NNRoutePayload) -> Unit) {
        private val lock = Object()
        private var scheduled = false
        private var last = Long.MIN_VALUE / 2
        private var gap = everyMs
        /** Parts came since the snapshot being built began. */
        private var fed = false
        @Volatile private var stopped = false
        /** Snapshots taken (tests). */
        @Volatile var taken = 0
            private set

        fun feed(bytes: ByteArray) {
            stream.feed(bytes)
            synchronized(lock) {
                fed = true
                if (scheduled || stopped) return
                schedule(last + gap - now())
            }
        }

        /** No snapshot after this one (the complete answer, or the hold ended: the parts go to nn-core). */
        fun stop() { stopped = true }

        // (lock held) one snapshot waits at a time, the next one only once it is built
        private fun schedule(ms: Long) {
            scheduled = true
            pool.schedule({ deliver() }, maxOf(0L, ms), java.util.concurrent.TimeUnit.MILLISECONDS)
        }

        private fun deliver() {
            synchronized(lock) { fed = false }
            val start = now()
            val p = if (stopped || stream.finished) null else stream.snapshot()
            val end = now()
            synchronized(lock) {
                last = end
                gap = maxOf(everyMs, 4 * (end - start))
                scheduled = false
                if (fed && !stopped) schedule(gap) // (the rows that came meanwhile)
            }
            if (p == null || stopped) return
            taken++
            take(p)
        }

        private fun now() = System.nanoTime() / 1_000_000

        companion object {
            /** One thread for every paced answer, gone when idle (a launch has one). */
            private val pool by lazy {
                java.util.concurrent.ScheduledThreadPoolExecutor(1) { r ->
                    Thread(null, { dev.nextnative.flight.FlightStack.markCurrentThread(); r.run() }, "nn-snapshots",
                        dev.nextnative.flight.FlightStack.size.toLong()).apply { isDaemon = true }
                }.apply { setKeepAliveTime(5, java.util.concurrent.TimeUnit.SECONDS); allowCoreThreadTimeOut(true) }
            }
        }
    }

    /** Whether `snapshot` replaces what the page shows: `current` (null: nothing), a loading state when `loading`;
     *  `depth`: the segment a segment entry swaps (0: the whole page, [holdsSwap]).
     *  `samePage`: the answer is another URL of the page shown (other search params, NNNavigator.showInPlace). Next
     *  applies it in a transition and keeps the page's segment (its React key has no search params), so complete
     *  content stays until the answer is in, except where a boundary is new (`commitsFallback`). `remounted`: an island
     *  remounted its server children since the URL changed (a key in a client component: Next's
     *  searchparams-reuse-loading keys its layout's children by `q`). */
    fun shows(snapshot: NNRoutePayload, current: NNRoutePayload?, loading: Boolean, samePage: Boolean = false, remounted: Boolean = false,
              depth: Int = 0): Boolean {
        // (no row outstanding: the answer is all there, its payload from the same parser replaces what shows next;
        // showing the snapshot too would render the page twice. Rows that are no node of the tree count: streamed
        // metadata, a promise a client component gets)
        if (finished || snapshot.isComplete) return false
        // next dev's staged render: nothing of the answer before its `_revealAfter` row (as Next's client; iOS NNRouter)
        if (snapshot.awaitsReveal) return false
        if (streamed) return true
        if (holdsSwap(snapshot, depth)) return false
        if (samePage && current != null && !loading && isComplete(current)) return commitsFallback(snapshot.tree, current.tree, remounted)
        return current == null || (loading || !isComplete(current)) && fillsMore(snapshot.tree, current.tree)
    }

    companion object {
        /** Whether a page that shows `payload` would take a snapshot at all (iOS: the request's `partial` is set only
         *  then): nothing shows, its loading state, or a page with holes. */
        fun wanted(payload: NNRoutePayload?, loading: Boolean, samePage: Boolean = false): Boolean =
            samePage || payload == null || loading || !isComplete(payload)

        /** No hole anywhere and not a fallback shell (iOS NNRouter.isComplete at depth 0). */
        fun isComplete(payload: NNRoutePayload): Boolean = !payload.isFallback && pendingCount(payload.tree) == 0

        /** Over complete content (`current`), whether React's transition to `snapshot` commits now, with a fallback:
         *  some Suspense boundary of `snapshot` that `current` does not have (another key, type or place on the way to
         *  it, or below an island when `remounted`) waits for its rows, and no boundary `current` already shows would
         *  fall back (React then holds the whole transition: what shows stays). Children match by key, else by place,
         *  as React reconciles them; a segment boundary's page segment without its search params (Next's React key). */
        fun commitsFallback(snapshot: List<NNNode>, current: List<NNNode>, remounted: Boolean = false): Boolean {
            var fresh = false
            var held = false
            fun walk(nodes: List<NNNode>, old: List<NNNode>?) {
                for ((i, n) in nodes.withIndex()) {
                    if (held) return
                    val match = old?.let { counterpart(n, i, it) }
                    when (n) {
                        is NNNode.Suspense -> if (hasPendingOutsideSuspense(n.children)) { if (match == null) fresh = true else held = true }
                            else walk(n.children, (match as NNNode.Suspense?)?.children)
                        is NNNode.Element -> walk(n.children, (match as NNNode.Element?)?.children)
                        is NNNode.Client -> walk(n.children, if (remounted) null else (match as NNNode.Client?)?.children)
                        else -> {}
                    }
                }
            }
            walk(snapshot, current)
            return fresh && !held
        }

        /** The node of `old` React reconciles `n` (at `i`) with: the same key and type, or unkeyed at the same place. */
        private fun counterpart(n: NNNode, i: Int, old: List<NNNode>): NNNode? {
            val key = keyOf(n)
            val o = if (key != null) old.firstOrNull { keyOf(it) == key } else old.getOrNull(i)?.takeIf { keyOf(it) == null }
            return o?.takeIf { sameType(n, it) }
        }

        private fun keyOf(n: NNNode): String? = when (n) {
            is NNNode.Element -> n.key
            is NNNode.Client -> n.key
            is NNNode.Suspense -> n.key
            else -> null
        }

        private fun sameType(a: NNNode, b: NNNode): Boolean = when (a) {
            is NNNode.Element -> b is NNNode.Element && a.tag == b.tag &&
                (a.tag != "nn-segment" || segmentKey(a) == segmentKey(b) && a.props["slot"] == b.props["slot"] && a.props["param"] == b.props["param"])
            is NNNode.Client -> b is NNNode.Client && a.ref.id == b.ref.id && a.ref.exportName == b.ref.exportName
            is NNNode.Suspense -> b is NNNode.Suspense
            else -> false
        }

        /** A segment boundary's segment as Next keys it (`__PAGE__?{"q":"2"}` → `__PAGE__`). */
        private fun segmentKey(n: NNNode.Element): String? =
            (n.props["segment"] as? dev.nextnative.model.NNValue.Str)?.value?.let { if (it.startsWith("__PAGE__")) "__PAGE__" else it }

        /** Rows still pending in `nodes` (Suspense children and fallbacks included), and the promises a client
         *  component gets whose row has not come (`pendingPromises`). */
        /** What a tree shows now: its nodes outside every Suspense boundary that still waits (such a boundary shows its
         *  fallback, a placeholder: counted as nothing). iOS NNSegments.shownCount (lockstep). */
        fun shownCount(nodes: List<NNNode>): Int = nodes.sumOf { node ->
            when (node) {
                is NNNode.Text, is NNNode.LazyRows -> 1
                is NNNode.Element -> 1 + shownCount(node.children)
                is NNNode.Client -> 1 + shownCount(node.children)
                is NNNode.Suspense -> if (hasPendingOutsideSuspense(node.children)) 0 else shownCount(node.children)
                else -> 0
            }
        }

        /** Whether a snapshot replaces `current` (a loading state, a shell with holes): it leaves fewer holes, or it shows
         *  more: a shell's hole the answer fills with content that has a boundary of its own still waiting (one hole for
         *  one) shows as it streams, as in the browser, not once complete (skew-lab-decisions fix,
         *  ppr-partial-hydration). iOS NNSegments.fillsMore (lockstep). */
        fun fillsMore(snapshot: List<NNNode>, current: List<NNNode>): Boolean =
            pendingCount(snapshot) < pendingCount(current) || shownCount(snapshot) > shownCount(current)

        fun pendingCount(nodes: List<NNNode>): Int = nodes.sumOf { node ->
            when (node) {
                is NNNode.Pending -> 1
                is NNNode.Element -> pendingCount(node.children)
                is NNNode.Client -> pendingCount(node.children) + pendingPromises(node.props.values)
                is NNNode.Suspense -> pendingCount(node.children) + pendingCount(node.fallback)
                else -> 0
            }
        }

        /** Pending `$@` promises in a client component's props (`{"$nnPromise": row, "status": "pending"}`, at any
         *  depth of its plain values): holes as pending rows are (a cacheComponents shell's dynamic promise, which Next
         *  never sends in the shell). iOS: NNSegments.pendingPromises (lockstep). */
        fun pendingPromises(values: Collection<dev.nextnative.model.NNValue>): Int = values.sumOf { v ->
            when (v) {
                is dev.nextnative.model.NNValue.Obj ->
                    if (v.members.containsKey("\$nnPromise") && (v.members["status"] as? dev.nextnative.model.NNValue.Str)?.value == "pending") 1
                    else pendingPromises(v.members.values)
                is dev.nextnative.model.NNValue.Arr -> pendingPromises(v.items)
                else -> 0
            }
        }

        /** Whether React's transition holds what shows for `payload`: a pending row outside every Suspense boundary of
         *  what the navigation swaps in (`depth`: the segment a segment entry swaps, 0: the whole page). A boundary above
         *  that segment already shows, so it never falls back: a root loading.tsx shows nothing on a tap from /orders to
         *  /orders/1, the list stays (v0-tap-behaviour-default §5; iOS NNRouter `hasPendingOutsideSuspense(
         *  NNSegments.content(payload, depth:))`, the whole tree without the segment's boundary: held). */
        fun holdsSwap(payload: NNRoutePayload, depth: Int): Boolean {
            if (depth <= 0) return hasPendingOutsideSuspense(payload.tree)
            val content = NNIntercepts.slotNode(payload.tree, "children", depth)?.let { listOf(it) }
                ?: payload.tree.takeIf { NNRoutes.topDepth(it) == null } ?: return true
            return hasPendingOutsideSuspense(content)
        }

        /** Whether a pending row would leave a hole outside every Suspense boundary (rendered, it would show nothing). */
        fun hasPendingOutsideSuspense(nodes: List<NNNode>): Boolean = nodes.any { node ->
            when (node) {
                is NNNode.Pending -> true
                is NNNode.Element -> hasPendingOutsideSuspense(node.children)
                is NNNode.Client -> hasPendingOutsideSuspense(node.children)
                is NNNode.Suspense -> hasPendingOutsideSuspense(node.fallback)
                else -> false
            }
        }
    }
}

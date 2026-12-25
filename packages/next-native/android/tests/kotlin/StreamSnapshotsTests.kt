// Streamed release navigations on Android (nav/NNStreamSnapshots.kt, app/NNRouteRequest's snapshots): the answers of
// the android-streamed-navigations probe (tests/stream: a page under a loading.tsx, a page with a Suspense list, a page
// with neither, each awaiting 2.5 s; captured from `next start`) fed row by row, and which snapshots replace what a page
// shows: nothing, its loading state, complete content (iOS NNRouter.refresh's rule); asn-skeptic's answers (another URL
// of the page shown, rows outstanding that are no node of the tree: report android-streamed-navigations §9). Run by
// tests/run.sh.
import dev.nextnative.flight.Flight
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNStreamSnapshots
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private fun check(ok: Boolean, message: () -> String) { if (!ok) failures.add(message()) }

private fun text(nodes: List<NNNode>): String = nodes.joinToString("") { n ->
    when (n) {
        is NNNode.Text -> n.value
        is NNNode.Element -> text(n.children)
        is NNNode.Client -> text(n.children)
        // what renders: the children once complete, else the fallback
        is NNNode.Suspense -> if (NNStreamSnapshots.pendingCount(n.children) == 0) text(n.children) else text(n.fallback)
        else -> ""
    }
}

/** The answer's rows (each with its newline), as parts of a stream. */
private fun rows(bytes: ByteArray): List<ByteArray> {
    val out = ArrayList<ByteArray>()
    var start = 0
    for (i in bytes.indices) if (bytes[i] == '\n'.code.toByte()) { out.add(bytes.copyOfRange(start, i + 1)); start = i + 1 }
    if (start < bytes.size) out.add(bytes.copyOfRange(start, bytes.size))
    return out
}

/** Feeds `answer` row by row; after each row the page (showing `current`, a loading state when `loading`; a shown
 *  snapshot becomes what it shows, as the navigator renders it) is asked. The texts of the snapshots shown, the stream. */
private fun stream(answer: ByteArray, current: NNRoutePayload?, loading: Boolean, rowsFed: Int = Int.MAX_VALUE): Pair<List<String>, NNStreamSnapshots> {
    val s = NNStreamSnapshots(null)
    val shown = ArrayList<String>()
    var showing = current
    var isLoading = loading
    for (row in rows(answer).take(rowsFed)) {
        s.feed(row)
        val snapshot = s.snapshot() ?: continue
        if (s.shows(snapshot, showing, isLoading)) { s.streamed = true; showing = snapshot; isLoading = true; shown.add(text(snapshot.tree)) }
    }
    return shown to s
}

fun main(args: Array<String>) {
    val dir = File(args[0])
    val slow = File(dir, "slow.rsc").readBytes()
    val suspense = File(dir, "suspense.rsc").readBytes()
    val plain = File(dir, "plain.rsc").readBytes()
    val last = { b: ByteArray -> rows(b).size - 1 } // (the page's own row comes last: the 2.5 s)

    // nothing on screen: the loading.tsx fallback and the Suspense fallback show from the first rows, before the data
    run {
        val (shown, _) = stream(slow, null, false, last(slow))
        check(shown.isNotEmpty() && shown.first().contains("Loading slow page") && !shown.first().contains("slow 1 ready")) { "slow over nothing: $shown" }
    }
    run {
        val (shown, _) = stream(suspense, null, false, last(suspense))
        check(shown.isNotEmpty() && shown.first().contains("Suspense page (shown at once)") && shown.first().contains("Loading list")) { "suspense over nothing: $shown" }
    }
    // a page without Suspense: its rows before the page's leave a hole outside every boundary, and the last one leaves
    // none (the complete payload follows from the same parser): no snapshot shows (one render, complete)
    run {
        val (shown, _) = stream(plain, null, false)
        check(shown.isEmpty()) { "plain over nothing showed snapshots: $shown" }
    }
    // the whole answer of a page with a Suspense list: the fallback shows, the complete snapshot does not (the final
    // payload renders the list once)
    run {
        val (shown, _) = stream(suspense, null, false)
        check(shown.isNotEmpty() && shown.none { it.contains("list ready") }) { "suspense, the whole stream: $shown" }
    }
    // complete content on screen: no snapshot replaces it (the whole answer does)
    val complete = Flight.parseResponse(suspense, null)
    check(NNStreamSnapshots.isComplete(complete) && !NNStreamSnapshots.wanted(complete, false)) { "a complete page wants no snapshots" }
    run {
        val (shown, _) = stream(slow, complete, false)
        check(shown.isEmpty()) { "slow over complete content: $shown" }
    }
    // its loading state on screen (the first snapshot with the loading fallback): a later snapshot shows only when it
    // fills a hole (the page's row), not one with as many holes
    run {
        val s = NNStreamSnapshots(null)
        val all = rows(slow)
        var loadingState: NNRoutePayload? = null
        for (row in all.dropLast(1)) { s.feed(row); s.snapshot()?.takeIf { text(it.tree).contains("Loading slow page") }?.let { if (loadingState == null) loadingState = it } }
        val same = s.snapshot()!!
        check(loadingState != null && !s.shows(same, loadingState, true)) { "over its loading state: a snapshot with as many holes shows" }
        s.feed(all.last())
        val full = s.snapshot()!!
        check(!s.shows(full, loadingState, true) && text(full.tree).contains("slow 1 ready")) { "over its loading state: the complete snapshot shows (the final payload follows)" }
        // once complete, nothing more shows; the final payload is the same parser's and equals the whole parse
        s.finished = true
        check(!s.shows(full, null, false)) { "a finished answer's snapshot shows" }
        val final = s.finish(slow)
        check(final.tree == Flight.parseResponse(slow, null).tree) { "the streamed final payload differs from the whole parse" }
    }
    // over a loading state with two holes: the Suspense page's snapshot (its list pending: one hole) fills one and
    // shows; over one with a single hole it shows too: it fills that hole with the page, whose own list still waits
    // (as React reveals it; before skew-lab-decisions' fix it waited for the complete answer: fewer holes only)
    run {
        fun state(holes: Int) = NNRoutePayload(NNRoutePayload.Kind.INITIAL, null, null,
            listOf(NNNode.Suspense(listOf(NNNode.Text("Loading…")), (1..holes).map { NNNode.Pending("h$it") })),
            NNRouteMetadata(), NNRouteResources(), emptyList(), false)
        val s = NNStreamSnapshots(null)
        for (row in rows(suspense).dropLast(1)) s.feed(row)
        val withFallback = s.snapshot()!!
        check(NNStreamSnapshots.pendingCount(withFallback.tree) == 1) { "the Suspense page's snapshot: ${NNStreamSnapshots.pendingCount(withFallback.tree)} holes" }
        check(s.shows(withFallback, state(2), true)) { "over a loading state with two holes: the snapshot with one does not show" }
        check(NNStreamSnapshots(null).shows(withFallback, state(1), true)) { "over a loading state with one hole: the page's snapshot with one of its own does not show" }
    }
    // a `$@` promise a client component gets whose row has not come is a hole (a cacheComponents shell's cookies()
    // promise: Next's segment-cache/prefetch-partial-rsc), a settled one is not; nested in plain values too (iOS RoutingTests)
    run {
        val ref = dev.nextnative.model.NNClientRef("1", "app/providers.tsx", "default", null)
        val pending = NNValue.Obj(mapOf("status" to NNValue.Str("pending"), "\$nnPromise" to NNValue.Str("b")))
        val settled = NNValue.Obj(mapOf("status" to NNValue.Str("fulfilled"), "value" to NNValue.Obj(mapOf("name" to NNValue.Str("Guest"))), "\$nnPromise" to NNValue.Str("7")))
        check(NNStreamSnapshots.pendingCount(listOf(NNNode.Client(ref, null, mapOf("userPromise" to pending), emptyList()))) == 1) { "a pending promise prop is not a hole" }
        check(NNStreamSnapshots.pendingCount(listOf(NNNode.Client(ref, null, mapOf("data" to NNValue.Arr(listOf(NNValue.Obj(mapOf("p" to pending))))), emptyList()))) == 1) { "a nested pending promise is not a hole" }
        check(NNStreamSnapshots.pendingCount(listOf(NNNode.Client(ref, null, mapOf("userPromise" to settled), emptyList()))) == 0) { "a settled promise prop is a hole" }
    }
    // another URL of the page shown (other search params, asn-skeptic's probe: Chrome 157 on `next start`): Next applies
    // it in a transition and the page segment's React key has no search params, so complete content stays until the
    // answer is in: under the page's own loading.tsx (/sp1), a page whose root is a Suspense (/sp2), a parent's
    // loading.tsx (/par/sp3). `*.early.rsc`: the bytes of the first second; the complete answer stands for the content
    for (name in listOf("sp1-q-2", "sp2-q-2", "par-sp3-q-2")) {
        val content = Flight.parseResponse(File(dir, "$name.rsc").readBytes(), null)
        val s = NNStreamSnapshots(null)
        s.feed(File(dir, "$name.early.rsc").readBytes())
        val snap = s.snapshot()!!
        check(NNStreamSnapshots.isComplete(content) && !s.shows(snap, content, false, samePage = true)) { "$name, same page over complete content: a snapshot replaces it ('${text(snap.tree).take(60)}')" }
        // (over nothing, or after a JS remount of server children above the boundary: the fallback shows)
        check(NNStreamSnapshots(null).shows(snap, null, false) || name == "par-sp3-q-2") { "$name over nothing: no snapshot" }
    }
    // a boundary with a new key is a new boundary: React shows its fallback in the transition (`<Suspense key={q}>`, the
    // documented way; asn-skeptic's /k2 = /sp2 with its Suspense keyed by q). Same key: the content stays.
    run {
        fun keyed(name: String, key: String) = String(File(dir, name).readBytes(), Charsets.ISO_8859_1)
            .replace("\"\$a\",null,{\"fallback", "\"\$a\",\"$key\",{\"fallback").toByteArray(Charsets.ISO_8859_1)
        val early = keyed("sp2-q-2.early.rsc", "2")
        val s = NNStreamSnapshots(null)
        s.feed(early)
        val snap = s.snapshot()!!
        val q1 = Flight.parseResponse(keyed("sp2-q-2.rsc", "1"), null)
        val q2 = Flight.parseResponse(keyed("sp2-q-2.rsc", "2"), null)
        check(text(snap.tree).contains("Loading sp2")) { "keyed sp2: the snapshot shows no fallback: '${text(snap.tree).take(60)}'" }
        check(s.shows(snap, q1, false, samePage = true)) { "Suspense key 1 -> 2 over complete content: its fallback does not show" }
        check(!NNStreamSnapshots(null).shows(snap, q2, false, samePage = true)) { "Suspense key 2 -> 2 over complete content: the fallback replaces it" }
        // the stream's rows outside the boundary (a key in a row before it): the walk matches keyed children by key
        check(!NNStreamSnapshots.commitsFallback(snap.tree, snap.tree)) { "a snapshot over itself commits a fallback" }
    }
    // an island above the boundary remounted its server children since the URL changed (a key in a client component:
    // Next's searchparams-reuse-loading keys its layout's children by q): the boundaries below it are new
    run {
        val ref = dev.nextnative.model.NNClientRef("7", "app/k1/layout.tsx", "default", null)
        fun page(inner: List<NNNode>) = listOf(NNNode.Client(ref, null, emptyMap(), listOf(NNNode.Element("nn-segment", null,
            mapOf("slot" to dev.nextnative.model.NNValue.Str("children"), "segment" to dev.nextnative.model.NNValue.Str("__PAGE__")),
            listOf(NNNode.Suspense(listOf(NNNode.Text("Loading k1…")), inner))))))
        val content = page(listOf(NNNode.Text("k1 q=1")))
        val waiting = page(listOf(NNNode.Pending("8")))
        check(!NNStreamSnapshots.commitsFallback(waiting, content)) { "unkeyed island: the loading.tsx replaces the content" }
        check(NNStreamSnapshots.commitsFallback(waiting, content, remounted = true)) { "remounted island: its loading.tsx does not show" }
        // a boundary that stays (the parent's) and a new one: React holds the transition, the content stays
        val both = listOf(NNNode.Suspense(listOf(NNNode.Text("outer")), listOf(NNNode.Pending("9"))), waiting[0])
        check(!NNStreamSnapshots.commitsFallback(both, listOf(NNNode.Suspense(listOf(NNNode.Text("outer")), listOf(NNNode.Text("x"))), content[0]), remounted = true)) {
            "an old boundary falls back: the transition commits" }
        // another page segment (not the same page's search params): a new boundary
        val other = listOf(NNNode.Element("nn-segment", null, mapOf("slot" to dev.nextnative.model.NNValue.Str("children"),
            "segment" to dev.nextnative.model.NNValue.Str("__PAGE__?{\"q\":\"2\"}")), listOf(NNNode.Suspense(listOf(NNNode.Text("L")), listOf(NNNode.Pending("8"))))))
        val shown = listOf(NNNode.Element("nn-segment", null, mapOf("slot" to dev.nextnative.model.NNValue.Str("children"),
            "segment" to dev.nextnative.model.NNValue.Str("__PAGE__?{\"q\":\"1\"}")), listOf(NNNode.Suspense(listOf(NNNode.Text("L")), listOf(NNNode.Text("c"))))))
        check(!NNStreamSnapshots.commitsFallback(other, shown)) { "the page segment's search params count as a key" }
    }
    check(NNStreamSnapshots.wanted(complete, false, samePage = true)) { "same page wants snapshots" }
    // rows outstanding that are no node of the tree (asn-skeptic): a slow generateMetadata (its outlet's promise and the
    // head arrive 3 s after the page's row) and use(promise) (the promise's row): Chrome shows the page / the title and
    // the fallback at once; the snapshot shows (the parser: not complete), the one of all rows does not
    for (name in listOf("meta", "usep")) {
        val s = NNStreamSnapshots(null)
        s.feed(File(dir, "$name.early.rsc").readBytes())
        val snap = s.snapshot()!!
        check(!snap.isComplete && s.shows(snap, null, false)) { "$name, first second, over nothing: no snapshot (pending nodes ${NNStreamSnapshots.pendingCount(snap.tree)}, complete ${snap.isComplete})" }
        val whole = File(dir, "$name.rsc").readBytes()
        val (shown, t) = stream(whole, null, false)
        val final = t.finish(whole)
        check(shown.isNotEmpty() && t.snapshot()!!.isComplete && !t.shows(t.snapshot()!!, null, false)) { "$name: the snapshot of all rows shows, or none did ($shown)" }
        check(final.tree == Flight.parseResponse(whole, null).tree) { "$name: the streamed final payload differs from the whole parse" }
    }
    // the wanted rule: nothing, a loading state, a shell with holes
    check(NNStreamSnapshots.wanted(null, false) && NNStreamSnapshots.wanted(complete, true)) { "wanted: nothing / a loading state" }
    val holes = stream(suspense, null, false, last(suspense)).second.snapshot()!!
    check(NNStreamSnapshots.wanted(holes, false)) { "wanted: a page with holes" }

    // nav-transitions: a modal route's answer streams (photo-modal.rsc: the nav-transitions probe's intercepted
    // `/photo/1` from `/`, its details in a Suspense awaiting 2.5 s): NNNavigator.fetch takes a snapshot once the slot's
    // rows show the intercepting route, so the modal's title and its fallback show before the details (MAIN read the
    // whole answer: nothing until the details)
    run {
        val modal = File(dir, "photo-modal.rsc").readBytes()
        val whole = Flight.parseResponse(modal, null)
        val depth = (0..4).firstOrNull { NNIntercepts.showsInterception(whole.tree, "modal", it) }
        check(depth != null) { "the modal answer shows no interception in @modal" }
        val s = NNStreamSnapshots(null)
        val shown = ArrayList<String>()
        var showing: NNRoutePayload? = null
        var before = 0 // snapshots taken before the slot's rows arrived (not shown)
        for (row in rows(modal).dropLast(1)) {
            s.feed(row)
            val snapshot = s.snapshot() ?: continue
            if (!NNIntercepts.showsInterception(snapshot.tree, "modal", depth ?: 1)) { before++; continue }
            if (s.shows(snapshot, showing, showing != null)) { s.streamed = true; showing = snapshot; shown.add(text(snapshot.tree)) }
        }
        check(shown.isNotEmpty() && shown.first().contains("Photo 1 (modal)") && shown.first().contains("Loading details")) { "modal: its title and fallback before the details: $shown" }
        check(shown.none { it.contains("details 1 ready") }) { "modal: the details before the last row: $shown" }
    }

    // v0-tap-behaviour-default §5: a root loading.tsx (root-loading*.rsc, the skeptic's repro: /orders/1, 1.5 s per
    // request, asked from /orders; .early = its first 0.8 s). Its boundary is above the segment a tap from /orders swaps
    // ([id], depth 2), so React's transition keeps the list (Chrome): no snapshot shows (MAIN showed the first rows, the
    // whole-tree rule: the screen went white for 1.2 s); a tap from / (orders, depth 1) or a page over nothing shows it
    run {
        val s = NNStreamSnapshots(null)
        s.feed(File(dir, "root-loading.early.rsc").readBytes())
        val snap = s.snapshot()!!
        check(!snap.isComplete && text(snap.tree).contains("Loading (root)")) { "root loading: the early rows show no loading state: ${text(snap.tree)}" }
        check(!s.shows(snap, null, false, depth = 2)) { "root loading: a swap of [id] (depth 2) shows the first rows, nothing where the list was" }
        check(s.shows(snap, null, false, depth = 1)) { "root loading: a swap of orders (depth 1) does not show the loading state" }
        check(s.shows(snap, null, false)) { "root loading: over nothing, the loading state does not show" }
        val whole = File(dir, "root-loading.rsc").readBytes()
        val (shown, t) = stream(whole, null, false)
        check(shown.isNotEmpty() && NNStreamSnapshots.holdsSwap(t.snapshot()!!, 2).not() && text(t.finish(whole).tree).contains("Order 1")) { "root loading: the whole answer" }
    }

    // the launch's first-frame hold (NNStreamSnapshots.Paced, android-streaming-parity-skeptic §1): an answer that arrives
    // at once in many parts is built about once, not once per part (MAIN: a snapshot after each of 160 parts, 249 ms
    // instead of 1 ms for 327 kB); the rows before a pause are in a snapshot; none after `stop`
    run {
        val whole = slow
        val s = NNStreamSnapshots(null)
        val got = java.util.Collections.synchronizedList(ArrayList<NNRoutePayload>())
        val paced = NNStreamSnapshots.Paced(s, 50) { got.add(it) }
        // (the pause right after row 0, the tree's, so a snapshot of the rows before it has one)
        val half = String(whole, Charsets.ISO_8859_1).let { t -> t.indexOf('\n', t.indexOf("\n0:") + 1) + 1 }
        check(half in 1 until whole.size) { "paced: slow.rsc has no row 0 before its last row" }
        var o = 0
        while (o < half) { val e = minOf(o + 16, half); paced.feed(whole.copyOfRange(o, e)); o = e }
        val parts = (half + 15) / 16
        Thread.sleep(200)
        val reference = NNStreamSnapshots(null).also { it.feed(whole.copyOfRange(0, half)) }.snapshot()
        check(paced.taken in 1..3) { "paced: ${paced.taken} snapshots for $parts parts fed at once (at most 3)" }
        check(reference != null && got.isNotEmpty() && text(got.last().tree) == text(reference.tree)) { "paced: the last snapshot lacks the rows before the pause" }
        val before = paced.taken
        while (o < whole.size) { val e = minOf(o + 16, whole.size); paced.feed(whole.copyOfRange(o, e)); o = e }
        Thread.sleep(200)
        check(paced.taken - before in 1..3) { "paced, after the pause: ${paced.taken - before} snapshots" }
        paced.stop()
        paced.feed(ByteArray(0))
        Thread.sleep(100)
        check(got.size == paced.taken && paced.taken - before <= 3) { "paced: a snapshot after stop" }
        check(text(s.finish(whole).tree) == text(Flight.parseResponse(whole, null).tree)) { "paced: the complete answer differs from one parse" }
    }

    if (failures.isEmpty()) { println("stream snapshots: all passed"); return }
    failures.forEach { println("FAIL $it") }
    exitProcess(1)
}

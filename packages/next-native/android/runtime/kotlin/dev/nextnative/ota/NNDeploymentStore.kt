// OTA by deployment, the device's store and policy (SPEC §15–§6, §11), the twin of
// ios/Runtime/App/NNDeploymentStore.swift. java.* and the core only (no android.*): the JVM harness (android/tests,
// OTATests.kt) runs it against the shared JSON vectors (src/compiler/test-fixtures/ota/vectors.json) and the iOS
// harness's store checks (ios/Tests/OTA/main.swift).
//
// A deployment is one `next build` on the server, named by its key: the `x-nextjs-deployment-id` response header, else
// the payload's build id (`b`), Next's own rule. The app runs one deployment at a time (current): its islands, style
// table, module map, Server Action ids and routing. The binary's embedded bundle is the first one. A new deployment is
// prepared (manifest, missing blobs verified by their sha256 name, its initial route's static shell) and adopted only at
// a safe point (app/NNDeployment.kt):
//
//   noBackupFilesDir/next-native/ota/   (never backed up)
//     state.json          {current, pending, previous, binary, switchedAt, bad}
//     d/<key>.json        manifests (as published: /_next/static/nn/<key>/android.json)
//     d/<key>.initial.rsc the static shell of the deployment's initial route (Next's `/_full` segment prefetch): the first
//                         frame of a cold launch, offline too; part of the deployment's files, stored only whole (`isShell`);
//                         empty when the deployment proved it has no static shell for the route
//     b/<sha>.<ext>       blobs (the whole sha256 in hex; integrity: NNOTASigning.kt, signed manifests and a
//                         version floor); a blob the APK has (embedded `files`) is never downloaded. The APK keeps the islands as
//                         Hermes bytecode beside their names (`x.js` -> `x.hbc`): an embedded JS blob is evaluated
//                         from that bytecode (the same source compiles to the same bytecode)
//
// Preparing and eviction run on one serial executor (app/NNDeployment.kt); a prepared key is pending (so kept) before
// that executor moves on.

package dev.nextnative.ota

import dev.nextnative.flight.ByteSlice
import dev.nextnative.flight.Flight
import dev.nextnative.flight.FlightJSONReader
import dev.nextnative.flight.FlightTokenizer
import dev.nextnative.flight.FlightValue
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNRoutes
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Callable
import java.util.concurrent.Executors

/** The binary's side of the content contract (compiler/ota.ts `NN_ABI`, `NN_MIN_ABI`; Swift `NNRuntime.abi`). */
object NNABI {
    /** The op stream, `__nnHost`, the style table schema, builtins and module-map semantics this runtime implements. */
    const val ABI = 1
    /** The oldest content ABI it still runs. */
    const val MIN_CONTENT_ABI = 1

    /** A deployment runs iff it supports this binary and this binary supports it (a manifest's `runtime`). */
    fun runs(runtime: Map<String, Any?>?): Boolean {
        if (runtime == null) return true
        val abi = NNJSON.asInt(runtime["abi"]) ?: return false
        val minAbi = NNJSON.asInt(runtime["minAbi"]) ?: return false
        return minAbi <= ABI && MIN_CONTENT_ABI <= abi
    }

    /** Whether a binary that reads `supported` (its embedded manifest's `nextSupported`) runs a deployment built with Next
     *  `version` (compiler/next-version.ts `readsNext`, Swift `NNRuntime.readsNext`): another minor's payloads and build
     *  output are formats it does not know. Not known on either side: yes; a prerelease only when listed exactly; a
     *  release when its minor ("16.5") is listed. */
    fun readsNext(version: String?, supported: List<String>?): Boolean {
        if (supported == null || version.isNullOrEmpty()) return true
        if (version in supported) return true
        if ('-' in version.substringBefore('+')) return false
        val parts = version.split('.', '-', '+')
        val major = parts.getOrNull(0)?.toIntOrNull() ?: return true
        val minor = parts.getOrNull(1)?.toIntOrNull() ?: return true
        return "$major.$minor" in supported
    }
}

/** The persisted part of the policy (state.json). */
data class NNDeploymentState(
    /** The deployment the app runs; null until the first launch (then the embedded one). */
    var current: String? = null,
    /** Prepared, adopted at the next safe point. */
    var pending: String? = null,
    /** What `current` replaced (kept for a crash revert and a quick rollback). */
    var previous: String? = null,
    /** The binary that wrote the state (versionName (versionCode) and the embedded key): a new binary starts from its own. */
    var binary: String? = null,
    /** Seconds since 1970 while armed, 0 between pending adoption and the first render. */
    var switchedAt: Double? = null,
    /** One entry per revert of a deployment (a strike): two strikes and it is not adopted again until the server's latest
     *  deployment moves on; a healthy cold launch on it clears its strikes (a switch in place that ran does not). */
    var bad: List<String> = emptyList(),
    /** Rollback protection: the newest `seq` (signing time) of a deployment this device took (prepared, or embedded by its
     *  binary); a manifest signed earlier is refused. Kept across binaries. */
    var seq: Double? = null,
    /** True while a `"require-latest"` first launch has not yet completed a check (so killing the app on the retry
     *  screen still holds the next launch until a check completes). Omitted from JSON when false. */
    var firstLaunchPending: Boolean = false,
    /** Only a matching crash record proves a failed start. */
    var attempt: String? = null,
) {
    /** state.json's text (sorted keys, as the Swift twin writes it). */
    fun json(): String {
        val parts = ArrayList<String>()
        attempt?.let { parts.add("\"attempt\":" + quote(it)) }
        parts.add("\"bad\":[" + bad.joinToString(",") { quote(it) } + "]")
        binary?.let { parts.add("\"binary\":" + quote(it)) }
        current?.let { parts.add("\"current\":" + quote(it)) }
        if (firstLaunchPending) parts.add("\"firstLaunchPending\":true")
        pending?.let { parts.add("\"pending\":" + quote(it)) }
        previous?.let { parts.add("\"previous\":" + quote(it)) }
        seq?.let { parts.add("\"seq\":" + number(it)) }
        switchedAt?.let { parts.add("\"switchedAt\":" + number(it)) }
        return "{" + parts.joinToString(",") + "}"
    }

    companion object {
        /** state.json's object (also the vectors' "state"). */
        fun of(o: Map<String, Any?>?): NNDeploymentState {
            if (o == null) return NNDeploymentState()
            return NNDeploymentState(o["current"] as? String, o["pending"] as? String, o["previous"] as? String, o["binary"] as? String,
                NNJSON.asDouble(o["switchedAt"]), NNJSON.asStringList(o["bad"]) ?: emptyList(), NNJSON.asDouble(o["seq"]),
                o["firstLaunchPending"] == true, o["attempt"] as? String)
        }

        /** A JSON number without an exponent (seconds since 1970 with their fraction: 1792611423.93). */
        fun number(d: Double): String = if (d == Math.floor(d) && Math.abs(d) < 1e15) d.toLong().toString() else java.math.BigDecimal(d).setScale(3, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()

        /** A JSON string literal. */
        fun quote(s: String): String {
            val b = StringBuilder("\"")
            for (c in s) when {
                c == '"' -> b.append("\\\"")
                c == '\\' -> b.append("\\\\")
                c < ' ' -> b.append(String.format("\\u%04x", c.code))
                else -> b.append(c)
            }
            return b.append('"').toString()
        }
    }
}

/** The adoption rules (§5–§6), pure: the same steps run in the Swift and Kotlin tests from one set of JSON vectors. */
object NNDeploymentPolicy {
    /** A cold launch, before anything is read from the store: "reset" (a new binary: its embedded deployment), "revert"
     *  (a recorded crash while armed: back to the previous deployment, else the embedded one, and a strike), "pending" (a
     *  prepared deployment is applied, no network; armed before the launch's first render), or "none". */
    fun launch(s: NNDeploymentState, binary: String, embedded: String, failedAttempt: String?): String {
        if (s.binary != binary || s.current == null) {
            s.set(NNDeploymentState(current = embedded, binary = binary, seq = s.seq)) // (rollback protection outlives the binary)
            return "reset"
        }
        val at = s.switchedAt
        val current = s.current
        if (at != null && at > 0 && current != null) {
            val failed = failedAttempt != null && failedAttempt == s.attempt
            s.switchedAt = null; s.attempt = null
            val back = s.previous ?: (if (current != embedded) embedded else null)
            if (failed && back != null) {
                s.bad = s.bad + current
                s.current = back
                s.previous = null
                s.pending = null
                return "revert"
            }
        }
        val pending = s.pending
        if (pending != null) {
            switchTo(s, pending, now = 0.0, attempt = null)
            return "pending"
        }
        return "none"
    }

    /** Only a completed static shell without body content. Clients, redirects, streams and
     *  styled elements may have work to do even when they have no text. */
    fun blankShell(page: NNRoutePayload): Boolean {
        if (!page.isComplete || page.isPartial == true || page.isFallback || page.awaitsReveal ||
            page.needsRuntimeRequest == true) return false
        fun empty(node: NNNode): Boolean = when (node) {
            is NNNode.Text -> node.value.isBlank()
            is NNNode.Element -> when (node.tag) {
                "html", "body", "nn-segment", "nn-vt" -> node.children.all(::empty)
                "head", "title", "meta", "link", "style", "script" -> true
                else -> false
            }
            is NNNode.Suspense -> node.children.all(::empty)
            else -> false
        }
        return page.tree.all(::empty)
    }

    /** The launch's first render: the crash guard is armed for a deployment adopted at this launch (`switchedAt` 0) and
     *  for every launch on one adopted over the air (the embedded deployment is the binary's own: nothing to go back
     *  to). Returns whether it armed. */
    fun arm(s: NNDeploymentState, embedded: String, now: Double, attempt: String): Boolean {
        if (!(s.switchedAt == 0.0 || (s.switchedAt == null && s.current != null && s.current != embedded))) return false
        s.switchedAt = now
        s.attempt = attempt
        return true
    }

    /** After `launch`: the store lacks files of the current deployment (evicted, damaged). The last complete one runs
     *  instead: previous, else the embedded one (always complete). Returns whether it fell back. */
    fun fallback(s: NNDeploymentState, embedded: String, complete: (String) -> Boolean): Boolean {
        val current = s.current ?: return false
        if (current == embedded || complete(current)) return false
        s.current = s.previous?.takeIf { it == embedded || complete(it) } ?: embedded
        s.previous = null
        s.pending = null
        s.switchedAt = null; s.attempt = null
        return true
    }

    /** What to do with the key the latest check answered: "same", "bad" (reverted twice), "incompatible" (this binary
     *  cannot run it: stay, the update gate decides), "prepared" (already pending), or "prepare". Strikes against other
     *  deployments are dropped: the server moved on. "same" drops a pending one too: the server withdrew it. */
    fun latest(s: NNDeploymentState, key: String, runs: Boolean): String {
        s.bad = s.bad.filter { it == key }
        if (key == s.current) { s.pending = null; return "same" }
        if (s.bad.size >= 2) return "bad"
        if (!runs) return "incompatible"
        if (key == s.pending) return "prepared"
        return "prepare"
    }

    /** A second prepare can finish on the store queue before this switch runs on main.
     *  Keep its pending key for the next launch, even offline. */
    fun switchTo(s: NNDeploymentState, key: String, now: Double, attempt: String?) {
        if (key == s.current) { s.pending = null; return }
        s.previous = s.current
        s.current = key
        if (s.pending == key) s.pending = null
        s.switchedAt = now
        s.attempt = attempt
    }

    /** The deployment ran 2 s after a first frame or a switch (or the app left the foreground): a later launch keeps it.
     *  `launch`: it was a cold launch on it (armed at its first render), which clears its strikes. */
    fun healthy(s: NNDeploymentState, launch: Boolean) {
        s.switchedAt = null; s.attempt = null
        if (launch) s.bad = s.bad.filter { it != s.current }
    }

    /** The one safe point (Q17, design §6.1): whether the screen may change deployment in place by itself `now`. Every
     *  automatic switch in place asks it (NNDeployments.switchNow): only the launch or resume window, within
     *  `windowSeconds` of its start (null: no first frame yet), before the user's first input and with nothing presented
     *  over the screen. After the first input nothing switches by itself: the deployment waits, pending, for the next
     *  cold launch or resume window, or for the user's Reload. */
    fun safePoint(now: Double, windowStart: Double?, firstInput: Double?, presenting: Boolean, windowSeconds: Double = 2.0): Boolean =
        firstInput == null && !presenting && now - (windowStart ?: now) <= windowSeconds

    /** Whether an app running a deployment built at `builtAt` must update to one whose `updates.requiredBefore` is
     *  `requiredBefore` (contract §1.1: strictly earlier; none: nothing is required). */
    fun required(requiredBefore: Double?, builtAt: Double): Boolean = requiredBefore != null && requiredBefore > builtAt

    /** What a prepared deployment does when nothing forces the switch (contract §1.3; iOS's twin, the shared
     *  updates-vectors.json): "switch" at the safe point (`safe`: `safePoint` with held input counted; a deferring screen
     *  holds it, a required update not); "g2" when the session's deployment is gone (`waiting`: the page on top waits for
     *  a navigation's answer it cannot render) and nothing holds the user's work (input, a presentation, a deferring
     *  screen): the tapped page from the new deployment at once; "required" the Update required card; "g1" gone with work
     *  held, or a Server Action's answer (input in flight): "Update to continue"; "pending" for a launch, a resume window
     *  or the user (main's banner where the server answered). */
    fun arrival(safe: Boolean, deferred: Boolean, required: Boolean, waiting: Boolean, action: Boolean, holdsInput: Boolean, presenting: Boolean): String {
        if (safe && (!deferred || required)) return "switch"
        if (waiting && !action && !holdsInput && !presenting && !deferred) return "g2"
        if (required) return "required"
        return if (waiting || action) "g1" else "pending"
    }

    /** `Updates.state` (contract §1.2): the strongest that holds, store > required > ready > downloading > none; the
     *  reason ("required", "gone") with `required`. */
    fun updateState(store: Boolean, required: String?, pending: Boolean, downloading: Boolean): Pair<String, String?> = when {
        store -> "store" to null
        required != null -> "required" to required
        else -> (if (pending) "ready" else if (downloading) "downloading" else "none") to null
    }

    /** A return from the background checks again after this long (`updates.resumeMinutes`, default 30). The caller
     *  measures the time with a clock that runs while the device sleeps (SystemClock.elapsedRealtime). */
    fun checksOnResume(backgroundSeconds: Double, resumeMinutes: Double?): Boolean = backgroundSeconds > (resumeMinutes ?: 30.0) * 60

    /** Whether a cold launch holds the native splash for the first launch's check (docs/guides/updates.md "just
     *  installed"): the first launch of a new binary (`outcome` "reset": a fresh install or a store update) or a
     *  `"require-latest"` launch whose earlier attempt never got an answer (`firstLaunchPending`); with a server, not a
     *  bench launch, not `"embedded"`, and `updates.firstLaunchTimeout` not 0 (0: never wait). */
    fun holdsFirstLaunch(outcome: String, firstLaunch: String?, firstLaunchPending: Boolean, hasServer: Boolean, bench: Boolean,
                         timeoutMs: Double? = null): Boolean {
        if (!hasServer || bench || firstLaunch == "embedded" || timeoutMs == 0.0) return false
        return outcome == "reset" || (firstLaunch == "require-latest" && firstLaunchPending)
    }

    /** The hold's deadline in seconds from its start: `updates.firstLaunchTimeout` ms, default 1 500 (the check and the
     *  download together). */
    fun firstLaunchWait(timeoutMs: Double?): Double = maxOf(timeoutMs ?: 1500.0, 0.0) / 1000

    /** What a first-launch splash hold does when it finishes (`reason`: "same" | "adopted" | "bad" | "incompatible" |
     *  "unreachable" | "unknown" | "failed" | "timeout" (the hold's deadline) | "cap" (the splash's 30 s cap); `working`:
     *  the launch check or a prepare still runs): "reveal", "retry" (the "Connect to the internet" card) or "wait"
     *  (require-latest still working at the deadline or the cap: the splash or the busy card stays). */
    fun firstLaunchEnd(mode: String?, reason: String, working: Boolean = false): String {
        if (reason == "same" || reason == "adopted" || reason == "bad" || reason == "incompatible") return "reveal"
        if (mode != "require-latest") return "reveal"
        return if (working && (reason == "timeout" || reason == "cap")) "wait" else "retry"
    }

    /** The update gate (§11.3): blocks only when the store confirms a newer binary, and then when this build is below
     *  `minimumBuild`, the latest deployment cannot run on it, or this device has known about the newer binary for longer
     *  than `graceWeeks` (`seenDays`: since its first lookup that found it, as Play's `clientVersionStalenessDays`). */
    fun blocks(storeHasNewer: Boolean, build: String, minimumBuild: String?, latestRuns: Boolean, seenDays: Double?, graceWeeks: Double?): Boolean {
        if (!storeHasNewer) return false
        if (minimumBuild != null && compare(build, minimumBuild) < 0) return true
        if (!latestRuns) return true
        if (seenDays != null && seenDays > (graceWeeks ?: 8.0) * 7) return true
        return false
    }

    /** The deployment a server payload names (SPEC §15.1), by Next's rule: the response's `x-nextjs-deployment-id`, else
     *  the payload's build id `b`. Where deployments have ids (`pinnable`), `b` is one build id every deployment shares,
     *  so a response without the header names none: null. Next 16.4 writes no `b` with a deployment id but puts it on the
     *  payload's asset URLs (`deploymentId`, `?dpl=`): that names it where no header comes (a static export's host:
     *  every payload named none, none rendered; client-only-apps fix; iOS NNDeploymentPolicy.payloadDeployment). */
    fun payloadDeployment(header: String?, buildId: String?, deploymentId: String?, pinnable: Boolean): String? =
        header ?: deploymentId ?: (if (pinnable) null else buildId)

    /** Keys whose files the store keeps (eviction drops the rest). */
    fun kept(s: NNDeploymentState): Set<String> = listOfNotNull(s.current, s.pending, s.previous).toSet()

    /** Q20 on the adopted path: the embedded deployment's prerendered pages that deployment `d` renders as built (their
     *  client files are the same in both: `sameClient`), and `all`: every client file is (a prerender of no known page:
     *  the 404 page). The others are not shown: their route's loading state, then the server's page (SPEC §15.3). */
    fun prerenders(embedded: Map<String, Any?>, deployment: Map<String, Any?>): Pair<Set<String>, Boolean> {
        val pages = (NNJSON.asObjectList(NNJSON.asObject(embedded["routing"])?.get("pages")) ?: emptyList())
            .mapNotNull { it["page"] as? String }.filter { sameClient(it, embedded, deployment) }.toSet()
        return pages to sameClient(null, embedded, deployment)
    }

    /** The screen of `page` (a route table pattern; null: no known page) that deployment `a` rendered runs as built on
     *  deployment `b`'s client files: both have the same hash for it (compiler/ota.ts `clientHashes`). A manifest without
     *  hashes (another compiler) never does. */
    fun sameClient(page: String?, a: Map<String, Any?>, b: Map<String, Any?>): Boolean {
        val key = page ?: "*"
        val x = NNJSON.asObject(a["client"])?.get(key) as? String ?: return false
        return x == NNJSON.asObject(b["client"])?.get(key) as? String
    }

    /** A history entry's screen runs as built on deployment `b`: the page at `path` in `a`'s route table (a modal route's
     *  entry: the page under it) and the intercepting routes shown over it (`modals`, their pages) are all the same
     *  client in both. A manifest without a modal's hash never matches it. */
    fun sameScreen(path: String, modals: List<String>, a: Map<String, Any?>, b: Map<String, Any?>, table: NNRoutes?): Boolean =
        sameClient(table?.match(path)?.page?.page, a, b) && modals.all { sameClient(it, a, b) }

    /** A modal route's entry (`route`, intercepted by `interception` from the page whose path is `nextUrl`) is still one on
     *  the deployment whose manifest is `manifest`: the same intercepting route catches it there, into the same slot.
     *  Else (the route removed, moved to another page or slot) it is shown again as its URL's full page. */
    fun keepsInterception(interception: NNIntercepts.Interception, route: String, nextUrl: String, manifest: Map<String, Any?>?): Boolean {
        val m = manifest ?: return false
        val i = NNIntercepts.intercept(m, route, nextUrl) ?: return false
        return i.destination == interception.destination && i.page == interception.page && i.slot == interception.slot && i.depth == interception.depth
    }

    /** The store's newer binary can be installed here: it runs on this OS version (its minimum Android API level; unknown:
     *  yes). One that cannot is no newer binary for the update gate, which never blocks for it (§11.3). */
    fun installable(minimumOs: String?, os: String): Boolean = minimumOs == null || compare(os, minimumOs) >= 0

    /** One order of version strings (versionName, versionCode, the store's version, API levels; Apple's on iOS):
     *  period-separated integers compared left to right, a missing one counting as zero ("0.1.0" is "0.1"; "1.10" is
     *  after "1.9"); a part's leading digits are its number. -1, 0, 1. */
    fun compare(a: String, b: String): Int {
        fun parts(s: String): MutableList<Long> = s.split('.').map { p -> p.takeWhile { it in '0'..'9' }.toLongOrNull() ?: 0L }.toMutableList()
        val x = parts(a)
        val y = parts(b)
        while (x.size < y.size) x.add(0)
        while (y.size < x.size) y.add(0)
        for (i in x.indices) if (x[i] != y[i]) return if (x[i] < y[i]) -1 else 1
        return 0
    }
}

/** next-native.config.json `updates` as a manifest carries it (§11.3, Q17/Q21). A member of another type than expected
 *  is dropped, never a manifest (the embedded one would fail the launch, a published one would never be adopted). */
class NNUpdates(
    val graceWeeks: Double?,
    val resumeMinutes: Double?,
    /** This platform's minimum build number (versionCode): `41` or `"1.2.3"`. */
    val minimumBuild: String?,
    /** `updates.android.lookupUrl`: where the update gate asks for the store's version (Play has no public lookup). */
    val lookupUrl: String?,
    /** An app running a deployment built before this (ms since 1970, the manifests' `builtAt`) must update
     *  (`NEXT_NATIVE_UPDATE_REQUIRED=1`, config `updates.requiredBefore`; NNDeploymentPolicy.required). */
    val requiredBefore: Double? = null,
    /** false: no built-in "A new version is available" banner (the update waits for a launch, a resume window or the
     *  app's own UI); null is true. */
    val prompt: Boolean? = null,
    /** First launch of a newly installed binary: "fallback" (default), "require-latest", or "embedded". */
    val firstLaunch: String? = null,
    /** ms (default 1500): longest the first launch's splash waits for its check and download (0: never). */
    val firstLaunchTimeout: Double? = null,
) {
    companion object {
        fun of(manifest: Map<String, Any?>?, platform: String = "android"): NNUpdates {
            val u = NNJSON.asObject(manifest?.get("updates"))
            val min = NNJSON.asObject(u?.get("minimumBuild"))?.get(platform)
            val text = (min as? String) ?: (min as? Double)?.let { if (it == Math.floor(it) && Math.abs(it) < 1e15) it.toLong().toString() else null }
            return NNUpdates(u?.get("graceWeeks") as? Double, u?.get("resumeMinutes") as? Double, text,
                NNJSON.asObject(u?.get(platform))?.get("lookupUrl") as? String, u?.get("requiredBefore") as? Double, u?.get("prompt") as? Boolean,
                u?.get("firstLaunch") as? String, NNJSON.asDouble(u?.get("firstLaunchTimeout")))
        }

        /** The manifest's `builtAt` (ms since 1970: when `next build` produced the deployment; the embedded and the
         *  published manifest of one build agree). Missing or another type: 0, an older compiler's, older than anything. */
        fun builtAt(manifest: Map<String, Any?>?): Double = manifest?.get("builtAt") as? Double ?: 0.0
    }
}

private fun NNDeploymentState.set(o: NNDeploymentState) {
    current = o.current; pending = o.pending; previous = o.previous; binary = o.binary; switchedAt = o.switchedAt; bad = o.bad; seq = o.seq
    firstLaunchPending = o.firstLaunchPending; attempt = o.attempt
}

/** The binary's own files (the APK's `assets/nn/`; a directory in the JVM tests): read as they are (signed with the app). */
interface NNEmbeddedFiles {
    fun read(path: String): ByteArray?
    fun page(path: String, limit: Int): ByteArray? =
        if (path.endsWith(".rsc")) read(path)?.takeIf { it.size <= limit } else null
}

/** Where a blob is: the embedded bundle's file at `embeddedPath`, or a downloaded `file`. */
class NNBlobRef(val embeddedPath: String?, val file: File?)

/** The files on disk. Thread-safe for reads; preparing and eviction run on one serial executor. */
class NNOTAStore(
    val dir: File,
    /** The embedded bundle's key and its files (path → blob name: a later deployment's blob the APK has). */
    val embeddedKey: String,
    embeddedFiles: Map<String, String>,
    private val embedded: NNEmbeddedFiles,
    /** Whom this binary trusts to sign the deployments it adopts (NNOTASigning). */
    val trust: NNOTASigning.Trust,
    /** The embedded deployment's `seq` (`build --server-deployment` embeds a signed one; a build of local code has none: 0). */
    val embeddedSeq: Double = 0.0,
    /** The Next releases this binary reads (the embedded manifest's `nextSupported`; null: any). */
    val nextSupported: List<String>? = null,
    private val embeddedRoutes: Map<String, Any?> = emptyMap(),
) {
    /** blob name → its path in the embedded bundle */
    private val embeddedBlobs: Map<String, String> = HashMap<String, String>().also { m -> for ((path, blob) in embeddedFiles) m[blob] = path }
    private val lock = Any()
    private var _state: NNDeploymentState = (try { NNJSON.asObject(NNJSON.parse(File(dir, "state.json").readBytes())) } catch (e: Exception) { null })
        .let { NNDeploymentState.of(it) }
    private val manifests = HashMap<String, Map<String, Any?>>()
    /** Downloaded blobs whose content matched their name in this process (`data`). */
    private val verified = HashSet<String>()
    /** The store outlives fold changes. Resolve the unpinned identity for each request, including parallel blob downloads. */
    @Volatile var baseHeaders: List<Pair<String, String>> = emptyList()
    @Volatile private var identityHeaders: () -> List<Pair<String, String>> = { emptyList() }
    private val requestHeaders get() = baseHeaders + identityHeaders()

    internal fun configureHeaders(userAgent: String, identity: () -> List<Pair<String, String>>) {
        baseHeaders = listOf("User-Agent" to userAgent)
        identityHeaders = identity
    }

    /** OTA requests: no cookies (a `__vdpl` cookie would pin the latest check), no cache, no redirects. The app installs one
     *  that bypasses the shared cookie store; the default is HttpURLConnection as it is. */
    @Volatile var http: Http = Http.Default

    var state: NNDeploymentState
        get() = synchronized(lock) { _state.copy() }
        set(v) { update { it.set(v) } }

    /** Changes the state and writes state.json atomically with respect to other threads' changes. `change` must not call
     *  the store. Returns whether state.json holds the result (false: it changed but could not be written, a full disk;
     *  the change holds in memory only). */
    fun update(change: (NNDeploymentState) -> Unit): Boolean = synchronized(lock) {
        val before = _state.copy()
        change(_state)
        _state == before || save()
    }

    private fun save(): Boolean = try {
        dir.mkdirs()
        val tmp = File(dir, "state.json.tmp")
        java.io.FileOutputStream(tmp).use { it.write(_state.json().toByteArray(Charsets.UTF_8)); it.fd.sync() }
        tmp.renameTo(File(dir, "state.json")) || run { tmp.delete(); false }
    } catch (e: Exception) { File(dir, "state.json.tmp").delete(); false }

    // MARK: reading

    /** A deployment's manifest from the store (for the embedded key only one fetched again for a rollback: `prepare`). */
    fun manifest(key: String): Map<String, Any?>? {
        synchronized(lock) { manifests[key]?.let { return it } }
        if (!isValidKey(key)) return null
        val data = try { File(dir, "d/$key.json").readBytes() } catch (e: Exception) { return null }
        val m = manifest(data, key) ?: return null
        synchronized(lock) { manifests[key] = m }
        return m
    }

    /** The stored manifest of `key` is one this binary adopts now (`NNOTASigning.check` against the version floor): a
     *  deployment whose files are all here is taken again without a prepare only then (a rollback the device was not told
     *  of is refused, and one signed again is fetched again). The embedded deployment too, as a server's answer: the APK's
     *  own code, but a rollback like any other once the device took a newer one (its `embeddedSeq`, else a manifest of it
     *  signed again: `prepare`). A launch's crash-guard revert and fallback to it do not ask (NNDeploymentPolicy). */
    fun admits(key: String, platform: String = "android"): Boolean {
        if (key == embeddedKey && (trust.unsigned || embeddedSeq >= (state.seq ?: 0.0))) return true
        if (!isValidKey(key)) return false
        val data = try { File(dir, "d/$key.json").readBytes() } catch (e: Exception) { return false }
        return NNOTASigning.check(data, key, platform, trust, state.seq).second == "ok"
    }

    /** Every file of the deployment is on the device. */
    fun isComplete(m: Map<String, Any?>): Boolean = filesOf(m)?.values?.all { blob(it) != null } == true

    /** The file of a blob: downloaded, or the embedded bundle's own copy. */
    fun blob(name: String): NNBlobRef? {
        embeddedBlobs[name]?.let { return NNBlobRef(it, null) }
        val local = File(dir, "b/$name")
        return if (local.isFile) NNBlobRef(null, local) else null
    }

    /** A blob's content: a downloaded one checked against its name once per process (the APK's copy as it is: signed).
     *  One damaged on disk is deleted, so its deployment is incomplete: a launch falls back to the last complete one, and
     *  the next prepare fetches it again. Null then, and when it is missing or cannot be read (kept). */
    fun data(name: String): ByteArray? {
        val ref = blob(name) ?: return null
        ref.embeddedPath?.let { return embedded.read(it) }
        val file = ref.file ?: return null
        val bytes = try { file.readBytes() } catch (e: Exception) { return null }
        if (isVerified(name)) return bytes
        if (!matches(name, bytes)) { file.delete(); return null }
        synchronized(lock) { verified.add(name) }
        return bytes
    }

    /** A blob read through its file (islands.js and its chunks, fonts, the web islands page), checked as `data`. */
    fun verifiedBlob(name: String): NNBlobRef? = if (embeddedBlobs.containsKey(name) || isVerified(name)) blob(name) else data(name)?.let { blob(name) }

    private fun isVerified(name: String): Boolean = synchronized(lock) { verified.contains(name) }

    /** Deletes the downloaded blobs whose content no longer matches their name (damaged on disk): deployment `m`'s, or
     *  every stored one (after a launch's first frame). Returns how many. */
    fun discardDamaged(m: Map<String, Any?>? = null): Int {
        val names = if (m != null) (filesOf(m)?.values?.toSet() ?: emptySet()) else (File(dir, "b").list()?.toSet() ?: emptySet())
        var damaged = 0
        for (name in names) {
            if (embeddedBlobs.containsKey(name)) continue
            val file = File(dir, "b/$name")
            val bytes = try { file.readBytes() } catch (e: Exception) { continue }
            if (matches(name, bytes)) continue
            file.delete()
            synchronized(lock) { verified.remove(name) }
            damaged++
        }
        return damaged
    }

    /** `key` can run now: the embedded deployment, or a stored one this binary runs with every file on the device, its
     *  initial shell included. */
    fun runs(key: String): Boolean {
        if (key == embeddedKey) return true
        val m = manifest(key) ?: return false
        return readable(m) && isComplete(m) && hasShell(key)
    }

    /** This binary can run `m`'s content: its runtime ABI and its Next (one this binary does not read is never adopted). */
    fun readable(m: Map<String, Any?>): Boolean =
        NNABI.runs(NNJSON.asObject(m["runtime"])) && NNABI.readsNext(m["next"] as? String, nextSupported)

    /** The static shell of `key`'s initial route; null when it is not on the device or Next has none (an empty file). */
    fun initialPayload(key: String): ByteArray? = try { shell(key).readBytes().takeIf { it.isNotEmpty() } } catch (e: Exception) { null }

    /** `key`'s initial shell is on the device, empty or whole (its rows, not their JSON). A damaged one is deleted: the
     *  deployment is incomplete (a launch falls back) until a prepare fetches it again. */
    private fun hasShell(key: String): Boolean {
        val data = try { shell(key).readBytes() } catch (e: Exception) { return false }
        if (data.isEmpty() || isShell(data, deep = false)) return true
        discardShell(key)
        return false
    }

    /** Deletes `key`'s initial shell (damaged: a launch could not parse it). Returns whether there was one. */
    fun discardShell(key: String): Boolean = shell(key).let { it.isFile && it.delete() }

    private fun shell(key: String) = File(dir, "d/$key.initial.rsc")

    // MARK: preparing

    class Prepared(val manifestBytes: Int, val blobs: Int, val blobBytes: Int, val initialBytes: Int)

    /** `refused`: for integrity (NNOTASigning, a blob whose content is not its name): the error page names why. */
    class Failure(message: String, val refused: Boolean = false) : Exception(message)

    /** One HTTP exchange of the OTA requests (GET, blocking, redirects never followed). */
    fun interface Http {
        fun get(url: String, headers: List<Pair<String, String>>): Response

        companion object {
            val Default = Http { url, headers ->
                val c = URL(url).openConnection() as HttpURLConnection
                try {
                    c.instanceFollowRedirects = false
                    c.useCaches = false
                    c.connectTimeout = 15_000
                    c.readTimeout = 15_000
                    for ((k, v) in headers) c.setRequestProperty(k, v)
                    val status = c.responseCode
                    val stream = if (status >= 400) c.errorStream else c.inputStream
                    val body = stream?.use { it.readBytes() } ?: ByteArray(0)
                    val h = HashMap<String, String>()
                    for ((k, vs) in c.headerFields) if (k != null && vs.isNotEmpty()) h[k.lowercase()] = vs.last()
                    Response(status, h, body)
                } finally {
                    c.disconnect()
                }
            }
        }
    }

    /** A response: its status, headers (lower-case names) and body. */
    class Response(val status: Int, val headers: Map<String, String>, val body: ByteArray) {
        fun header(name: String): String? = headers[name.lowercase()]
    }

    /** Downloads what `key` needs from `origin` (its manifest, the blobs the device lacks, each checked against its name;
     *  its initial route's static shell, pinned) and returns once every file is on disk. Run it on the store's executor
     *  (it blocks), and make `key` pending there before anything else runs on it. Throws on anything else (offline, a
     *  404 because the deployment is gone, a hash mismatch, a binary it does not run on, a shell request that failed or
     *  was not whole): nothing is adopted then, and files already downloaded stay for the next attempt, which fetches only
     *  what is missing. OTA requests go to `origin` only, on paths built here, never redirected. Every file is written
     *  into `tmp/` and renamed into place; a write that fails (a full disk) deletes its partial file, and `tmp/` is
     *  emptied first (prepares and eviction run alone on the store's executor: nothing there is in use), so failed
     *  attempts never pile up partial files on a full disk. */
    fun prepare(key: String, origin: String, pinnable: Boolean, platform: String = "android"): Prepared {
        if (!isValidKey(key)) throw Failure("invalid deployment key")
        File(dir, "tmp").deleteRecursively()
        for (sub in listOf("d", "b", "tmp")) File(dir, sub).mkdirs()
        val dpl = if (pinnable) "?dpl=$key" else ""
        var manifestBytes = 0
        // signed by a trusted key and not older than what this device took (NNOTASigning); a stored one that no longer
        // is (an older deployment, the floor moved) is asked again: it may have been signed again for a rollback (past a
        // cache in front of the host: a query of its own)
        if (!admits(key, platform)) {
            val stored = manifest(key) != null || key == embeddedKey // (the embedded one's original is cached as immutable)
            val query = if (stored) (if (dpl.isEmpty()) "?" else "$dpl&") + "_nns=${System.currentTimeMillis() / 1000}" else dpl
            val data = get(url(origin, assetPath("/_next/static/nn/$key/$platform.json") + query)).body
            val (checked, outcome) = NNOTASigning.check(data, key, platform, trust, state.seq)
            if (checked == null) throw Failure(NNOTASigning.refusal(key, outcome), refused = outcome != "invalid")
            writeAtomically(File(dir, "d/$key.json"), data)
            synchronized(lock) { manifests[key] = checked }
            manifestBytes = data.size
        }
        // the embedded deployment (signed again for a rollback): its files and pages are the APK's own
        if (key == embeddedKey) return Prepared(manifestBytes, 0, 0, 0)
        val m = manifest(key) ?: throw Failure("manifest of $key unreadable")
        if (!NNABI.runs(NNJSON.asObject(m["runtime"]))) throw Failure("$key needs another native runtime")
        // (the same rule as an ABI: the update gate may block, the app keeps its content)
        if (!readable(m)) throw Failure("$key is built with Next ${m["next"] ?: "?"}, which needs another native runtime")

        val missing = (filesOf(m) ?: emptyMap()).values.filter { blob(it) == null }.toSortedSet().toList()
        val (blobBytes, failure) = download(missing, origin, dpl)
        failure?.let { throw it }

        // the first frame of a cold launch on this deployment, offline too: the initial route's static shell, as Next
        // serves it from the build's prerender (`x-nextjs-postponed: 2`), stored only whole (`initialShell`)
        var initialBytes = 0
        if (!hasShell(key)) {
            val route = (m["initialRoute"] as? String ?: "/").takeWhile { it != '?' && it != '#' }
            // a static export's host (next.config `output: 'export'`): the route's `.txt` file, the whole page (a static
            // host answers `?_rsc` with the HTML: no deployment of an export was ever adopted, client-only-apps). The
            // deployment's own manifest says so (compiler/ota.ts): an export app moved to a Next server is not one
            val export = exportOf(m)
            val page = export == null && pageShell(m)
            val headers = if (export != null) arrayListOf() else if (page) arrayListOf("RSC" to "1")
                else arrayListOf("RSC" to "1", "Next-Router-Prefetch" to "1", "Next-Router-Segment-Prefetch" to "/_full")
            if (pinnable) headers.add("x-deployment-id" to key)
            val target = if (export != null) exportShellPath(route, export, key) else dev.nextnative.nav.NNBasePath.server(route) + if (page) pageShellQuery(key) else shellQuery(key)
            val res = http.get(url(origin, target), requestHeaders + headers)
            val shellData = initialShell(key, res.body, res.status, export != null, page) { res.header(it) }
            writeAtomically(shell(key), shellData)
            initialBytes = shellData.size
        }
        if (!isComplete(m)) throw Failure("$key: files missing after preparing")
        return Prepared(manifestBytes, missing.size, blobBytes, initialBytes)
    }

    /** Blobs the device lacks, several at a time (each request blocks its thread), each checked against its name. Returns
     *  their bytes and the first failure (every name is asked; the failed ones stay for the next attempt). */
    private fun download(names: List<String>, origin: String, dpl: String): Pair<Int, Throwable?> {
        if (names.isEmpty()) return 0 to null
        val pool = Executors.newFixedThreadPool(minOf(4, names.size)) { r -> Thread(r, "nn-ota-blob").apply { isDaemon = true } }
        try {
            val results = pool.invokeAll(names.map { name ->
                Callable {
                    val data = get(url(origin, assetPath("/_next/static/nn/b/$name") + dpl)).body
                    if (!matches(name, data)) throw Failure("blob $name: content does not match its sha256 (changed on the way)", refused = true)
                    val tmp = written(name, data)
                    if (!tmp.renameTo(File(dir, "b/$name"))) tmp.delete() // another thread was first
                    data.size
                }
            })
            var bytes = 0
            var failure: Throwable? = null
            for (r in results) try { bytes += r.get() } catch (e: java.util.concurrent.ExecutionException) { if (failure == null) failure = e.cause ?: e }
            return bytes to failure
        } finally {
            pool.shutdownNow()
        }
    }

    /** Missing blob → a route that might supply it. The deployment provides only the route, never a
     *  filesystem path. A shared blob needs one download even when several routes point to it. */
    private fun pageSources(key: String): Map<String, String> {
        if (key == embeddedKey) return emptyMap()
        val m = manifest(key) ?: return emptyMap()
        val initial = (m["initialRoute"] as? String ?: "/").takeWhile { it != '?' && it != '#' }
        val sources = HashMap<String, String>()
        for ((route, name) in prerendersOf(m) ?: return emptyMap()) if (route != initial && blob(name) == null)
            if (name !in sources || route in embeddedRoutes) sources[name] = route
        return sources
    }

    fun missingPages(key: String): List<String> = pageSources(key).keys.sorted()

    // A font URL with a new deployment ID can rename the shared stylesheet. The first preload is only a hint.
    private val cssHint by lazy { Regex(""":HL\["(/_next/static/chunks/[a-zA-Z0-9._-]{1,128}\.css)(?:\?dpl=[a-zA-Z0-9_-]+)?","style"""") }
    private fun sheet(bytes: ByteArray): String? =
        cssHint.find(String(bytes, 0, minOf(bytes.size, 8192), Charsets.UTF_8))?.groupValues?.get(1)

    /** Try the compiler's deploymentNeutral transform on a bounded copy in the background. The original bytes
     *  remain in the APK. Only an exact match to the signed deployment's hash can replace a download. */
    private fun localPage(file: String, name: String, targetSheet: String?): ByteArray? {
        val bytes = embedded.page(file, 1 shl 20) ?: return null
        if (matches(name, bytes)) return bytes
        val text = String(bytes, Charsets.UTF_8).replace("\"b\":\"$embeddedKey\"", "\"b\":\"\"").replace("?dpl=$embeddedKey", "")
        val neutral = text.toByteArray()
        if (matches(name, neutral)) return neutral
        if (targetSheet == null) return null
        val old = sheet(bytes) ?: return null
        if (old == targetSheet) return null
        return text.replace(old, targetSheet).toByteArray().takeIf { matches(name, it) }
    }

    /** One batch of pages. Bytes count network transfers only. `asked`: the names asked (none: the run is over); `stored`: how many of them are on the
     *  device now; `failure`: the first that failed. */
    class PageBatch(val asked: List<String>, val stored: Int, val bytes: Int, val failure: Throwable?)

    /** Prepares a few of `key`'s missing pages, past `skip` (the names this run asked already). Run it on the store's
     *  executor, again with the names it asked added to `skip` while it asks some (other work gets its turn). Nothing waits
     *  for a page: a blob that fails (a 404 for good, a damaged one) is a page that is not built in, the others still come;
     *  the next launch's check asks the failed ones again. */
    fun preparePages(key: String, origin: String, pinnable: Boolean, skip: Set<String> = emptySet()): PageBatch {
        val sources = pageSources(key)
        val names = sources.keys.filter { it !in skip }.sorted().take(8)
        if (names.isEmpty()) return PageBatch(names, 0, 0, null)
        File(dir, "tmp").mkdirs()
        val sheet = if (pinnable) try {
            shell(key).inputStream().use { input ->
                val head = ByteArray(8192)
                if (input.read(head) > 0) sheet(head) else null
            }
        } catch (_: java.io.IOException) { null } else null
        val remote = ArrayList<String>()
        var localFailure: Exception? = null
        for (name in names) {
            val file = embeddedRoutes[sources.getValue(name)] as? String
            val local = try { file?.let { localPage(it, name, sheet) } } catch (_: java.io.IOException) { null }
            if (local == null) { remote.add(name); continue }
            try { writeAtomically(File(dir, "b/$name"), local) }
            catch (e: Exception) { if (localFailure == null) localFailure = e }
        }
        val (bytes, failure) = download(remote, origin, if (pinnable) "?dpl=$key" else "")
        return PageBatch(names, names.count { blob(it) != null }, bytes, localFailure ?: failure)
    }

    private fun get(url: String): Response {
        val r = http.get(url, requestHeaders)
        if (r.status != 200) throw Failure("GET ${URL(url).path}: HTTP ${r.status}")
        return r
    }

    private fun writeAtomically(file: File, data: ByteArray) {
        val tmp = written(file.name, data)
        if (!tmp.renameTo(file)) { tmp.delete(); throw Failure("cannot write ${file.name}") }
    }

    /** `data` in a new file of `tmp/`; a write that fails deletes what it wrote (ENOSPC leaves a partial file). */
    private fun written(name: String, data: ByteArray): File {
        val tmp = File(dir, "tmp/$name.${java.util.UUID.randomUUID()}")
        try { tmp.writeBytes(data) } catch (e: Throwable) { tmp.delete(); throw e }
        return tmp
    }

    // MARK: eviction

    /** Deletes the manifests, payloads and blobs no kept deployment needs (current, pending, previous). Run it on the
     *  store's executor. Returns the bytes freed. */
    fun evict(): Long {
        val keep = NNDeploymentPolicy.kept(state)
        val needed = keep.mapNotNull { manifest(it) }.flatMap { (filesOf(it) ?: emptyMap()).values + (prerendersOf(it) ?: emptyMap()).values }.toSet()
        var freed = 0L
        fun remove(f: File) { freed += f.length(); f.delete() }
        File(dir, "b").listFiles()?.forEach { if (!needed.contains(it.name)) remove(it) }
        File(dir, "d").listFiles()?.forEach { if (!keep.contains(it.name.takeWhile { c -> c != '.' })) remove(it) }
        File(dir, "tmp").deleteRecursively()
        synchronized(lock) { manifests.keys.retainAll(keep) }
        return freed
    }

    companion object {
        /** Next's `_rsc` value for a `/_full` segment prefetch (`computeCacheBustingSearchParam("1", "/_full")`: sha256 of
         *  "1,/_full,0,0", 12 bytes, base64url; the tests recompute it). */
        const val FULL_SEGMENT_RSC = "xhdorIanPcIpYSsE"

        /** A manifest's files table (path → blob name). */
        fun filesOf(m: Map<String, Any?>): Map<String, String>? = NNJSON.asStringMap(m["files"])

        /** The deployment's pages a release build embeds, path → blob name (compiler/ota.ts publishPrerenders); null: a
         *  compiler that published none. */
        fun prerendersOf(m: Map<String, Any?>): Map<String, String>? = NNJSON.asStringMap(m["prerenders"])

        /** The files table the store finds the APK's own blobs in: its deployment files, and its pages stored as published. */
        fun embeddedFilesOf(m: Map<String, Any?>): Map<String, String> {
            val routes = NNJSON.asStringMap(m["routes"]) ?: emptyMap()
            val pages = (prerendersOf(m) ?: emptyMap()).entries.mapNotNull { (path, blob) -> routes[path]?.takeIf { it.endsWith(".rsc") }?.let { it to blob } }
            return pages.toMap() + (filesOf(m) ?: emptyMap())
        }

        /** A published manifest (from the network or the store) that describes deployment `key`: a release manifest whose
         *  file paths are relative, whose blob names are well formed, and whose style table, module map and islands.js
         *  are among its files. */
        fun manifest(data: ByteArray, key: String): Map<String, Any?>? {
            val m = try { NNJSON.asObject(NNJSON.parse(NNOTASigning.split(data).payload)) } catch (e: Exception) { null } ?: return null
            if (m["mode"] != "release" || m["deployment"] != key || !isValidKey(key) || NNJSON.asInt(m["v"]) == null) return null
            if (m["initialRoute"] !is String || m["styles"] !is String || m["moduleMap"] !is String || NNJSON.asStringMap(m["routes"]) == null) return null
            // the shapes the Swift twin decodes strictly (a runtime of other types, a malformed web part: no manifest)
            m["runtime"]?.let { r -> val o = NNJSON.asObject(r); if (o == null || NNJSON.asInt(o["abi"]) == null || NNJSON.asInt(o["minAbi"]) == null) return null }
            m["web"]?.let { w -> val o = NNJSON.asObject(w); if (o == null || o["preload"] !is String || NNJSON.asStringMap(o["modules"]) == null
                || o["pages"]?.let { NNJSON.asStringList(it) == null } == true) return null }
            val files = filesOf(m) ?: return null
            if (!files.all { (path, blob) -> !path.startsWith("/") && path.split('/').none { it == ".." } && isValidBlob(blob) }) return null
            if (files[m["styles"] as String] == null || files[m["moduleMap"] as String] == null) return null
            m["prerenders"]?.let { p -> if (NNJSON.asStringMap(p)?.values?.all { isValidBlob(it) } != true) return null }
            val islands = m["islands"]
            if (islands != null && (islands !is String || files[islands] == null)) return null
            return m
        }

        /** Keys come from the network: a deployment id or build id. */
        fun isValidKey(key: String): Boolean {
            val b = key.toByteArray(Charsets.UTF_8)
            return b.size in 1..64 && b.all { c -> c in 48..57 || c in 65..90 || c in 97..122 || c == 45.toByte() || c == 95.toByte() }
        }

        /** `<64 lower-case hex: the whole sha256>[.<alphanumerics>]` */
        fun isValidBlob(name: String): Boolean {
            val dot = name.indexOf('.')
            val hash = if (dot < 0) name else name.substring(0, dot)
            val ext = if (dot < 0) "" else name.substring(dot + 1)
            return hash.length == 64 && hash.all { it in '0'..'9' || it in 'a'..'f' } && ext.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' }
        }

        /** The blob named `name` has this content: its name is the content's whole sha256 (and an extension). */
        fun matches(name: String, data: ByteArray): Boolean {
            val hash = hashName(data)
            return name == hash || (name.length > 64 && name[64] == '.' && name.startsWith(hash))
        }

        /** A blob's name without its extension: its sha256, 64 hex digits. */
        fun hashName(data: ByteArray): String {
            val d = MessageDigest.getInstance("SHA-256").digest(data)
            val b = StringBuilder(64)
            for (i in 0 until 32) { val v = d[i].toInt() and 0xFF; b.append("0123456789abcdef"[v shr 4]).append("0123456789abcdef"[v and 15]) }
            return b.toString()
        }

        /** A whole Flight payload with a route at row 0, as a stored initial shell must be: every row whole (the body ends
         *  on a row boundary: a response cut short, also one that ended cleanly, does not), row 0 a model row (`deep`: a
         *  JSON object, and every JSON row, `I` and `E` rows too, parses). A body cut exactly at a row boundary is not
         *  caught: it shows more holes, which the server fills online. `deep` recurses per JSON level: call it on a thread
         *  with a large stack (the store's executor). */
        fun isShell(data: ByteArray, deep: Boolean): Boolean {
            val tokenizer = FlightTokenizer()
            var end = if (data.isNotEmpty() && (data[0] == '#'.code.toByte() || data[0] == '~'.code.toByte())) 1 else 0
            var root = false
            var valid = true
            tokenizer.feed(data) { row ->
                val fixed = row.tag == 'T'.code || FlightTokenizer.isBinary(row.tag)
                end = row.offset + row.body.count + (if (fixed) 0 else 1)
                if (!valid || !(row.tag == 0 || row.tag == 'I'.code || row.tag == 'E'.code)) return@feed
                if (row.id == 0L && row.tag == 0) {
                    if (!deep) { root = !row.body.isEmpty; return@feed }
                    if (parseJSON(row.body) is FlightValue.Obj) root = true else valid = false
                } else if (deep && !row.body.isEmpty && parseJSON(row.body) == null) {
                    valid = false
                }
            }
            return valid && root && end == data.size
        }

        private fun parseJSON(b: ByteSlice): FlightValue? = try { FlightJSONReader.parse(b, false) } catch (e: Exception) { null } catch (e: StackOverflowError) { null }

        /** What the answer to the shell request means for deployment `key`: its static shell (a whole payload marked
         *  `x-nextjs-postponed: 2`), none (an empty file: a whole dynamic render, a redirect or a 4xx from the deployment),
         *  or an error that fails the prepare, so the next check asks again: a 5xx, a 408 or 429, a payload cut short, and
         *  any answer not proven to come from `key` (its `x-nextjs-deployment-id`, else on a build-id host the build id of
         *  a whole payload, else the `?dpl=` of its asset URLs: an export with a deployment id; a CDN, WAF or captive
         *  portal answers with none). */
        fun initialShell(key: String, data: ByteArray, status: Int, export: Boolean = false, page: Boolean = false, header: (String) -> String?): ByteArray {
            // `export`: from a static export's host, whose `.txt` page is a whole payload served as `text/plain` (Next's
            // client takes it so in an export) and is all static: the shell is the page (iOS NNOTAStore.initialShell)
            val type = header("Content-Type")
            val whole = (type?.startsWith("text/x-component") == true || export && type?.startsWith("text/plain") == true) && isShell(data, deep = true) &&
                (try { Flight.parse(data, null); true } catch (e: Exception) { false } catch (e: StackOverflowError) { false })
            val fromKey = header("x-nextjs-deployment-id")?.let { it == key } ?: (whole && (buildId(data) ?: assetDeployment(data)) == key)
            // `page` (pageShell): the route's whole payload, its shell when Next served it from the build's prerender
            if (fromKey && status == 200 && whole) return if (header("x-nextjs-postponed") == "2" || export || page && header("x-nextjs-prerender") != null) data else ByteArray(0)
            if (fromKey && status in 300 until 500 && status != 408 && status != 429) return ByteArray(0)
            throw Failure("$key: initial shell: HTTP $status" + if (fromKey) ", not a whole payload" else ", not from this deployment")
        }

        /** `path` on `origin`, never another host or scheme. */
        fun url(origin: String, path: String): String {
            val o = URL(origin)
            val u = try { URL(o, path) } catch (e: Exception) { throw Failure("invalid OTA path $path") }
            // (the effective port too: `https://host:8443/x` is another server: antigravity-security L9)
            if (u.host != o.host || u.protocol != o.protocol || (if (u.port < 0) u.defaultPort else u.port) != (if (o.port < 0) o.defaultPort else o.port))
                throw Failure("invalid OTA path $path")
            return u.toString()
        }

        /** The path the latest check asks (NNDeployment.askLatest; iOS: NNOTAStore.latestCheckPath): the route without
         *  its query and fragment, below next.config basePath as every request for a route (next-conformance-11: it
         *  was asked outside it, a 404 there). */
        /** A deployment's file below next.config basePath, where Next serves `/_next/static` (iOS: NNOTAStore.assetPath):
         *  asked at the root, every manifest of a basePath app was a 404 and no deployment was ever adopted (hosting-matrix). */
        fun assetPath(path: String): String = dev.nextnative.nav.NNBasePath.path + path

        fun latestCheckPath(route: String): String =
            dev.nextnative.nav.NNBasePath.server(route.takeWhile { it != '?' && it != '#' }.ifEmpty { "/" })

        /** The latest check's path and query (NNDeployment.askLatest; iOS: NNOTAStore.latestCheckURLPath): Next's `_rsc`
         *  for the `/_tree` prefetch and `_nnc`, a value no earlier check sent, so a cache keyed by URL in front of the
         *  server (a CDN keeping what Next marks `s-maxage`) never answers it with what an older deployment rendered: that
         *  answer switched the app back to the old deployment at every launch (hosting-matrix). */
        fun latestCheckUrlPath(route: String, rsc: String, nowMs: Long = System.currentTimeMillis()): String =
            latestCheckPath(route) + "?_rsc=" + rsc + "&_nnc=" + nowMs

        /** The latest check on a static export's host (`trailingSlash`: next.config's; iOS:
         *  NNOTAStore.latestExportCheckURLPath): the route's `.txt` file, whose row 0 names the build (`latestAnswer`), with
         *  `_nnc` past a cache keyed by URL (asked `?_rsc`, a static host answers the HTML, which names no build, so an
         *  installed app never saw a new export; client-only-apps). */
        fun latestExportCheckUrlPath(route: String, trailingSlash: Boolean, nowMs: Long = System.currentTimeMillis()): String =
            dev.nextnative.nav.NNBasePath.server(exportPath(route.takeWhile { it != '?' && it != '#' }.ifEmpty { "/" }, trailingSlash)) + "?_nnc=" + nowMs

        /** The initial shell's path on a static export's host (iOS: NNOTAStore.exportShellPath): the route's `.txt` file,
         *  `dpl=<key>` keeping one entry per deployment in a cache keyed by URL (as `shellQuery`). */
        fun exportShellPath(route: String, trailingSlash: Boolean, key: String): String =
            dev.nextnative.nav.NNBasePath.server(exportPath(route, trailingSlash)) + "?dpl=" + key

        /** A static export's payload file of `route` as Next's client requests it (fetch-server-response.js): `/b` →
         *  `/b.txt`, `/` and `/b/` → `index.txt` inside (`trailingSlash` adds the slash, as Next's links do); the query
         *  stays (app/NNRouteRequest.exportPath; iOS NNOTAStore.exportPath). */
        fun exportPath(route: String, trailingSlash: Boolean): String {
            val r = route.substringBefore('#')
            val path = r.substringBefore('?')
            val query = if (r.contains('?')) "?" + r.substringAfter('?') else ""
            val file = if (path.endsWith("/")) path + "index.txt" else if (trailingSlash) "$path/index.txt" else "$path.txt"
            return file + query
        }

        /** A manifest's `staticExport` as its `trailingSlash`, null when it has none. */
        fun exportOf(manifest: Map<String, Any?>?): Boolean? =
            NNJSON.asObject(manifest?.get("staticExport"))?.let { it["trailingSlash"] == true }

        /** A route request answered by another deployment than the app runs, asked once more past a cache keyed by
         *  URL (app/NNRouteRequest; iOS: NNOTAStore.staleCopyRetry): its URL with a new `_nnc`, which a prerendered
         *  route ignores. A CDN not purged after a deploy keeps what Next marks `s-maxage` (an app without Cache
         *  Components: a static route's navigation payload for a year) and answered the launch route's refresh with the
         *  old deployment's payload, switching the app back at every launch (hosting-matrix-skeptic §1). Null when no
         *  shared cache could have kept the answer (`private` / `no-store`) or the URL was asked past the cache already. */
        fun staleCopyRetry(url: String, cacheControl: String?, nowMs: Long = System.currentTimeMillis()): String? {
            val cc = cacheControl?.lowercase() ?: ""
            if (cc.contains("no-store") || cc.contains("private") || url.contains("_nnc=")) return null
            val head = url.substringBefore('#')
            val fragment = if (url.contains('#')) "#" + url.substringAfter('#') else ""
            return head + (if (head.contains('?')) "&" else "?") + "_nnc=" + nowMs + fragment
        }

        /** The query of a deployment's initial shell request (`/_full`; iOS: NNOTAStore.shellQuery): `dpl=<key>` keeps
         *  one entry per deployment in a cache keyed by URL (it answered a prepare with an older deployment's shell). */
        fun shellQuery(key: String): String = "?_rsc=$FULL_SEGMENT_RSC&dpl=$key"

        /** Next 16.5 writes no `/_full` segment for an app without Cache Components (collect-segment-data.js: a 404),
         *  whose prerendered pages are whole: the shell of such a deployment's initial route is its payload (`RSC: 1`;
         *  iOS NNOTAStore.pageShell). A 16.4 deployment (no `next` in its manifest, or 16.4.x) still has the segment. */
        fun pageShell(manifest: Map<String, Any?>): Boolean =
            // NEXT-16.4-ONLY: the isBefore165 half (then: cacheComponents != true)
            manifest["cacheComponents"] != true && !dev.nextnative.model.NNPrefetchHint.isBefore165(manifest["next"] as? String ?: "16.4")

        /** The query of a `pageShell` request: Next's `_rsc` for `RSC: 1` alone (no hash: the bare name), `dpl` as shellQuery. */
        fun pageShellQuery(key: String): String = "?_rsc&dpl=$key"

        /** The latest check's Cookie header (NNDeployment.askLatest; iOS: NNOTAStore.latestCookieHeader): the app's
         *  cookies for its server as the Flight navigations send them (a signed-in user's session: the server answers
         *  the check as it answers that user), except the deployment pin `__vdpl` (it would pin the check to the
         *  deployment the app runs). Null when none is left. */
        fun latestCookieHeader(cookies: List<dev.nextnative.model.NNCookie>): String? =
            cookies.filter { it.name != "__vdpl" }.takeIf { it.isNotEmpty() }?.joinToString("; ") { if (it.name.isEmpty()) it.value else "${it.name}=${it.value}" }

        /** What the latest check's answer says (iOS: NNOTAStore.latestAnswer): the deployment it names
         *  (`x-nextjs-deployment-id`, pinnable; else a 200 payload's build id, Next's own rule; else the deployment id on
         *  its asset URLs, pinnable: an export with a `deploymentId` on a static host, client-only-apps fix), and whether the server
         *  redirected the route for this user (a proxy or middleware that reads the cookies): then the route's bundled
         *  page is not what this user gets, and it loads from the server (NNNavigator.revalidate). */
        fun latestAnswer(status: Int, body: ByteArray?, header: (String) -> String?): Triple<String?, Boolean, Boolean> {
            val redirected = status in 300..399 && header("Location") != null
            header("x-nextjs-deployment-id")?.takeIf { isValidKey(it) }?.let { return Triple(it, true, redirected) }
            if (status == 200) body?.let { buildId(it) }?.takeIf { isValidKey(it) }?.let { return Triple(it, false, false) }
            if (status == 200) body?.let { assetDeployment(it) }?.let { return Triple(it, true, false) }
            return Triple(null, false, redirected)
        }

        /** The build id (`"b"`) of a payload's first row, for servers without `x-nextjs-deployment-id`. Row 0 follows the
         *  module rows of a page payload (several KB), and its `b` follows its tree. Row 0's only: with a deployment id
         *  Next writes none, and a later row's `b` is the page's own data. */
        fun buildId(data: ByteArray): String? {
            val head = String(data, 0, minOf(data.size, 64 * 1024), Charsets.UTF_8)
            val row = if (head.startsWith("0:")) 0 else head.indexOf("\n0:").takeIf { it >= 0 }?.plus(1) ?: return null
            val rowEnd = head.indexOf('\n', row).takeIf { it >= 0 } ?: head.length
            val at = head.indexOf("\"b\":\"", row).takeIf { it in 0 until rowEnd } ?: return null
            val start = at + 5
            val end = head.indexOf('"', start).takeIf { it in 0 until rowEnd } ?: return null
            return head.substring(start, end)
        }

        /** The deployment id on a payload's asset URLs (`Flight.assetDeployment`), what names an app with a `deploymentId`
         *  where no `x-nextjs-deployment-id` comes (a static export's host): its module rows lead the payload. */
        fun assetDeployment(data: ByteArray): String? =
            dev.nextnative.flight.Flight.assetDeployment(if (data.size > 64 * 1024) data.copyOf(64 * 1024) else data)?.takeIf { isValidKey(it) }
    }
}

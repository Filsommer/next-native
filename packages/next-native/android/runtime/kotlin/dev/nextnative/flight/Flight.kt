// Flight (React Server Components payload) → NNRoutePayload. The Kotlin port of ios/Runtime/Flight/Flight.swift, held
// to the same captures, reference outputs and golden dumps as the Swift parser. See the
// Swift file for the full description of the tree, props and limitations; everything there applies here unchanged.
// Stdlib + java.* only.
//
//     val map = NNModuleMap.json(moduleMapBytes)                   // nn/module-map.json (SPEC §4.2); null also works
//     val payload = Flight.parse(bytes, map)                       // whole payload
//
//     val parser = FlightStreamParser(map)                          // streaming
//     parser.feed(bytes)            // any chunking, as bytes arrive
//     render(parser.snapshot())     // best tree so far; rows not received yet are `Pending`
//     parser.finish()               // at end of stream, then a last snapshot()
//
// Layers: FlightTokenizer (bytes → rows; `T` rows sliced by byte length), FlightChunkTable (rows → chunks; JSON
// parsed on first access), FlightJSONReader (row JSON → FlightValue with `$` encodings revived, references left
// unresolved), FlightTreeBuilder (Next App Router semantics → NNNode).
//
// Kotlin-specific: strings are UTF-16, so the reader replaces unpaired surrogates with U+FFFD explicitly (Swift strings
// cannot hold them); props maps keep the payload's key order (Swift dictionaries have none). Not thread-safe: use a
// parser from one thread. NNRoutePayload is a plain value once built.

package dev.nextnative.flight

import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources

object Flight {
    /** The deployment id of a payload, where Next's own client meets it: the `?dpl=<id>` of the chunk URLs of its `I`
     *  rows (the chunks Next's client loads, `assetPrefix` included) or of a same-origin `:HL` preload hint (Next's CSS;
     *  Next's shared/lib/deployment-id.js puts the id on both). Null when none has one. An app with a `deploymentId`
     *  (next.config, `NEXT_DEPLOYMENT_ID`: Vercel's skew protection) gets no build id `b` in row 0 (app-render's
     *  maybeAppendBuildIdToRSCPayload), and a static export's host sends no `x-nextjs-deployment-id`: these URLs are
     *  what names its deployment (client-only-apps fix: such an export never updated). The page's data (element props,
     *  another site's `<img src=".../_next/static/x?dpl=">`) never names it (limits-known-bugs). The caller checks the
     *  id (iOS Flight.assetDeployment). */
    fun assetDeployment(payload: ByteArray): String? {
        val chunks = FlightChunkTable()
        FlightTokenizer().feed(payload) { chunks.add(it) }
        return chunks.deploymentId
    }

    /** The `?dpl=` of an `I` row's chunk URL: webpack writes them relative to Next's asset prefix (`static/chunks/…`:
     *  its client puts `<assetPrefix>/_next/` in front), Turbopack root-relative or absolute (iOS Flight.chunkDeployment). */
    internal fun chunkDeployment(url: String): String? = urlDeployment(if (url.startsWith("static/")) "/_next/$url" else url)

    /** The `?dpl=` / `&dpl=` value of a Next asset URL (`…/_next/static/…`, any basePath / assetPrefix in front), null
     *  for other URLs or an empty id (iOS Flight.urlDeployment). */
    internal fun urlDeployment(url: String): String? {
        val at = url.indexOf("/_next/static/").takeIf { it >= 0 } ?: return null
        val from = at + "/_next/static/".length
        val q = url.indexOf("?dpl=", from).takeIf { it >= 0 } ?: url.indexOf("&dpl=", from).takeIf { it >= 0 } ?: return null
        return url.substring(q + 5).takeWhile { it != '&' && it != '#' }.ifEmpty { null }
    }

    /** Parses a complete payload. Throws [FlightPayloadError] when row 0 is missing or is not a route payload object, and
     *  when the bytes end inside a row ([FlightPayloadError.Truncated]: a response cut short). */
    fun parse(data: ByteArray, moduleMap: NNModuleMap?): NNRoutePayload = parse(FlightDataBytes(data), moduleMap)

    /** Only the page segment of a shell prefix, for reuse under a cached layout. */
    internal fun pageShell(bytes: ByteArray, length: Int, moduleMap: NNModuleMap?): NNRoutePayload = FlightStack.run {
        val tokenizer = FlightTokenizer()
        val chunks = FlightChunkTable()
        // The embedded prefetch's stage lengths exclude the partial marker.
        val marker = if (bytes.firstOrNull()?.toInt() in listOf('~'.code, '#'.code)) 1 else 0
        if (length !in 1..bytes.size - marker) throw FlightPayloadError.Truncated
        tokenizer.feed(bytes.copyOfRange(marker, marker + length)) { chunks.add(it) }
        if (tokenizer.isCut) throw FlightPayloadError.Truncated
        FlightTreeBuilder(chunks, moduleMap ?: NNModuleMap.empty, pageOnly = true).build()
    }

    /** A live response of the server (a navigation's, a refresh's, a launch's): as [parse], and a reference to a row it
     *  never sent (unless it says it is partial, `~`) means it was cut between rows: [FlightPayloadError.Truncated]
     *  (FlightStreamParser.finalPayload's `response`). */
    fun parseResponse(data: ByteArray, moduleMap: NNModuleMap?): NNRoutePayload =
        FlightStack.run {
            val bytes = FlightDataBytes(data)
            val parser = FlightStreamParser(moduleMap)
            parser.feedOwned(bytes.read(0, bytes.count))
            parser.finish()
            parser.finalPayload(bytes, response = true)
        }

    /** Parses a complete payload whose bytes stay readable: the rows of long lists are not parsed now
     *  (`NNNode.LazyRows`) and keep only their range in `bytes`. */
    /** `varyParams`: also read the params its segments read (`NNRoutePayload.varyParams`; prefetches only: a walk of
     *  every segment). */
    fun parse(bytes: FlightPayloadBytes, moduleMap: NNModuleMap?, varyParams: Boolean = false): NNRoutePayload =
        FlightStack.run { // the parser's row cache is freed there too
            val parser = FlightStreamParser(moduleMap)
            parser.feedOwned(bytes.read(0, bytes.count))
            parser.finish()
            parser.finalPayload(bytes, varyParams = varyParams)
        }

    /** The payload as its route looks while segments deeper than `depth` load: they are pending, so the loading.tsx
     *  of the segment at `depth` shows (a route's instant loading state, from a payload of the same route). */
    fun parseLoadingState(data: ByteArray, moduleMap: NNModuleMap?, depth: Int): NNRoutePayload =
        parseLoadingState(FlightDataBytes(data), moduleMap, depth)

    fun parseLoadingState(bytes: FlightPayloadBytes, moduleMap: NNModuleMap?, depth: Int): NNRoutePayload =
        FlightStack.run {
            val parser = FlightStreamParser(moduleMap)
            parser.feedOwned(bytes.read(0, bytes.count))
            parser.finish()
            parser.finalPayload(bytes, pendingBelow = depth)
        }
}

sealed class FlightPayloadError(message: String) : Exception(message, null, false, false) {
    /** Row 0 never arrived (empty, truncated or non-Flight input). */
    object MissingRoot : FlightPayloadError("missingRoot")
    /** Row 0 is malformed, an error row, or not an object. */
    class InvalidRoot(val reason: String) : FlightPayloadError("invalidRoot($reason)") {
        override fun equals(other: Any?) = other is InvalidRoot && other.reason == reason
        override fun hashCode() = reason.hashCode()
    }
    /** The bytes end inside a row: a response cut short (React ends every row), never rendered (flight-resilience). */
    object Truncated : FlightPayloadError("The server's response was cut short.")
}

/** Incremental parser for streamed responses (`HttpURLConnection` reads, any chunking). */
class FlightStreamParser
/** `debugRequest` (dev inspector, SPEC §13): the id of the request whose React debug channel describes this payload;
 *  element props then carry `$nnDebug` (FlightDebugSlots). Null (the default) parses exactly as before. */
@JvmOverloads constructor(moduleMap: NNModuleMap?, debugRequest: String? = null) {
    private val tokenizer = FlightTokenizer()
    private val chunks = FlightChunkTable()
    private val moduleMap: NNModuleMap = moduleMap ?: NNModuleMap.empty

    init {
        chunks.debugRequest = debugRequest
    }

    /** Bytes as they arrive (`bytes[offset ..< offset + length]`). They are copied, so the caller may reuse its buffer,
     *  as Swift's `feed(_: Data)` copies. */
    @JvmOverloads
    fun feed(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size - offset) {
        feedOwned(bytes.copyOfRange(offset, offset + length))
    }

    /** Feeds an array the parser may keep: row bodies stay slices of it (no copy of a whole payload). */
    internal fun feedOwned(bytes: ByteArray) {
        tokenizer.feed(bytes) { chunks.add(it) }
    }

    /** Ends the stream. A stream that stops inside a row was cut short: the row is dropped (its cut JSON would render
     *  as an error row) and [finalPayload] throws [FlightPayloadError.Truncated]. */
    fun finish() {
        isTruncated = tokenizer.isCut
    }

    /** [finish] found the stream cut short inside a row. */
    var isTruncated = false
        private set

    /** The best tree for the rows received so far; an empty `UNKNOWN` payload until row 0 has arrived.
     *  Rebuilding is cheap (parsed rows are cached), so call it whenever new bytes were fed. Snapshots parse every
     *  row: they must not share the chunk table with a stream that is still being fed. */
    fun snapshot(): NNRoutePayload = try {
        FlightStack.run { build() }
    } catch (e: FlightPayloadError) {
        NNRoutePayload(NNRoutePayload.Kind.UNKNOWN, null, null, emptyList(), NNRouteMetadata(), NNRouteResources(), emptyList(), false)
    }

    /** The payload of the finished stream, with long lists left unparsed (`NNNode.LazyRows`). `bytes` holds
     *  everything that was fed: unparsed rows keep their range in it, and the buffers fed are freed. */
    /** `response`: the bytes are a live response of the server, which sends every row its tree references unless it
     *  says it is partial (`~`): a reference to a row it never sent means it was cut between rows (React's "Connection
     *  closed." for the chunks still pending when the stream closes) and throws Truncated too, as does one without row 0.
     *  Not for prerendered payloads, whose holes are rows Next never sends (iOS FlightStreamParser.finalPayload). */
    internal fun finalPayload(bytes: FlightPayloadBytes, pendingBelow: Int? = null, response: Boolean = false, varyParams: Boolean = false): NNRoutePayload {
        if (isTruncated) throw FlightPayloadError.Truncated
        val builder = FlightTreeBuilder(chunks, moduleMap, pendingBelow, lazyLists = true, readsVaryParams = varyParams)
        val payload = try { FlightStack.run { builder.build() } } catch (e: FlightPayloadError.MissingRoot) {
            throw if (response) FlightPayloadError.Truncated else e // a live response always sends row 0
        }
        if (response && builder.missedRow && tokenizer.isPartial != true) throw FlightPayloadError.Truncated
        payload.isPartial = tokenizer.isPartial
        if (builder.madeLazyRows && bytes.count == tokenizer.consumed) chunks.keepRows(bytes)
        return payload
    }

    internal fun build(): NNRoutePayload {
        val builder = FlightTreeBuilder(chunks, moduleMap)
        val payload = builder.build()
        payload.isPartial = tokenizer.isPartial
        // a row a value React reads references has not come yet (streamed metadata, a promise a client component
        // gets, a pending node): the answer is still outstanding even with no pending node in the tree
        if (builder.missedRow) payload.isComplete = false
        return payload
    }
}

/** Where whole payloads are built. The JSON reader and the tree builder recurse once per nesting level, and secondary
 *  threads have small stacks (Android: 1 MB, less for some pools): a deep page (or ~1,000 nested `[`) would overflow
 *  them. Builds run on a thread with a 16 MB stack; the caller waits. A thread that already has such a stack (the
 *  runtime's nn-core thread) calls [markCurrentThread] once and builds in place. (Lazy rows parse one shallow row each,
 *  where they are needed.) */
internal object FlightStack {
    const val size = 16 shl 20
    private val marker = ThreadLocal<Boolean>()

    /** Declares that the calling thread has a stack of at least [size] bytes. */
    fun markCurrentThread() = marker.set(true)

    fun <T> run(work: () -> T): T {
        if (marker.get() == true) return work()
        var result: Result<T>? = null
        val caller = Thread.currentThread()
        val thread = Thread(null, {
            marker.set(true)
            result = runCatching(work)
        }, "nn-flight", size.toLong())
        thread.priority = caller.priority
        thread.start()
        var interrupted = false
        while (true) {
            try {
                thread.join()
                break
            } catch (e: InterruptedException) {
                interrupted = true
            }
        }
        if (interrupted) caller.interrupt()
        return result!!.getOrThrow()
    }
}

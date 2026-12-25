// Port of ios/Runtime/Flight/FlightChunkTable.swift (lockstep:).

package dev.nextnative.flight

/** Why a reference could not be resolved (the Swift port's typed `throws(Failure)`): stackless, so throwing one costs
 *  about as much as Swift's typed throws. */
internal sealed class FlightFailure : Exception(null, null, false, false) {
    class Pending(@JvmField val id: Long) : FlightFailure()
    class Error(@JvmField val id: Long, @JvmField val digest: String?, @JvmField val errorMessage: String?) : FlightFailure()
}

/** Row id → chunk (the reference's `FlightResponse`). Model rows stay raw bytes until first accessed; a
 *  reference to a row that has not arrived resolves to [FlightFailure.Pending], never to an error. */
internal class FlightChunkTable {
    sealed class Chunk {
        /** A model row's JSON and its offset in the stream. */
        class Model(@JvmField val body: ByteSlice, @JvmField val at: Int) : Chunk()
        /** A model row's JSON as a range of `bytes` (after `keepRows(in:)`). */
        class Stored(@JvmField val start: Int, @JvmField val end: Int) : Chunk()
        class Value(@JvmField val value: FlightValue) : Chunk()
        class Text(@JvmField val text: String) : Chunk()
        class Module(@JvmField val module: FlightModule) : Chunk()
        class Error(@JvmField val digest: String?, @JvmField val message: String?) : Chunk()
        /** An `R`/`r`/`X`/`x` stream: values enqueued on it never render; the last one is kept (staleTime `s`: the
         *  server yields updated values during the render, Next's resolveStaleAt takes the last). */
        class Stream(@JvmField val last: ByteSlice?) : Chunk()
        class Binary(@JvmField val tag: Int) : Chunk()
        object Halted : Chunk()
    }

    private val chunks = HashMap<Long, Chunk>()
    /** The whole payload, once model rows refer to it by range. */
    private var bytes: FlightPayloadBytes? = null
    /** Whether parsed model rows replace their bytes; off while list rows are built (they would add up). */
    var keepsParsedRows = true
    /** `className` values of every row, stored once (a 10,000-row list repeats a few class lists 100,000 times). */
    private val classNames = HashMap<String, String>()
    /** The values of the lists kept as text that path references read ([deref]), by row id and path. */
    private val lists = HashMap<ListPath, FlightValue>()
    private data class ListPath(val id: Long, val path: List<String>) // no string built per reference
    /** `:HL[href, "style"]` and `:HL[href, "font", …]` preload hints, in row order. */
    val styleHints = ArrayList<String>()
    val fontHints = ArrayList<String>()
    /** The `?dpl=` of the chunk URLs of its I rows or a same-origin preload hint (`Flight.assetDeployment`). */
    var deploymentId: String? = null
        private set
    /** Dev inspector: element tuples keep their debug slots, tagged with this request (FlightDebugSlots). */
    var debugRequest: String? = null
    /** The values of async iterables (`X` rows: Next's vary params, a few names each) with their rows' offsets. */
    private val iterables = HashMap<Long, ArrayList<Pair<ByteSlice, Int>>>()
    /** The bytes enqueued on byte streams (`R`/`r` with typed-array chunks: Next's embedded runtime prefetch, `p`). */
    private val byteStreams = HashMap<Long, java.io.ByteArrayOutputStream>()

    fun add(row: FlightRow) {
        when (row.tag) {
            0 -> {
                val existing = chunks[row.id]
                if (existing is Chunk.Stream) { // a value enqueued on an X/R stream
                    // its own copy: a slice of the fed buffer would keep the whole payload alive after keepRows (a baked
                    // 10,000-row page: 13 MB, SPEC §4.1)
                    val value = ByteSlice.of(row.body.toByteArray())
                    chunks[row.id] = Chunk.Stream(value)
                    iterables[row.id]?.add(value to row.offset)
                    return
                }
                chunks[row.id] = if (row.body.isEmpty) Chunk.Halted else Chunk.Model(row.body, row.offset) // empty = prerender halted
            }
            'I'.code -> chunks[row.id] = module(row.body)
            'H'.code -> hint(row.body)
            'E'.code -> chunks[row.id] = error(row.body)
            'T'.code -> {
                val existing = chunks[row.id]
                if (existing is Chunk.Stream) { // a text value enqueued on a stream
                    val value = ByteSlice.of(FlightJSON.Str(row.body.decodeUTF8()).text.toByteArray(Charsets.UTF_8))
                    chunks[row.id] = Chunk.Stream(value)
                    iterables[row.id]?.add(value to row.offset)
                    return
                }
                chunks[row.id] = Chunk.Text(row.body.decodeUTF8())
            }
            'D'.code, 'J'.code, 'W'.code, 'N'.code -> {} // dev: debug info, async I/O, console replay, time origin
            'R'.code, 'r'.code, 'X'.code, 'x'.code -> {
                chunks[row.id] = Chunk.Stream(null)
                if (row.tag == 'X'.code) iterables[row.id] = ArrayList()
            }
            'C'.code -> { // closes a stream (an iterator's return value may come with it); stream values never render
                val existing = chunks[row.id]
                if (existing is Chunk.Stream && existing.last == null && !row.body.isEmpty) chunks[row.id] = Chunk.Stream(ByteSlice.of(row.body.toByteArray())) // own copy, as above
            }
            else -> {
                // Typed arrays are kept as opaque binaries (chunks of a byte stream belong to it); React treats any other
                // tag as a model row.
                if (FlightTokenizer.isBinary(row.tag) && chunks[row.id] is Chunk.Stream) {
                    byteStreams.getOrPut(row.id) { java.io.ByteArrayOutputStream() }.write(row.body.array, row.body.start, row.body.count)
                    return
                }
                chunks[row.id] = if (FlightTokenizer.isBinary(row.tag)) Chunk.Binary(row.tag) else Chunk.Model(row.body, row.offset)
            }
        }
    }

    operator fun get(id: Long): Chunk? = chunks[id]

    /** The bytes enqueued on byte stream `id` so far; null when it has none. */
    fun streamBytes(id: Long): ByteArray? = byteStreams[id]?.toByteArray()

    /** The last value enqueued on stream `id` so far, if one arrived. */
    fun lastStreamValue(id: Long): FlightValue? {
        val chunk = chunks[id] as? Chunk.Stream ?: return null
        val last = chunk.last ?: return null
        return try { FlightJSONReader.parse(last, true) } catch (e: FlightJSONReader.SyntaxError) { null }
    }

    /** The values enqueued on the async iterable `id` in rows that start before byte `end` (Next drains what arrived: a
     *  truncated shell decode sees the values before its boundary); null when `id` is no async iterable (iOS twin). */
    fun iterableValues(id: Long, end: Int = Int.MAX_VALUE): List<FlightValue>? = iterables[id]?.filter { it.second < end }
        ?.mapNotNull { try { FlightJSONReader.parse(it.first, true) } catch (e: FlightJSONReader.SyntaxError) { null } }

    /** The JSON of a model row not parsed yet. */
    fun modelBytes(id: Long): ByteSlice? = when (val c = chunks[id]) {
        is Chunk.Model -> c.body
        is Chunk.Stored -> bytes?.let { ByteSlice.of(it.read(c.start, c.end)) }
        else -> null
    }

    /** Unparsed model rows keep only their range in `bytes` (everything fed, readable again), so the buffers fed can
     *  be freed while lazily built list rows still need their JSON. */
    fun keepRows(bytes: FlightPayloadBytes) {
        this.bytes = bytes
        for (entry in chunks.entries) {
            val c = entry.value
            if (c is Chunk.Model) entry.setValue(Chunk.Stored(c.at, c.at + c.body.count))
        }
    }

    /** A row with this id arrived (a halted prerender row too: an empty row). */
    fun has(id: Long): Boolean = chunks.containsKey(id)

    /** Where model row `id`'s JSON ends in the stream, while it is not parsed yet (null after, or for other rows): Next
     *  16.5 reads a static response's `u` as of a stage's end (`a`), so a row past it is not that stage's (iOS twin). */
    fun rowEnd(id: Long): Int? = when (val c = chunks[id]) {
        is Chunk.Model -> c.at + c.body.count
        is Chunk.Stored -> c.end
        else -> null
    }

    fun value(id: Long): FlightValue {
        val chunk = chunks[id] ?: throw FlightFailure.Pending(id)
        return when (chunk) {
            is Chunk.Model, is Chunk.Stored -> {
                val body = modelBytes(id)
                val v = if (body == null) null else try {
                    FlightJSONReader.parse(body, true, classNames, debugRequest)
                } catch (e: FlightJSONReader.SyntaxError) {
                    null
                }
                if (v == null) {
                    val message = "malformed Flight row ${java.lang.Long.toString(id, 16)}"
                    chunks[id] = Chunk.Error(null, message)
                    throw FlightFailure.Error(id, null, message)
                }
                if (keepsParsedRows) chunks[id] = Chunk.Value(v)
                v
            }
            is Chunk.Value -> chunk.value
            is Chunk.Text -> FlightValue.Str(chunk.text)
            is Chunk.Module -> FlightValue.ClientModule(chunk.module)
            is Chunk.Error -> throw FlightFailure.Error(id, chunk.digest, chunk.message)
            is Chunk.Stream -> FlightValue.Stream
            is Chunk.Binary -> FlightValue.Binary(chunk.tag)
            Chunk.Halted -> throw FlightFailure.Pending(id) // never resolves; render like pending
        }
    }

    /** Follows a reference and its property path.
     *
     *  A long plain list kept as text ([FlightJSONReader]'s plainListText) that the path reaches is built at its first
     *  reference, once, and later references step into those values ([lists]): production React passes an item of a
     *  list it already wrote as a path into it (`$<id>:…:props:<list>:<n>`, a client filter's list and client cards'
     *  items), and into a collection inside an item too (`…:groups:<g>:products:<p>`). Reading the text per reference
     *  re-parsed the whole list per card, then the whole item (300 groups × 20 cards: 17.5 ms; built once: 5.0, and
     *  9.8 before lists were kept as text). Lists no path reads stay text only. */
    fun deref(r: FlightRef): FlightValue = deref(r, intArrayOf(0))

    private fun deref(r: FlightRef, hops: IntArray): FlightValue {
        var v = value(r.id)
        for ((n, key) in r.path.withIndex()) {
            v = unwrap(v, hops)
            if (v is FlightValue.Tagged && v.type == JSON_TYPE) {
                val list = ListPath(r.id, r.path.subList(0, n))
                v = lists[list] ?: v.listValues.also { lists[list] = it }
            }
            v = v.member(key)
        }
        return v
    }

    /** Dereferences until the value is not a reference. */
    fun unwrap(value: FlightValue): FlightValue = unwrap(value, intArrayOf(0))

    private fun unwrap(value: FlightValue, hops: IntArray): FlightValue {
        var v = value
        while (v is FlightValue.Ref) {
            hops[0] += 1
            if (hops[0] > 1000) throw FlightFailure.Error(v.ref.id, null, "reference cycle")
            v = deref(v.ref, hops)
        }
        return v
    }

    private fun module(body: ByteSlice): Chunk {
        // [id, chunkUrls, exportName] or [id, chunkUrls, exportName, 1] (async module).
        // Prod ids are numbers, dev ids are module paths.
        val malformed = Chunk.Error(null, "malformed I row")
        val parsed = try { FlightJSONReader.parse(body, false) } catch (e: FlightJSONReader.SyntaxError) { return malformed }
        val f = (parsed as? FlightValue.Arr)?.items ?: return malformed
        if (f.size < 3) return malformed
        val exportName = f[2].stringValue?.let { importString(it) } ?: return malformed
        if (deploymentId == null) { // the chunks Next's client loads (Flight.assetDeployment)
            for (u in (f[1] as? FlightValue.Arr)?.items.orEmpty()) {
                deploymentId = u.stringValue?.let { importString(it) }?.let { Flight.chunkDeployment(it) } ?: continue
                break
            }
        }
        return when (val first = f[0]) {
            is FlightValue.Str -> {
                val id = importString(first.value) ?: return malformed
                Chunk.Module(FlightModule(id, exportName))
            }
            is FlightValue.Number -> Chunk.Module(FlightModule(FlightJSON.numberString(first.value), exportName))
            else -> malformed
        }
    }

    /** A string in an I row. React 19.3 outlines strings of 16+ characters (dev ids, long export names) into string
     *  rows sent before the I row (`"$<hex>"`) and escapes a leading `$` (`"$$…"`). */
    private fun importString(s: String): String? = when (val v = FlightValue.revive(s)) {
        is FlightValue.Str -> v.value
        is FlightValue.Ref -> if (v.ref.kind == FlightRef.Kind.MODEL && v.ref.path.isEmpty()) {
            try { value(v.ref.id).stringValue } catch (e: FlightFailure) { null }
        } else null
        else -> null
    }

    private fun error(body: ByteSlice): Chunk {
        // prod {"digest"}; dev adds name, message, stack, env, owner
        val parsed = try { FlightJSONReader.parse(body, false) } catch (e: FlightJSONReader.SyntaxError) { null }
        val o = (parsed as? FlightValue.Obj)?.members ?: return Chunk.Error(null, "malformed E row")
        return Chunk.Error(o["digest"]?.stringValue, o["message"]?.stringValue)
    }

    private fun hint(body: ByteSlice) {
        // code byte + JSON: "L" preload [href, as, options?]; other codes (D, C, m, X, S, M) are not needed natively
        if (body.first() != 'L'.code) return
        val parsed = try { FlightJSONReader.parse(body.dropFirst(), false) } catch (e: FlightJSONReader.SyntaxError) { return }
        val a = (parsed as? FlightValue.Arr)?.items ?: return
        if (a.size < 2) return
        val href = a[0].stringValue ?: return
        if (deploymentId == null && href.startsWith("/") && !href.startsWith("//")) deploymentId = Flight.urlDeployment(href) // same origin only
        when (a[1].stringValue) {
            "style" -> styleHints.add(href)
            "font" -> fontHints.add(href)
        }
    }
}

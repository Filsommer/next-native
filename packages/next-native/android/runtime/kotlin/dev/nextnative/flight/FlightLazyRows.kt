// Port of ios/Runtime/Flight/FlightLazyRows.swift (lockstep:).

package dev.nextnative.flight

import dev.nextnative.model.NNNode

/** A whole payload's bytes, readable again after parsing: the rows of long lists keep a range in it instead of the
 *  buffers the parser was fed (`Flight.parse(bytes, moduleMap)`). Implementations must be safe to read from any thread
 *  (lazy rows are parsed where they are shown). */
interface FlightPayloadBytes {
    val count: Int
    /** Bytes `from ..< until`. */
    fun read(from: Int, until: Int): ByteArray
}

/** Bytes in memory (a payload from the network or a dev cache file). */
class FlightDataBytes(val data: ByteArray) : FlightPayloadBytes {
    override val count: Int get() = data.size
    override fun read(from: Int, until: Int): ByteArray = if (from == 0 && until == data.size) data else data.copyOfRange(from, until)
}

/** Tag (as the renderer builds it: `a` for next/link, `img` for next/image) and classes of a list row. */
data class NNRowKey(val tag: String, val className: String)

/** The rows of a long list in a server payload (`NNNode.LazyRows`), kept as Flight data until a renderer shows them:
 *  a 10,000-row payload then costs its bytes and a few bytes per row, instead of a node tree, and parsing it skips the
 *  rows. A list qualifies, as NNVirtualList detects lists, when it has at least [threshold] rows and [homogeneity] of
 *  them share the most common tag and class list; and every row renders without JavaScript: host elements, text,
 *  next/link and next/image, nothing pending, no `link`, `script`, `meta`, `title`, `style`, `noscript` or `template`
 *  (those feed the payload's resources and metadata) and no form fields, options or disclosures. Rows are checked from their
 *  bytes without parsing them ([FlightRowScanner]). */
class NNLazyRows internal constructor(
    private val kinds: IntArray,
    private val keys: List<NNRowKey>,
    /** Parses row `i`; serialized by the builder's lock (rows are built on the UI side, the payload elsewhere). */
    private val materialize: (Int) -> NNNode?,
) {
    val count: Int = kinds.size

    /** Row `i`, parsed now (not kept: a row the renderer frees costs nothing). null when the row renders nothing. */
    fun row(i: Int): NNNode? = materialize(i)

    /** Tag and classes of row `i`, known without parsing it. */
    fun key(i: Int): NNRowKey = keys[kinds[i]]
    /** The kinds of rows there are, each once (NNVirtualList.fits checks each kind's style). */
    val distinctKeys: List<NNRowKey> get() = keys

    /** Every row: the children an eager parse would have given the list's element. */
    val nodes: List<NNNode> get() = (0 until count).mapNotNull { row(it) }

    // Compare the same sequence as nodes, stopping at the first difference without retaining either tree.
    private fun renderedRows() = kinds.indices.asSequence().mapNotNull { row(it) }.iterator()

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is NNLazyRows) return false
        val a = renderedRows()
        val b = other.renderedRows()
        while (a.hasNext()) if (!b.hasNext() || a.next() != b.next()) return false
        return !b.hasNext()
    }
    override fun hashCode(): Int = 0

    companion object {
        // Form values and a disclosure's open state can change independently of the server props.
        // Keep the elements alive across row recycling. Layout can still use a virtual window.
        internal val persistentTags = setOf("input", "select", "textarea", "option", "details")

        // A tag match only rules out lazy parsing. NNVirtualList checks actual HTML nodes.
        internal fun possiblePersistentTag(html: String): Boolean {
            var at = html.indexOf('<')
            while (at >= 0) {
                if (persistentTags.any { html.regionMatches(at + 1, it, 0, it.length, ignoreCase = true) }) return true
                at = html.indexOf('<', at + 1)
            }
            return false
        }

        // Raw Flight can escape tag names. Let the JSON reader decode those before classification.
        internal fun possiblePersistentTag(bytes: ByteArray, start: Int, end: Int): Boolean = persistentTags.any { name ->
            if (start + name.length > end) return@any false
            for (j in name.indices) {
                val c = bytes[start + j].toInt()
                if (c == '\\'.code) return true
                if ((c or 0x20) != name[j].code) return@any false // ASCII tag names ignore case
            }
            true
        }

        const val threshold = 64
        const val homogeneity = 0.9

        /** Whether [homogeneity] of `keys` are one kind. */
        fun isHomogeneous(keys: List<NNRowKey>): Boolean {
            val first = keys.firstOrNull() ?: return false
            val needed = homogeneity * keys.size
            if (keys.count { it == first }.toDouble() >= needed) return true
            val counts = HashMap<String, Int>() // the first row is an outlier: find the most common kind
            for (k in keys) { val id = k.tag + "\u0000" + k.className; counts[id] = (counts[id] ?: 0) + 1 }
            return (counts.values.maxOrNull() ?: 0).toDouble() >= needed
        }
    }
}

/** Decides from a list row's bytes (or its value, when it was parsed already) whether it can stay unparsed: one
 *  element tuple whose whole subtree, including the rows it references, is static as [NNLazyRows] describes. The JSON
 *  is not parsed: every string starting with `$` is a Flight encoding, which says what the row references. */
internal class FlightRowScanner(private val chunks: FlightChunkTable, private val moduleMap: NNModuleMap) {
    /** The built-in client modules (next/link, next/image) the rows use, in order of first use. */
    val modules = ArrayList<FlightModule>()
    private val checked = HashMap<Long, Boolean>()

    companion object {
        private val eagerTags = NNLazyRows.persistentTags + setOf("link", "script", "meta", "title", "style", "noscript", "template")
        private val symbols = setOf("react.fragment", "react.strict_mode", "react.profiler")

        /** The hex id at the start of a reference (a `:path` after it is ignored: the whole row is checked); -1 if none. */
        private fun hex(a: ByteArray, from: Int, to: Int): Long {
            var id = 0L
            var digits = 0
            for (k in from until to) {
                val c = a[k].toInt() and 0xFF
                id = when (c) {
                    in '0'.code..'9'.code -> id * 16 + (c - 48)
                    in 'a'.code..'f'.code -> id * 16 + (c - 87)
                    else -> return if (digits > 0) id else -1
                }
                digits += 1
            }
            return if (digits > 0) id else -1
        }
    }

    /** The row's tag and classes, null when it must be parsed now. */
    fun key(row: FlightValue): NNRowKey? {
        when (row) {
            is FlightValue.Element -> {
                val tag = tag(row.type) ?: return null
                if (!isStatic(row)) return null
                return when (val cn = row.props["className"]) {
                    is FlightValue.Str -> NNRowKey(tag, cn.value)
                    null -> NNRowKey(tag, "")
                    else -> null
                }
            }
            is FlightValue.Ref -> {
                val r = row.ref
                if (!((r.kind == FlightRef.Kind.LAZY || r.kind == FlightRef.Kind.MODEL) && r.path.isEmpty())) return null
                val body = chunks.modelBytes(r.id)
                if (body == null) {
                    val c = chunks[r.id] as? FlightChunkTable.Chunk.Value ?: return null
                    return key(c.value)
                }
                val head = FlightJSONReader.elementHead(body) ?: return null
                val tag = tag(FlightValue.revive(head.first)) ?: return null
                val className = when (val v = FlightValue.revive(head.second)) {
                    is FlightValue.Str -> v.value
                    FlightValue.Undefined -> ""
                    else -> return null
                }
                if (!follow(r.id)) return null
                return NNRowKey(tag, className)
            }
            else -> return null
        }
    }

    /** A host tag that can be deferred, or the tag the renderer draws for next/link and next/image. */
    private fun tag(type: FlightValue): String? = when (type) {
        is FlightValue.Str -> if (eagerTags.contains(type.value)) null else type.value
        is FlightValue.Ref -> if (type.ref.path.isEmpty()) {
            val m = (chunks[type.ref.id] as? FlightChunkTable.Chunk.Module)?.module
            when (if (m == null) null else builtin(m)) {
                "next/link" -> "a"
                "next/image" -> "img"
                NNLucideIcon.builtin -> "svg"
                else -> null
            }
        } else null
        else -> null
    }

    private fun builtin(m: FlightModule): String? {
        val b = moduleMap.resolve(m.id).builtin
        if (b != "next/link" && b != "next/image" && b != NNLucideIcon.builtin) return null
        if (modules.none { it.key == m.key }) modules.add(m)
        return b
    }

    /** Row `id` and everything it references are static. */
    private fun follow(id: Long): Boolean {
        checked[id]?.let { return it }
        checked[id] = false // a cycle is not static
        val ok = when (val c = chunks[id]) {
            is FlightChunkTable.Chunk.Model, is FlightChunkTable.Chunk.Stored -> chunks.modelBytes(id)?.let { isStatic(it) } ?: false
            is FlightChunkTable.Chunk.Value -> isStatic(c.value)
            is FlightChunkTable.Chunk.Module -> builtin(c.module) != null
            is FlightChunkTable.Chunk.Text -> true
            else -> false // pending, halted, errored, streams, binaries
        }
        checked[id] = ok
        return ok
    }

    /** A referenced type can require a persistent element. Keep deferring shared React symbols and client modules. */
    private fun knownType(id: Long): Boolean {
        return when (val c = chunks[id]) {
            is FlightChunkTable.Chunk.Module -> true
            is FlightChunkTable.Chunk.Value -> c.value is FlightValue.Symbol
            is FlightChunkTable.Chunk.Model, is FlightChunkTable.Chunk.Stored -> {
                val b = chunks.modelBytes(id) ?: return false
                b.count >= 3 && b.array[b.start] == QUOTE && b.array[b.start + 1] == DOLLAR && b.array[b.start + 2] == 'S'.code.toByte()
            }
            else -> false
        }
    }

    private fun isStatic(v: FlightValue): Boolean = when (v) {
        FlightValue.Null, FlightValue.Undefined, is FlightValue.Bool, is FlightValue.Number, is FlightValue.Str -> true
        is FlightValue.Tagged -> v.type != "TemporaryRef"
        is FlightValue.Symbol -> symbols.contains(v.name)
        is FlightValue.Arr -> v.items.all { isStatic(it) }
        is FlightValue.Obj -> {
            val html = v.members["__html"]
            (html == null || html is FlightValue.Str && !NNLazyRows.possiblePersistentTag(html.value)) &&
                v.members.values.all { isStatic(it) }
        }
        is FlightValue.Element -> {
            val t = v.type
            if (t is FlightValue.Str && t.value in eagerTags || t is FlightValue.Ref && (t.ref.path.isNotEmpty() || !knownType(t.ref.id))) false
            else isStatic(t) && v.props.values.all { isStatic(it) }
        }
        is FlightValue.Ref -> when (v.ref.kind) {
            FlightRef.Kind.LAZY, FlightRef.Kind.PROMISE, FlightRef.Kind.MODEL, FlightRef.Kind.DEBUG -> follow(v.ref.id)
            else -> false // server references, Map/Set/FormData…, errors: the builder resolves those
        }
        is FlightValue.ClientModule -> builtin(v.module) != null
        FlightValue.Stream, is FlightValue.Binary -> false
    }

    /** The same check over unparsed JSON. */
    private fun isStatic(body: ByteSlice): Boolean {
        val buf = body.array
        val base = body.start
        val count = body.count
        var i = 0
        var typeAt = -1
        // Only a model with a possible __html key can inject markup.
        var possibleHTML = false
        var possiblePersistentTag = false
        while (i < count) {
            var at = -1
            for (k in base + i until base + count) {
                if (buf[k] == DOLLAR) { at = k - base; break }
                if (buf[k] == '_'.code.toByte() && k > base && buf[k - 1] == QUOTE && k + 1 < base + count &&
                    (buf[k + 1] == '_'.code.toByte() || buf[k + 1] == BACKSLASH)) possibleHTML = true
                if (buf[k] == '<'.code.toByte() && NNLazyRows.possiblePersistentTag(buf, k + 1, base + count)) possiblePersistentTag = true
                // Let JSON decode escaped underscores in __html, opening angle brackets and leading dollars.
                if (buf[k] == BACKSLASH && k + 5 < base + count && buf[k + 1] == 'u'.code.toByte() &&
                    buf[k + 2] == '0'.code.toByte() && buf[k + 3] == '0'.code.toByte()) {
                    if (buf[k + 4] == '5'.code.toByte() && (buf[k + 5].toInt() or 0x20) == 'f'.code) return false
                    if (buf[k + 4] == '3'.code.toByte() && (buf[k + 5].toInt() or 0x20) == 'c'.code) possiblePersistentTag = true
                    if (k > base && buf[k - 1] == QUOTE && buf[k + 4] == '2'.code.toByte() && buf[k + 5] == '4'.code.toByte()) return false
                }
            }
            if (at < 0) break
            i = at + 1
            // An unescaped quote right before `$` opens a string: after a closing quote JSON allows no `$`.
            if (at <= 0 || buf[base + at - 1] != QUOTE) continue
            var slashes = 0
            while (at - 2 - slashes >= 0 && buf[base + at - 2 - slashes] == BACKSLASH) slashes += 1
            if (slashes % 2 != 0) continue
            var end = at + 1
            while (end < count && buf[base + end] != QUOTE && buf[base + end] != BACKSLASH) end += 1
            if (end >= count) return false
            val encStart = at + 1
            if (buf[base + end] == BACKSLASH) { // escapes only in a literal string ("$$…")
                if (end > encStart && buf[base + encStart] == DOLLAR) continue
                return false
            }
            i = end + 1
            if (end == encStart) { // the element marker: `"$","<tag>"` must be safe to defer
                // Let the JSON reader handle whitespace or escapes in the element head.
                if (end + 3 >= count || buf[base + end + 1] != COMMA || buf[base + end + 2] != QUOTE) return false
                if (buf[base + end + 3] == DOLLAR) { typeAt = end + 3; continue } // checked as the next encoding
                var tagEnd = end + 3
                while (tagEnd < count && buf[base + tagEnd] != QUOTE && buf[base + tagEnd] != BACKSLASH) tagEnd += 1
                if (tagEnd >= count || buf[base + tagEnd] != QUOTE) return false
                val tag = String(buf, base + end + 3, tagEnd - (end + 3), Charsets.UTF_8)
                if (tag in eagerTags) return false
                continue
            }
            // A reference may provide the HTML string from another chunk.
            possiblePersistentTag = true
            if (!isStaticEncoding(buf, base + encStart, base + end, at == typeAt)) return false
        }
        return !possibleHTML || !possiblePersistentTag
    }

    /** One `$` encoding (without the `$`), see FlightValue.revive. */
    private fun isStaticEncoding(a: ByteArray, from: Int, to: Int, type: Boolean): Boolean {
        return when (val tag = (a[from].toInt() and 0xFF).toChar()) {
            '$', 'u', 'D', 'n', 'I', '-', 'N', 'E', 'Y' -> true // literal "$…", undefined, dates, numbers, dev-only
            'S' -> symbols.contains(String(a, from + 1, to - from - 1, Charsets.UTF_8))
            'L', '@', 'P', in '0'..'9', in 'a'..'f' -> {
                val id = hex(a, if (tag == 'L' || tag == '@' || tag == 'P') from + 1 else from, to)
                if (type && (!knownType(id) || (from until to).any { a[it] == ':'.code.toByte() })) return false
                follow(id)
            }
            else -> false
        }
    }
}

private const val DOLLAR = '$'.code.toByte()
private const val QUOTE = '"'.code.toByte()
private const val BACKSLASH = '\\'.code.toByte()
private const val COMMA = ','.code.toByte()

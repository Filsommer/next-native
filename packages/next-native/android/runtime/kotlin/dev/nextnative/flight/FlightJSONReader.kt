// Port of ios/Runtime/Flight/FlightJSONReader.swift (lockstep:).

package dev.nextnative.flight

import dev.nextnative.model.NNSwift

/** Single-pass JSON reader for row bodies. With `revive` it produces Flight values directly (strings go through
 *  `FlightValue.revive`, element tuples become [FlightValue.Element], `$undefined` object members are dropped). */
internal class FlightJSONReader private constructor(
    private val buf: ByteArray,
    private var i: Int,
    private val end: Int,
    private val revive: Boolean,
    private val classNames: HashMap<String, String>,
    private val debugRequest: String?,
) {
    class SyntaxError : Exception(null, null, false, false)

    /** Arrays and objects open around the current value: deeper rows are malformed (each level is a recursion, even
     *  on FlightStack's 16 MB thread). */
    private var depth = 0

    companion object {
        /** An array index as ECMAScript defines it: a canonical decimal integer below 2^32 - 1 (iOS: NNOrderedMap). */
        fun isArrayIndex(key: String): Boolean {
            val n = key.length
            if (n == 0 || key[0] !in '0'..'9') return false
            if (key[0] == '0') return n == 1
            if (n > 10 || key.any { it !in '0'..'9' }) return false
            return key.toLong() < 4_294_967_295L
        }

        /** JS's own-key order (ECMAScript OrdinaryOwnPropertyKeys), which `Object.keys` and JSON.parse give: array-index
         *  keys ascending first, then the others in insertion order. */
        fun jsOrder(m: Map<String, FlightValue>): LinkedHashMap<String, FlightValue> {
            val out = LinkedHashMap<String, FlightValue>(m.size * 2)
            for (k in m.keys.filter(::isArrayIndex).sortedWith(compareBy({ it.length }, { it }))) out[k] = m[k]!!
            for ((k, v) in m) if (!isArrayIndex(k)) out[k] = v
            return out
        }

        private const val maxDepth = 2048
        private val syntaxError = SyntaxError()

        fun parse(bytes: ByteSlice, revive: Boolean): FlightValue = parse(bytes, revive, HashMap(), null)

        /** `classNames`: `className` strings and object keys seen so far; equal ones share one storage. `debugRequest` (dev inspector): dev
         *  element tuples keep their owner and stack slots as `props["$nnDebug"]` ([FlightDebugSlots]). */
        fun parse(bytes: ByteSlice, revive: Boolean, classNames: HashMap<String, String>, debugRequest: String? = null): FlightValue {
            val reader = FlightJSONReader(bytes.array, bytes.start, bytes.end, revive, classNames, debugRequest)
            val value = reader.value()
            reader.skipSpace()
            if (reader.i != bytes.end) throw syntaxError
            return value
        }

        /** Type and `className` of a row that is one element tuple (`["$", type, key, {…}]`), as raw JSON strings, read
         *  without parsing the rest of the row; null for anything else. A missing or non-string className is "". */
        fun elementHead(bytes: ByteSlice): Pair<String, String>? {
            val r = FlightJSONReader(bytes.array, bytes.start, bytes.end, false, HashMap(), null)
            return try { r.elementHead() } catch (e: SyntaxError) { null }
        }

        private fun isNumberTail(c: Int): Boolean = (c >= '0'.code && c <= '9'.code) || c == '.'.code || c == 'e'.code ||
            c == 'E'.code || c == '+'.code || c == '-'.code
    }

    private fun peek(): Int = if (i < end) buf[i].toInt() and 0xFF else 0

    private fun skipSpace() {
        while (i < end) {
            val c = buf[i].toInt()
            if (c == 0x20 || c == 0x0A || c == 0x0D || c == 0x09) i++ else break
        }
    }

    private fun value(): FlightValue {
        skipSpace()
        return when (peek()) {
            '{'.code -> obj()
            '['.code -> array()
            '"'.code -> {
                val s = string()
                if (revive) FlightValue.revive(s) else FlightValue.Str(s)
            }
            't'.code -> { literal("true"); FlightValue.Bool.TRUE }
            'f'.code -> { literal("false"); FlightValue.Bool.FALSE }
            'n'.code -> { literal("null"); FlightValue.Null }
            else -> number()
        }
    }

    /** `listsAsText`: the props of a client component's element; a member that is a long list of plain data stays its
     *  JSON text ([plainListText]). */
    private fun obj(listsAsText: Boolean = false): FlightValue {
        i += 1
        depth += 1
        try {
            if (depth > maxDepth) throw syntaxError
            val members = LinkedHashMap<String, FlightValue>()
            var indexKeys = false
            skipSpace()
            if (peek() == '}'.code) { i += 1; return FlightValue.Obj(members) }
            while (true) {
                skipSpace()
                if (peek() != '"'.code) throw syntaxError
                // keys repeat on every element ("className", "children"…): one String each (a copy per object was ~5 MB of
                // heap on a 40 000-element page, android-heap-per-box; Swift's short strings are stored inline)
                val key = string().let { classNames.getOrPut(it) { it } }
                skipSpace()
                if (peek() != ':'.code) throw syntaxError
                i += 1
                skipSpace()
                var member = if (listsAsText && key != "children" && peek() == '['.code)
                    plainListText()?.let { FlightValue.Tagged(JSON_TYPE, it) } ?: value() else value()
                if (key == "className" && member is FlightValue.Str) {
                    val s = member.value
                    member = FlightValue.Str(classNames.getOrPut(s) { s })
                }
                // a repeated key keeps its first position and its last value; `$undefined` deletes it (JSON.parse's reviver)
                if (member === FlightValue.Undefined) members.remove(key)
                else if (key != "__proto__") { members[key] = member; if (!indexKeys && isArrayIndex(key)) indexKeys = true }
                skipSpace()
                val c = peek()
                i += 1
                if (c == '}'.code) return FlightValue.Obj(if (indexKeys) jsOrder(members) else members)
                if (c != ','.code) throw syntaxError
            }
        } finally {
            depth -= 1
        }
    }

    private fun array(): FlightValue {
        i += 1
        depth += 1
        try {
            if (depth > maxDepth) throw syntaxError
            skipSpace()
            // React element tuple ["$", type, key, props, …dev debug slots]; the raw marker is exactly "$" ("$$" is a
            // literal). Debug slots (owner, stack, validated) reference rows of React's debug channel, which arrive
            // elsewhere (Next's HMR socket), so they are skipped rather than built, or kept as row ids for the dev inspector.
            val isElement = revive && i + 2 < end && buf[i] == QUOTE && buf[i + 1] == DOLLAR && buf[i + 2] == QUOTE
            val items = ArrayList<FlightValue>(4)
            var debug: ArrayList<FlightValue>? = null
            if (peek() == ']'.code) { i += 1; return FlightValue.Arr(items) }
            while (true) {
                val type = if (isElement && items.size == 3) items[1] else null
                if (isElement && items.size == 4) {
                    if (debugRequest != null && (debug?.size ?: 0) < 2) {
                        (debug ?: ArrayList<FlightValue>(2).also { debug = it }).add(value())
                    } else {
                        skipValue()
                    }
                } else if (type is FlightValue.Ref && type.ref.kind == FlightRef.Kind.LAZY) {
                    skipSpace()
                    items.add(if (peek() == '{'.code) obj(listsAsText = true) else value()) // a client component's props
                } else {
                    items.add(value())
                }
                skipSpace()
                val c = peek()
                i += 1
                if (c == ']'.code) break
                if (c != ','.code) throw syntaxError
            }
            if (!isElement || items.size != 4) return FlightValue.Arr(items)
            val raw = items[3]
            var props: Map<String, FlightValue> = if (raw is FlightValue.Obj) raw.members else LinkedHashMap()
            if (debugRequest != null) {
                val slots = FlightDebugSlots.prop(debug ?: emptyList(), debugRequest)
                if (slots != null) props = LinkedHashMap(props).also { it[FlightDebugSlots.key] = slots }
            }
            return FlightValue.Element(items[1], items[2].stringValue, props)
        } finally {
            depth -= 1
        }
    }

    private fun expect(c: Char) {
        skipSpace()
        if (peek() != c.code) throw syntaxError
        i += 1
    }

    private fun elementHead(): Pair<String, String>? {
        expect('[')
        skipSpace()
        if (string() != "$") return null
        expect(',')
        skipSpace()
        if (peek() != '"'.code) return null
        val type = string()
        expect(',')
        skip() // key
        expect(',')
        expect('{')
        while (true) {
            skipSpace()
            if (peek() == '}'.code) return type to ""
            val key = string()
            expect(':')
            skipSpace()
            if (key == "className") return type to (if (peek() == '"'.code) string() else "")
            skip()
            skipSpace()
            if (peek() == ','.code) i += 1
        }
    }

    // Long lists of plain data as text

    /** A list of at least JSON_LIST_MINIMUM items of plain data (no `$`-encoded strings, no `__proto__` key, finite
     *  numbers, strings that JSON.parse reads as this reader does) as its JSON text, a slice of the row, without building
     *  its values: only the tree builder's user client components keep it so ([FlightValue.listValues] for everyone
     *  else). Null, and the position unchanged, for anything else. */
    private fun plainListText(): String? {
        val start = i
        var count = 0
        i += 1
        skipSpace()
        if (peek() == ']'.code) { i = start; return null }
        while (skipPlain(0)) {
            count += 1
            skipSpace()
            val c = peek()
            i += 1
            if (c == ']'.code) {
                if (count < JSON_LIST_MINIMUM) break
                return String(buf, start, i - start, Charsets.UTF_8)
            }
            if (c != ','.code) break
        }
        i = start
        return null
    }

    /** Skips one value of plain data (see [plainListText]); false at anything else. */
    private fun skipPlain(level: Int): Boolean {
        skipSpace()
        if (i >= end || depth + level >= maxDepth) return false
        when (peek()) {
            '"'.code -> return i + 1 < end && buf[i + 1] != DOLLAR && skipPlainString()
            '['.code, '{'.code -> {
                val isObject = peek() == '{'.code
                val close = if (isObject) '}'.code else ']'.code
                i += 1
                skipSpace()
                if (peek() == close) { i += 1; return true }
                while (true) {
                    if (isObject) {
                        skipSpace()
                        val key = i + 1
                        if (peek() != '"'.code || !skipPlainString() || (i - key == 10 && isProto(key))) return false
                        skipSpace()
                        if (peek() != ':'.code) return false
                        i += 1
                    }
                    if (!skipPlain(level + 1)) return false
                    skipSpace()
                    val c = peek()
                    i += 1
                    if (c == close) return true
                    if (c != ','.code) return false
                }
            }
            't'.code -> return tryLiteral("true")
            'f'.code -> return tryLiteral("false")
            'n'.code -> return tryLiteral("null")
            else -> return skipPlainNumber()
        }
    }

    private fun isProto(at: Int): Boolean = "__proto__".withIndex().all { (k, ch) -> buf[at + k].toInt() == ch.code }

    private fun tryLiteral(word: String): Boolean = try { literal(word); true } catch (e: SyntaxError) { false }

    /** A string JSON.parse reads as [string] does: no raw control characters, no unpaired surrogate escapes. */
    private fun skipPlainString(): Boolean {
        i += 1
        while (i < end) {
            val c = buf[i].toInt() and 0xFF
            i += 1
            if (c == '"'.code) return true
            if (c < 0x20) return false
            if (c != '\\'.code || i >= end) continue
            val e = buf[i].toInt() and 0xFF
            i += 1
            when (e) {
                '"'.code, '\\'.code, '/'.code, 'b'.code, 'f'.code, 'n'.code, 'r'.code, 't'.code -> continue
                'u'.code -> {
                    val code = try { hex4() } catch (x: SyntaxError) { return false }
                    if (code !in 0xD800 until 0xE000) continue
                    if (code >= 0xDC00 || i + 1 >= end || buf[i] != BACKSLASH || buf[i + 1] != 'u'.code.toByte()) return false
                    i += 2
                    val low = try { hex4() } catch (x: SyntaxError) { return false }
                    if (low !in 0xDC00 until 0xE000) return false
                }
                else -> return false
            }
        }
        return false
    }

    /** A JSON number (no leading zeros) that a Double holds finitely. */
    private fun skipPlainNumber(): Boolean {
        val start = i
        fun digits(): Int {
            val from = i
            while (i < end && buf[i] >= '0'.code.toByte() && buf[i] <= '9'.code.toByte()) i += 1
            return i - from
        }
        if (peek() == '-'.code) i += 1
        val first = i
        val n = digits()
        if (n == 0 || (n > 1 && buf[first] == '0'.code.toByte())) return false
        var simple = n <= 15
        if (peek() == '.'.code) { i += 1; if (digits() == 0) return false }
        if (peek() == 'e'.code || peek() == 'E'.code) {
            i += 1
            if (peek() == '+'.code || peek() == '-'.code) i += 1
            if (digits() == 0) return false
            simple = false
        }
        return simple || NNSwift.double(String(buf, start, i - start, Charsets.ISO_8859_1))?.isFinite() == true
    }

    /** Skips any value without building it. */
    private fun skip() {
        skipSpace()
        var depth = 0
        do {
            if (i >= end) throw syntaxError
            when (buf[i].toInt() and 0xFF) {
                '"'.code -> skipString()
                '['.code, '{'.code -> { depth += 1; i += 1 }
                ']'.code, '}'.code -> { depth -= 1; i += 1 }
                ','.code, ':'.code -> i += 1
                else -> if (depth == 0) { // a literal or number ends before a delimiter
                    while (i < end) {
                        val c = buf[i].toInt()
                        if (c == ','.code || c == ']'.code || c == '}'.code) break
                        i += 1
                    }
                } else {
                    i += 1
                }
            }
        } while (depth > 0)
    }

    private fun skipString() {
        i += 1
        while (i < end) {
            when (buf[i].toInt()) {
                '\\'.code -> i += 2
                '"'.code -> { i += 1; return }
                else -> i += 1
            }
        }
        throw syntaxError
    }

    private fun skipValue() {
        skipSpace()
        if (peek() != '"'.code) { value(); return }
        i += 1
        while (i < end) {
            when (buf[i].toInt()) {
                '\\'.code -> i += 2
                '"'.code -> { i += 1; return }
                else -> i += 1
            }
        }
        throw syntaxError
    }

    private fun string(): String {
        i += 1
        val start = i
        while (i < end) {
            when (buf[i].toInt()) {
                '"'.code -> {
                    val s = String(buf, start, i - start, Charsets.UTF_8)
                    i += 1
                    return s
                }
                '\\'.code -> return escapedString(start)
                else -> i += 1
            }
        }
        throw syntaxError
    }

    private fun escapedString(start: Int): String {
        var out = ByteArray(maxOf(16, (i - start) * 2))
        var n = 0
        fun add(b: Int) {
            if (n == out.size) out = out.copyOf(out.size * 2)
            out[n++] = b.toByte()
        }
        System.arraycopy(buf, start, out, 0, i - start)
        n = i - start
        while (i < end) {
            val c = buf[i].toInt() and 0xFF
            i += 1
            if (c == '"'.code) return String(out, 0, n, Charsets.UTF_8)
            if (c != '\\'.code) { add(c); continue }
            if (i >= end) break
            val e = buf[i].toInt() and 0xFF
            i += 1
            when (e) {
                '"'.code, '\\'.code, '/'.code -> add(e)
                'b'.code -> add(0x08)
                'f'.code -> add(0x0C)
                'n'.code -> add(0x0A)
                'r'.code -> add(0x0D)
                't'.code -> add(0x09)
                'u'.code -> {
                    var code = hex4()
                    // A high surrogate combines with an immediately following \u low surrogate.
                    if (code in 0xD800 until 0xDC00 && i + 1 < end && buf[i] == BACKSLASH && buf[i + 1] == 'u'.code.toByte()) {
                        val mark = i
                        i += 2
                        val low = hex4()
                        if (low in 0xDC00 until 0xE000) code = 0x10000 + ((code - 0xD800) shl 10) + (low - 0xDC00) else i = mark
                    }
                    // Swift strings hold no unpaired surrogate: `Unicode.Scalar(code) ?? "\u{FFFD}"`.
                    if (code in 0xD800..0xDFFF) code = 0xFFFD
                    when {
                        code < 0x80 -> add(code)
                        code < 0x800 -> { add(0xC0 or (code shr 6)); add(0x80 or (code and 0x3F)) }
                        code < 0x10000 -> { add(0xE0 or (code shr 12)); add(0x80 or ((code shr 6) and 0x3F)); add(0x80 or (code and 0x3F)) }
                        else -> {
                            add(0xF0 or (code shr 18)); add(0x80 or ((code shr 12) and 0x3F))
                            add(0x80 or ((code shr 6) and 0x3F)); add(0x80 or (code and 0x3F))
                        }
                    }
                }
                else -> throw syntaxError
            }
        }
        throw syntaxError
    }

    private fun hex4(): Int {
        if (i + 4 > end) throw syntaxError
        var v = 0
        repeat(4) {
            val c = buf[i].toInt() and 0xFF
            i += 1
            v = when (c) {
                in '0'.code..'9'.code -> v shl 4 or (c - 48)
                in 'a'.code..'f'.code -> v shl 4 or (c - 87)
                in 'A'.code..'F'.code -> v shl 4 or (c - 55)
                else -> throw syntaxError
            }
        }
        return v
    }

    private fun number(): FlightValue {
        val start = i
        if (peek() == '-'.code) i += 1
        var integer = 0L
        var digits = 0
        while (i < end) {
            val c = buf[i].toInt()
            if (c < '0'.code || c > '9'.code) break
            integer = integer * 10 + (c - 48)
            digits += 1
            i += 1
        }
        if (digits == 0) throw syntaxError
        val integerEnd = i
        while (i < end && isNumberTail(buf[i].toInt())) i += 1
        // Fast path for plain integers that a Double holds exactly.
        if (i == integerEnd && digits <= 15) return FlightValue.Number((if (buf[start] == MINUS) -integer else integer).toDouble())
        val d = NNSwift.double(String(buf, start, i - start, Charsets.ISO_8859_1)) ?: throw syntaxError
        return FlightValue.Number(d)
    }

    private fun literal(word: String) {
        val n = word.length
        if (i + n > end) throw syntaxError
        for (k in 0 until n) if (buf[i + k].toInt() != word[k].code) throw syntaxError
        i += n
    }
}

private const val QUOTE = '"'.code.toByte()
private const val DOLLAR = '$'.code.toByte()
private const val BACKSLASH = '\\'.code.toByte()
private const val MINUS = '-'.code.toByte()

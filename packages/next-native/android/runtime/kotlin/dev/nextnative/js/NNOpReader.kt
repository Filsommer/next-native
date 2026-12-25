// A streaming reader for one commit of the op stream (`[OP, args…, OP, args…]`, JSON, UTF-8):
// NNIslandScreen.apply reads the ops one value at a time and builds props straight into NNValue, instead of parsing the
// whole commit into a list of boxed values first. A 5,000-row mount is 120,022 ops in ~3.4 MB of JSON: the generic parse
// allocated ~half a million objects that were garbage a moment later, and the garbage collections that followed competed
// with main for the emulator's CPUs while CSS animations ran (phase B acceptance 5). nn-core only.

package dev.nextnative.js

import dev.nextnative.model.NNValue

class NNOpReader(private val b: ByteArray) {
    class Malformed(message: String) : Exception(message)

    companion object {
        private val TRUE = NNValue.Bool(true)
        private val FALSE = NNValue.Bool(false)

        /** Keys, class names and short strings (tags) read so far (nn-core only), emptied past 8192 entries. */
        private val strings = HashMap<String, String>()

        private fun intern(s: String): String {
            strings[s]?.let { return it }
            if (strings.size >= 8192) strings.clear()
            strings[s] = s
            return s
        }
    }

    private var i = 0

    /** Enters the top-level array; false for `[]` or something else. */
    fun open(): Boolean {
        space()
        if (i >= b.size || b[i] != '['.code.toByte()) return false
        i++
        space()
        return true
    }

    /** Before the next element: skips the separating comma; false at the closing bracket (or the end). */
    fun more(): Boolean {
        space()
        if (i >= b.size) return false
        if (b[i] == ']'.code.toByte()) return false
        if (b[i] == ','.code.toByte()) { i++; space() }
        return i < b.size && b[i] != ']'.code.toByte()
    }

    /** A single-operation shortcut must not discard a following operation or accept a truncated stream. */
    internal fun atEnd(): Boolean {
        space()
        return i == b.lastIndex && b[i] == ']'.code.toByte()
    }

    /** The next element as an integer (ids, op codes, 0/1 flags). */
    fun int(): Int {
        sep()
        val start = i
        var neg = false
        if (i < b.size && b[i] == '-'.code.toByte()) { neg = true; i++ }
        var v = 0L
        var digits = 0
        while (i < b.size) {
            val c = b[i].toInt() - '0'.code
            if (c < 0 || c > 9) break
            v = v * 10 + c
            i++
            digits++
        }
        if (digits == 0) throw Malformed("number expected at $start")
        if (i < b.size && (b[i] == '.'.code.toByte() || b[i] == 'e'.code.toByte() || b[i] == 'E'.code.toByte())) {
            i = start
            return number().toInt()
        }
        return (if (neg) -v else v).toInt()
    }

    /** The next element as a string (null for JSON null or another type, which is skipped); short ones (tags) shared. */
    fun string(): String? {
        sep()
        if (i < b.size && b[i] == '"'.code.toByte()) return str().let { if (it.length <= 32) intern(it) else it }
        value()
        return null
    }

    /** The next element as props: an object's members as NNValues (empty for anything else). */
    fun props(): Map<String, NNValue> {
        sep()
        if (i >= b.size || b[i] != '{'.code.toByte()) { value(); return emptyMap() }
        return (obj(0) as NNValue.Obj).members
    }

    /** The next element as changed props: JSON null members are removals (null). */
    fun changes(): Map<String, NNValue?> {
        sep()
        if (i >= b.size || b[i] != '{'.code.toByte()) { value(); return emptyMap() }
        i++
        val out = LinkedHashMap<String, NNValue?>()
        space()
        if (i < b.size && b[i] == '}'.code.toByte()) { i++; return out }
        while (true) {
            space()
            val key = key()
            space()
            expect(':')
            space()
            if (i < b.size && b[i] == 'n'.code.toByte()) { literal("null"); out[key] = null } else out[key] = member(key, 1)
            space()
            if (i >= b.size) throw Malformed("unterminated object")
            val c = b[i++]
            if (c == '}'.code.toByte()) return out
            if (c != ','.code.toByte()) throw Malformed("expected , at ${i - 1}")
        }
    }

    /** The next element, whatever it is. */
    fun value(): NNValue {
        sep()
        return any(0)
    }

    // MARK: values

    private fun sep() {
        space()
        if (i < b.size && b[i] == ','.code.toByte()) { i++; space() }
    }

    private fun space() {
        while (i < b.size) {
            val c = b[i].toInt()
            if (c == 0x20 || c == 0x0A || c == 0x0D || c == 0x09) i++ else break
        }
    }

    private fun expect(c: Char) {
        if (i >= b.size || b[i] != c.code.toByte()) throw Malformed("expected $c at $i")
        i++
    }

    private fun any(depth: Int): NNValue {
        if (depth > 10000) throw Malformed("too deep")
        if (i >= b.size) throw Malformed("unexpected end")
        return when (b[i].toInt().toChar()) {
            '{' -> obj(depth)
            '[' -> arr(depth)
            '"' -> NNValue.Str(str())
            't' -> { literal("true"); TRUE }
            'f' -> { literal("false"); FALSE }
            'n' -> { literal("null"); NNValue.Null }
            else -> NNValue.Number(number())
        }
    }

    private fun obj(depth: Int): NNValue {
        i++
        val out = LinkedHashMap<String, NNValue>()
        space()
        if (i < b.size && b[i] == '}'.code.toByte()) { i++; return NNValue.Obj(out) }
        while (true) {
            space()
            val key = key()
            space()
            expect(':')
            space()
            out[key] = member(key, depth + 1)
            space()
            if (i >= b.size) throw Malformed("unterminated object")
            val c = b[i++]
            if (c == '}'.code.toByte()) return NNValue.Obj(out)
            if (c != ','.code.toByte()) throw Malformed("expected , at ${i - 1}")
        }
    }

    private fun arr(depth: Int): NNValue {
        i++
        val out = ArrayList<NNValue>()
        space()
        if (i < b.size && b[i] == ']'.code.toByte()) { i++; return NNValue.Arr(out) }
        while (true) {
            space()
            out.add(any(depth + 1))
            space()
            if (i >= b.size) throw Malformed("unterminated array")
            val c = b[i++]
            if (c == ']'.code.toByte()) return NNValue.Arr(out)
            if (c != ','.code.toByte()) throw Malformed("expected , at ${i - 1}")
        }
    }

    private fun literal(word: String) {
        if (i + word.length > b.size) throw Malformed("bad literal")
        for (k in word.indices) if (b[i + k].toInt() != word[k].code) throw Malformed("bad literal")
        i += word.length
    }

    /** An object key: one String per name ("className", "children"… repeat on every element; a copy each was ~5 MB of
     *  heap on a 40 000-element page, android-heap-per-box; Swift's short strings are stored inline). */
    private fun key(): String = intern(str())

    /** A member's value; a `className` string is shared like the Flight reader's (FlightJSONReader.classNames). */
    private fun member(key: String, depth: Int): NNValue {
        val v = any(depth)
        return if (key == "className" && v is NNValue.Str) NNValue.Str(intern(v.value)) else v
    }

    private fun str(): String {
        if (i >= b.size || b[i] != '"'.code.toByte()) throw Malformed("string expected at $i")
        i++
        val start = i
        var ascii = true
        while (i < b.size) {
            val c = b[i].toInt()
            if (c == '"'.code) {
                val s = if (ascii) String(b, start, i - start, Charsets.ISO_8859_1) else String(b, start, i - start, Charsets.UTF_8)
                i++
                return s
            }
            if (c == '\\'.code) return escaped(start)
            if (c < 0) ascii = false
            i++
        }
        throw Malformed("unterminated string")
    }

    private fun escaped(start: Int): String {
        val sb = StringBuilder()
        sb.append(String(b, start, i - start, Charsets.UTF_8))
        var runStart = i
        while (i < b.size) {
            val c = b[i].toInt()
            if (c == '"'.code) {
                sb.append(String(b, runStart, i - runStart, Charsets.UTF_8))
                i++
                return sb.toString()
            }
            if (c != '\\'.code) { i++; continue }
            sb.append(String(b, runStart, i - runStart, Charsets.UTF_8))
            i++
            if (i >= b.size) break
            when (b[i++].toInt().toChar()) {
                '"' -> sb.append('"')
                '\\' -> sb.append('\\')
                '/' -> sb.append('/')
                'b' -> sb.append('\b')
                'f' -> sb.append('\u000C')
                'n' -> sb.append('\n')
                'r' -> sb.append('\r')
                't' -> sb.append('\t')
                'u' -> {
                    var code = hex4()
                    if (code in 0xD800 until 0xDC00 && i + 1 < b.size && b[i] == '\\'.code.toByte() && b[i + 1] == 'u'.code.toByte()) {
                        val mark = i
                        i += 2
                        val low = hex4()
                        if (low in 0xDC00 until 0xE000) code = 0x10000 + ((code - 0xD800) shl 10) + (low - 0xDC00) else i = mark
                    }
                    if (code in 0xD800..0xDFFF) code = 0xFFFD
                    sb.appendCodePoint(code)
                }
                else -> throw Malformed("bad escape")
            }
            runStart = i
        }
        throw Malformed("unterminated string")
    }

    private fun hex4(): Int {
        if (i + 4 > b.size) throw Malformed("bad \\u escape")
        var v = 0
        repeat(4) {
            val c = b[i++].toInt().toChar()
            val d = when (c) {
                in '0'..'9' -> c - '0'
                in 'a'..'f' -> c - 'a' + 10
                in 'A'..'F' -> c - 'A' + 10
                else -> throw Malformed("bad \\u escape")
            }
            v = v shl 4 or d
        }
        return v
    }

    private fun number(): Double {
        val start = i
        if (i < b.size && b[i] == '-'.code.toByte()) i++
        while (i < b.size && (b[i] in '0'.code.toByte()..'9'.code.toByte() || b[i] == '.'.code.toByte() ||
                b[i] == 'e'.code.toByte() || b[i] == 'E'.code.toByte() || b[i] == '+'.code.toByte() || b[i] == '-'.code.toByte())) i++
        if (i == start) throw Malformed("bad number at $start")
        return java.lang.Double.parseDouble(String(b, start, i - start, Charsets.ISO_8859_1))
    }
}

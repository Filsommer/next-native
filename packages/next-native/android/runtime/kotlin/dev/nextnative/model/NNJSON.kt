// Generic JSON for the bundle's side files (styles.json, module-map.json, manifest.json): the role
// `JSONSerialization.jsonObject(with:)` plays in the Swift runtime, with its casting rules. Objects keep their key order
// (LinkedHashMap), numbers are Double, JSON null is Kotlin null. Stdlib + java.* only (no org.json: it is android.*-only).
//
// Swift reads values with `as?` casts on NSNumber/NSString/NSArray/NSDictionary; the helpers below reproduce them: an
// integral number casts to Int, a number to Double, a JSON boolean is an NSNumber (casts to 1/0 and back), and a typed
// collection cast (`as? [String]`) fails as a whole when one element does not cast.

package dev.nextnative.model

object NNJSON {
    class SyntaxError(message: String) : Exception(message)

    /** Parses one JSON text (UTF-8). Throws [SyntaxError] on malformed input, like JSONSerialization. */
    fun parse(bytes: ByteArray): Any? {
        val p = Parser(bytes)
        p.skipSpace()
        val v = p.value(0)
        p.skipSpace()
        if (p.i != bytes.size) throw SyntaxError("trailing characters at ${p.i}")
        return v
    }

    fun parse(text: String): Any? = parse(text.toByteArray(Charsets.UTF_8))

    // MARK: - Casts (`as?`)

    /** `as? Int`: an integral number in range, or a boolean. */
    fun asInt(v: Any?): Long? = when (v) {
        is Double -> if (v == Math.floor(v) && !v.isInfinite() && v >= -9.223372036854776E18 && v < 9.223372036854776E18) v.toLong() else null
        is Boolean -> if (v) 1L else 0L
        else -> null
    }

    /** `as? Double` (and `as? NSNumber` → `doubleValue`). */
    fun asDouble(v: Any?): Double? = when (v) {
        is Double -> v
        is Boolean -> if (v) 1.0 else 0.0
        else -> null
    }

    /** `as? Bool`: a boolean, or the numbers 0 and 1. */
    fun asBool(v: Any?): Boolean? = when (v) {
        is Boolean -> v
        is Double -> if (v == 1.0) true else if (v == 0.0) false else null
        else -> null
    }

    fun asString(v: Any?): String? = v as? String

    @Suppress("UNCHECKED_CAST")
    fun asObject(v: Any?): Map<String, Any?>? = v as? Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    fun asList(v: Any?): List<Any?>? = v as? List<Any?>

    /** `as? [String]`. */
    fun asStringList(v: Any?): List<String>? {
        val l = asList(v) ?: return null
        val out = ArrayList<String>(l.size)
        for (x in l) out.add(x as? String ?: return null)
        return out
    }

    /** `as? [Double]`. */
    fun asDoubleList(v: Any?): List<Double>? {
        val l = asList(v) ?: return null
        val out = ArrayList<Double>(l.size)
        for (x in l) out.add(asDouble(x) ?: return null)
        return out
    }

    /** `as? [[String: Any]]`. */
    fun asObjectList(v: Any?): List<Map<String, Any?>>? {
        val l = asList(v) ?: return null
        val out = ArrayList<Map<String, Any?>>(l.size)
        for (x in l) out.add(asObject(x) ?: return null)
        return out
    }

    /** `as? [[Any]]`. */
    fun asListList(v: Any?): List<List<Any?>>? {
        val l = asList(v) ?: return null
        val out = ArrayList<List<Any?>>(l.size)
        for (x in l) out.add(asList(x) ?: return null)
        return out
    }

    /** `as? [[String]]`. */
    fun asStringListList(v: Any?): List<List<String>>? {
        val l = asList(v) ?: return null
        val out = ArrayList<List<String>>(l.size)
        for (x in l) out.add(asStringList(x) ?: return null)
        return out
    }

    /** `as? [String: String]`. */
    fun asStringMap(v: Any?): Map<String, String>? {
        val o = asObject(v) ?: return null
        val out = LinkedHashMap<String, String>(o.size * 2)
        for ((k, x) in o) out[k] = x as? String ?: return null
        return out
    }

    /** `as? [String: T]` with an element cast that must succeed for every value. */
    inline fun <T> asMapOf(v: Any?, cast: (Any?) -> T?): Map<String, T>? {
        val o = asObject(v) ?: return null
        val out = LinkedHashMap<String, T>(o.size * 2)
        for ((k, x) in o) out[k] = cast(x) ?: return null
        return out
    }

    // MARK: - Parser

    private class Parser(val b: ByteArray) {
        var i = 0

        fun skipSpace() {
            while (i < b.size) {
                val c = b[i].toInt()
                if (c == 0x20 || c == 0x0A || c == 0x0D || c == 0x09) i++ else break
            }
        }

        fun value(depth: Int): Any? {
            if (depth > 10000) throw SyntaxError("too deep")
            if (i >= b.size) throw SyntaxError("unexpected end")
            return when (b[i].toInt().toChar()) {
                '{' -> obj(depth)
                '[' -> arr(depth)
                '"' -> string()
                't' -> { literal("true"); true }
                'f' -> { literal("false"); false }
                'n' -> { literal("null"); null }
                else -> number()
            }
        }

        private fun literal(word: String) {
            if (i + word.length > b.size) throw SyntaxError("bad literal")
            for (k in word.indices) if (b[i + k].toInt() != word[k].code) throw SyntaxError("bad literal")
            i += word.length
        }

        private fun obj(depth: Int): Map<String, Any?> {
            i++
            val out = LinkedHashMap<String, Any?>()
            skipSpace()
            if (i < b.size && b[i] == '}'.code.toByte()) { i++; return out }
            while (true) {
                skipSpace()
                if (i >= b.size || b[i] != '"'.code.toByte()) throw SyntaxError("expected key at $i")
                val key = string()
                skipSpace()
                if (i >= b.size || b[i] != ':'.code.toByte()) throw SyntaxError("expected : at $i")
                i++
                skipSpace()
                out[key] = value(depth + 1)
                skipSpace()
                if (i >= b.size) throw SyntaxError("unterminated object")
                val c = b[i++]
                if (c == '}'.code.toByte()) return out
                if (c != ','.code.toByte()) throw SyntaxError("expected , at ${i - 1}")
            }
        }

        private fun arr(depth: Int): List<Any?> {
            i++
            val out = ArrayList<Any?>()
            skipSpace()
            if (i < b.size && b[i] == ']'.code.toByte()) { i++; return out }
            while (true) {
                skipSpace()
                out.add(value(depth + 1))
                skipSpace()
                if (i >= b.size) throw SyntaxError("unterminated array")
                val c = b[i++]
                if (c == ']'.code.toByte()) return out
                if (c != ','.code.toByte()) throw SyntaxError("expected , at ${i - 1}")
            }
        }

        private fun string(): String {
            i++
            val start = i
            while (i < b.size) {
                val c = b[i].toInt()
                if (c == '"'.code) {
                    val s = String(b, start, i - start, Charsets.UTF_8)
                    i++
                    return s
                }
                if (c == '\\'.code) return escaped(start)
                if (c in 0..0x1F) throw SyntaxError("control character in string")
                i++
            }
            throw SyntaxError("unterminated string")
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
                    else -> throw SyntaxError("bad escape")
                }
                runStart = i
            }
            throw SyntaxError("unterminated string")
        }

        private fun hex4(): Int {
            if (i + 4 > b.size) throw SyntaxError("bad \\u escape")
            var v = 0
            repeat(4) {
                val c = b[i++].toInt().toChar()
                val d = when (c) {
                    in '0'..'9' -> c - '0'
                    in 'a'..'f' -> c - 'a' + 10
                    in 'A'..'F' -> c - 'A' + 10
                    else -> throw SyntaxError("bad \\u escape")
                }
                v = v shl 4 or d
            }
            return v
        }

        private fun number(): Double {
            val start = i
            if (i < b.size && b[i] == '-'.code.toByte()) i++
            val intStart = i
            while (i < b.size && b[i] in '0'.code.toByte()..'9'.code.toByte()) i++
            if (i == intStart) throw SyntaxError("bad number at $start")
            if (i - intStart > 1 && b[intStart] == '0'.code.toByte()) throw SyntaxError("leading zero at $start")
            if (i < b.size && b[i] == '.'.code.toByte()) {
                i++
                val f = i
                while (i < b.size && b[i] in '0'.code.toByte()..'9'.code.toByte()) i++
                if (i == f) throw SyntaxError("bad fraction at $start")
            }
            if (i < b.size && (b[i] == 'e'.code.toByte() || b[i] == 'E'.code.toByte())) {
                i++
                if (i < b.size && (b[i] == '+'.code.toByte() || b[i] == '-'.code.toByte())) i++
                val e = i
                while (i < b.size && b[i] in '0'.code.toByte()..'9'.code.toByte()) i++
                if (i == e) throw SyntaxError("bad exponent at $start")
            }
            return java.lang.Double.parseDouble(String(b, start, i - start, Charsets.US_ASCII))
        }
    }
}

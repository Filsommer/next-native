// Swift standard-library semantics the Kotlin ports of Model/Flight/Style depend on.
// The Swift runtime parses numbers with `Double(String)` / `Int(String)`, trims with `CharacterSet.whitespaces`, splits
// with `split(separator:)` (empty pieces omitted) and prints doubles with `description`; Kotlin's own functions differ in
// exactly the cases the golden dumps would catch (`"1d".toDouble()` is 1.0, `trim()` removes newlines, `split` keeps empty
// pieces, `Double.toString` is not shortest on JDK 17, `toIntOrNull` accepts non-ASCII digits). Stdlib + java.* only.

package dev.nextnative.model

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode

object NNSwift {
    // MARK: - Number parsing

    /** Swift's `Double(String)` (strtod in the C locale, the whole text consumed): decimal and hexadecimal floats,
     *  `inf`/`infinity`/`nan` in any ASCII case, an optional sign; no whitespace, no `d`/`f` suffix, ASCII digits only. */
    fun double(text: CharSequence): Double? {
        val s = text.toString()
        val n = s.length
        if (n == 0) return null
        var i = 0
        val negative = s[0] == '-'
        if (s[0] == '+' || s[0] == '-') i = 1
        if (i >= n) return null
        val rest = s.substring(i)
        val lower = asciiLower(rest)
        if (lower == "inf" || lower == "infinity") return if (negative) Double.NEGATIVE_INFINITY else Double.POSITIVE_INFINITY
        if (lower == "nan" || (lower.startsWith("nan(") && lower.endsWith(")") &&
                lower.substring(4, lower.length - 1).all { it in '0'..'9' || it in 'a'..'z' || it == '_' })) {
            return if (negative) -Double.NaN else Double.NaN
        }
        if (rest.length >= 2 && rest[0] == '0' && (rest[1] == 'x' || rest[1] == 'X')) {
            var j = 2
            var digits = 0
            while (j < rest.length && hexDigit(rest[j]) >= 0) { j++; digits++ }
            if (j < rest.length && rest[j] == '.') {
                j++
                while (j < rest.length && hexDigit(rest[j]) >= 0) { j++; digits++ }
            }
            if (digits == 0) return null
            val mantissaEnd = j
            var exponent = "0"
            if (j < rest.length && (rest[j] == 'p' || rest[j] == 'P')) {
                j++
                val expStart = j
                if (j < rest.length && (rest[j] == '+' || rest[j] == '-')) j++
                val expDigits = j
                while (j < rest.length && rest[j] in '0'..'9') j++
                if (j == expDigits) return null
                exponent = rest.substring(expStart, j)
            }
            if (j != rest.length) return null
            val mantissa = rest.substring(2, mantissaEnd)
            return java.lang.Double.parseDouble((if (negative) "-" else "") + "0x" + (if (mantissa == ".") "0" else mantissa) + "p" + exponent)
        }
        var j = 0
        var digits = 0
        while (j < rest.length && rest[j] in '0'..'9') { j++; digits++ }
        if (j < rest.length && rest[j] == '.') {
            j++
            while (j < rest.length && rest[j] in '0'..'9') { j++; digits++ }
        }
        if (digits == 0) return null
        if (j < rest.length && (rest[j] == 'e' || rest[j] == 'E')) {
            j++
            if (j < rest.length && (rest[j] == '+' || rest[j] == '-')) j++
            val expDigits = j
            while (j < rest.length && rest[j] in '0'..'9') j++
            if (j == expDigits) return null
        }
        if (j != rest.length) return null
        return java.lang.Double.parseDouble(s)
    }

    /** Swift's `Int(String, radix:)` (64-bit): an optional sign and ASCII digits only; nil on overflow. */
    fun int(text: CharSequence, radix: Int = 10): Long? {
        val n = text.length
        if (n == 0) return null
        var i = 0
        val negative = text[0] == '-'
        if (text[0] == '+' || text[0] == '-') {
            i = 1
            if (n == 1) return null
        }
        // accumulate negatively so that Long.MIN_VALUE parses
        val limit = if (negative) Long.MIN_VALUE else -Long.MAX_VALUE
        val multmin = limit / radix
        var v = 0L
        while (i < n) {
            val d = digit(text[i], radix)
            if (d < 0 || v < multmin) return null
            v *= radix
            if (v < limit + d) return null
            v -= d
            i++
        }
        return if (negative) v else -v
    }

    /** Swift's `UInt64(String, radix:)`: the value's bits as a Long; `-0` is 0, other negative values are nil. */
    fun uint64(text: CharSequence, radix: Int = 10): Long? {
        val n = text.length
        if (n == 0) return null
        var i = 0
        val negative = text[0] == '-'
        if (text[0] == '+' || text[0] == '-') {
            i = 1
            if (n == 1) return null
        }
        var v = 0L
        val max = java.lang.Long.divideUnsigned(-1L, radix.toLong())
        while (i < n) {
            val d = digit(text[i], radix)
            if (d < 0 || java.lang.Long.compareUnsigned(v, max) > 0) return null
            val next = v * radix + d
            if (java.lang.Long.compareUnsigned(next, v * radix) < 0) return null
            v = next
            i++
        }
        if (negative && v != 0L) return null
        return v
    }

    private fun digit(c: Char, radix: Int): Int {
        val d = when (c) {
            in '0'..'9' -> c - '0'
            in 'a'..'z' -> c - 'a' + 10
            in 'A'..'Z' -> c - 'A' + 10
            else -> return -1
        }
        return if (d < radix) d else -1
    }

    private fun hexDigit(c: Char): Int = digit(c, 16)

    private fun asciiLower(s: String): String {
        val chars = CharArray(s.length) { val c = s[it]; if (c in 'A'..'Z') c + 32 else c }
        return String(chars)
    }

    // MARK: - Text

    /** `CharacterSet.whitespaces`: tab and the space separators (Zs); not newlines. */
    fun isTrimmable(c: Char): Boolean = when (c) {
        '\t', ' ', ' ', ' ', ' ', ' ', '　' -> true
        else -> c in ' '..' '
    }

    /** `trimmingCharacters(in: .whitespaces)`. */
    fun trimWhitespaces(s: String): String {
        var start = 0
        var end = s.length
        while (start < end && isTrimmable(s[start])) start++
        while (end > start && isTrimmable(s[end - 1])) end--
        return if (start == 0 && end == s.length) s else s.substring(start, end)
    }

    /** `Character.isWhitespace` (the Unicode White_Space property). */
    fun isWhitespace(c: Char): Boolean = when (c) {
        in '\u0009'..'\u000D', ' ', '\u0085', ' ', ' ', ' ', ' ', ' ', ' ', '　' -> true
        else -> c in ' '..' '
    }

    /** `split(separator:)`: empty pieces omitted. */
    fun split(s: String, separator: Char): List<String> = split(s) { it == separator }

    /** `split(whereSeparator:)`: empty pieces omitted. */
    inline fun split(s: String, isSeparator: (Char) -> Boolean): List<String> {
        val out = ArrayList<String>()
        var start = -1
        for (i in s.indices) {
            if (isSeparator(s[i])) {
                if (start >= 0) { out.add(s.substring(start, i)); start = -1 }
            } else if (start < 0) {
                start = i
            }
        }
        if (start >= 0) out.add(s.substring(start))
        return out
    }

    // MARK: - Number formatting

    /** `Double.rounded()`: to nearest, halves away from zero. */
    fun rounded(x: Double): Double {
        if (x.isNaN() || x.isInfinite()) return x
        val floor = Math.floor(x)
        val diff = x - floor
        return when {
            diff > 0.5 -> floor + 1
            diff < 0.5 -> floor
            else -> if (x > 0) floor + 1 else floor
        }
    }

    private val two = BigDecimal(2)

    /** The shortest decimal digits that round-trip to `v` (finite, non-zero; the sign is ignored), closest to `v` when
     *  several have that length (the even one on a tie): `v = 0.<digits> × 10^point`. What Swift's `description` and
     *  JavaScript's `Number::toString` print, computed exactly (Kotlin's `Double.toString` is not shortest on JDK 17). */
    fun shortestDigits(v: Double): Pair<String, Int> {
        val a = Math.abs(v)
        val exact = BigDecimal(a)
        val even = (java.lang.Double.doubleToRawLongBits(a) and 1L) == 0L
        val down = BigDecimal(Math.nextDown(a))
        val up = Math.nextUp(a)
        val low = exact.add(down).divide(two)
        val high = if (up.isInfinite()) exact.add(exact.subtract(down).divide(two)) else exact.add(BigDecimal(up)).divide(two)
        fun inside(d: BigDecimal): Boolean {
            val lo = d.compareTo(low)
            val hi = d.compareTo(high)
            return (lo > 0 || (even && lo == 0)) && (hi < 0 || (even && hi == 0))
        }
        for (k in 1..17) {
            val d1 = exact.round(MathContext(k, RoundingMode.FLOOR))
            val d2 = exact.round(MathContext(k, RoundingMode.CEILING))
            val ok1 = inside(d1)
            val ok2 = inside(d2)
            if (!ok1 && !ok2) continue
            val pick = when {
                ok1 && ok2 -> {
                    val c = exact.subtract(d1).compareTo(d2.subtract(exact))
                    when {
                        c < 0 -> d1
                        c > 0 -> d2
                        else -> if (d1.stripTrailingZeros().unscaledValue().testBit(0)) d2 else d1
                    }
                }
                ok1 -> d1
                else -> d2
            }
            val stripped = pick.stripTrailingZeros()
            val digits = stripped.unscaledValue().toString()
            return digits to (digits.length - stripped.scale())
        }
        // unreachable: 17 significant digits always round-trip
        val stripped = exact.round(MathContext(17, RoundingMode.HALF_EVEN)).stripTrailingZeros()
        val digits = stripped.unscaledValue().toString()
        return digits to (digits.length - stripped.scale())
    }

    /** Swift's `String(v)` / `description`: shortest digits, exponential below 1e-4 or above 2^53 (`1e-05`, `1e+16`),
     *  else decimal with at least one fraction digit (`24.0`, `0.0001`); `nan`, `inf`, `-0.0`. */
    fun description(v: Double): String {
        if (v.isNaN()) return if (java.lang.Double.doubleToRawLongBits(v) < 0) "-nan" else "nan"
        if (v.isInfinite()) return if (v < 0) "-inf" else "inf"
        if (v == 0.0) return if (1.0 / v < 0) "-0.0" else "0.0"
        val sign = if (v < 0) "-" else ""
        val a = Math.abs(v)
        if (a == Math.floor(a) && a <= 9007199254740992.0) return sign + a.toLong().toString() + ".0"
        val (digits, point) = shortestDigits(a)
        val k = digits.length
        if (point < -3 || a > 9007199254740992.0) {
            val e = point - 1
            val exp = Math.abs(e).toString().padStart(2, '0')
            return sign + digits[0] + (if (k > 1) "." + digits.substring(1) else "") + "e" + (if (e < 0) "-" else "+") + exp
        }
        return sign + when {
            point <= 0 -> "0." + "0".repeat(-point) + digits
            point >= k -> digits + "0".repeat(point - k) + ".0"
            else -> digits.substring(0, point) + "." + digits.substring(point)
        }
    }

    /** C's `%g` (`String(format: "%g", v)`): 6 significant digits, correctly rounded, trailing zeros dropped, exponent
     *  form (`1e+06`, `1e-05`) when the exponent is below -4 or at least 6. Java's `%g` keeps trailing zeros. */
    fun formatG(v: Double): String {
        if (v.isNaN()) return "nan"
        if (v.isInfinite()) return if (v < 0) "-inf" else "inf"
        if (v == 0.0) return if (1.0 / v < 0) "-0" else "0"
        val bd = BigDecimal(v).round(MathContext(6, RoundingMode.HALF_EVEN))
        val exp = bd.precision() - bd.scale() - 1
        if (exp < -4 || exp >= 6) {
            val mantissa = bd.movePointLeft(exp).stripTrailingZeros().toPlainString()
            val e = Math.abs(exp).toString().padStart(2, '0')
            return mantissa + "e" + (if (exp < 0) "-" else "+") + e
        }
        return bd.stripTrailingZeros().toPlainString()
    }
}

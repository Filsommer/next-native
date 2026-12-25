// Port of ios/Runtime/Style/NNCSSText.swift (lockstep:).
// Finishes composed values (`{"$css": …}` template text, styles.md §4) after the cascade: substitutes the
// element-local vars, evaluates calc() and color-mix(), and parses the result into the typed value the painter
// uses. The converter normalizes everything else (colors are #hex or color(display-p3 …), lengths px).
//
// Typed shapes (same as when the converter types a value itself):
//   boxShadow/textShadow  [{x, y, blur, spread, color, inset?}]           no-op shadows dropped
//   filter/backdropFilter [["blur", px] | ["grayscale", n] … | ["hue-rotate", deg] | ["drop-shadow", x, y, blur, color]]
//   transform             [["translate", x, y] | ["rotate", deg] | ["scale", sx, sy] | ["skew", ax, ay] | ["matrix", a…f]
//                          | ["translate3d", x, y, z] | ["scale3d", sx, sy, sz] | ["rotate3d", x, y, z, deg] | ["perspective", d]
//                          | ["matrix3d", 16 numbers, column-major]]
//   translate / scale     [x, y] (px or %) / [sx, sy];  rotate: deg;  "none" keyword
//   backgroundImage       {type: linear|radial, angle? | to?, space, stops: [[color, position|"auto"]]} or "none"

package dev.nextnative.style

import dev.nextnative.model.NNSwift
import java.util.concurrent.ConcurrentHashMap
import java.util.regex.Pattern

internal object NNCSSText {
    /** Substitutes `var(--x[, fallback])`: the element's own vars first, then @property initial values, then the
     *  fallback (a missing var without fallback is the guaranteed-invalid value: empty here). */
    fun substitute(text: String, vars: Map<String, String>, initial: Map<String, String>, depth: Int = 0): String =
        substitute(text, { vars[it] }, initial) ?: substitute(text, { vars[it] ?: "" }, initial) ?: ""

    /** Bounds on hostile or broken CSS (a doubling chain `--b: var(--a) var(--a)` ×25, a 20 000-deep `calc((((…`: a
     *  StackOverflowError): var() substitutions per value (real tables: at most 71), a substituted value's length
     *  (Blink's CSSVariableData::kMaxVariableBytes; UTF-16 units here, UTF-8 bytes in Swift: the same for ASCII) and
     *  parenthesis / function nesting (real tables: at most 4). Swift twin: the same three. */
    private const val MAX_VAR_STEPS = 4_096
    private const val MAX_VAR_OUTPUT = 2_097_152
    private const val MAX_GROUP_DEPTH = 64

    /** Substitutes `var(--x[, fallback])` with `lookup` (the element's custom properties, then the ones it inherits),
     *  then @property initial values, then the fallback. null when a var without fallback is missing: the declaration
     *  is invalid at computed-value time (CSS Variables §3), and the property is unset. A custom property whose own
     *  value is invalid counts as missing (its var()s use their fallbacks). Substituted values are token sequences: a
     *  space keeps them from merging with what is next to them (`var(--d)var(--e)` with `.1s` and `ease`). */

    fun substitute(text: String, lookup: (String) -> String?, initial: Map<String, String>, depth: Int = 0): String? =
        substituteBudget(text, lookup, initial, depth, intArrayOf(0))

    private fun substituteBudget(text: String, lookup: (String) -> String?, initial: Map<String, String>, depth: Int, steps: IntArray): String? {
        if (depth >= 32 || text.length > MAX_VAR_OUTPUT) return null
        if (++steps[0] > MAX_VAR_STEPS) return null
        val start = text.indexOf("var(")
        if (start < 0) return text
        var out = text.substring(0, start)
        var i = start + 4
        var level = 1
        var comma = -1
        while (i < text.length && level > 0) {
            when (text[i]) {
                '(' -> level += 1
                ')' -> level -= 1
                ',' -> if (level == 1 && comma < 0) comma = i
            }
            if (level > 0) i += 1
        }
        val close = i
        val name = NNSwift.trimWhitespaces(text.substring(start + 4, if (comma >= 0) comma else close))
        var value: String? = null
        val own = lookup(name) ?: initial[name]
        if (own != null) value = substituteBudget(own, lookup, initial, depth + 1, steps)
        if (value == null && comma >= 0) value = substituteBudget(text.substring(comma + 1, close), lookup, initial, depth + 1, steps)
        if (value == null) return null
        out = glue(out, NNSwift.trimWhitespaces(value))
        if (out.length > MAX_VAR_OUTPUT) return null
        val rest = if (close < text.length) text.substring(close + 1) else ""
        val tail = substituteBudget(rest, lookup, initial, depth, steps) ?: return null
        val merged = glue(out, tail)
        return if (merged.length <= MAX_VAR_OUTPUT) merged else null
    }

    /** `var(--x[, fallback])` references to the custom properties in `vars` replaced by their values; references to
     *  other ones stay as written (their fallbacks substituted the same way), for a later substitution that knows more
     *  vars (an element's own and inherited ones). */
    fun substituteKnown(text: String, vars: Map<String, String>, depth: Int = 0): String =
        substituteKnownBudget(text, vars, depth, intArrayOf(0))

    private fun substituteKnownBudget(text: String, vars: Map<String, String>, depth: Int, steps: IntArray): String {
        if (depth >= 32 || ++steps[0] > MAX_VAR_STEPS || text.length > MAX_VAR_OUTPUT) return text
        val start = text.indexOf("var(")
        if (start < 0) return text
        var i = start + 4
        var level = 1
        var comma = -1
        while (i < text.length && level > 0) {
            when (text[i]) {
                '(' -> level += 1
                ')' -> level -= 1
                ',' -> if (level == 1 && comma < 0) comma = i
            }
            if (level > 0) i += 1
        }
        if (i >= text.length) return text // unbalanced: as written
        val name = NNSwift.trimWhitespaces(text.substring(start + 4, if (comma >= 0) comma else i))
        val head = text.substring(0, start)
        val tail = substituteKnownBudget(text.substring(i + 1), vars, depth, steps)
        val value = vars[name]
        if (value != null) {
            val own = NNSwift.trimWhitespaces(substituteKnownBudget(value, vars, depth + 1, steps))
            val res = glue(glue(head, own), tail)
            return if (res.length <= MAX_VAR_OUTPUT) res else text
        }
        val fallback = if (comma >= 0) ", " + NNSwift.trimWhitespaces(substituteKnownBudget(text.substring(comma + 1, i), vars, depth + 1, steps)) else ""
        val res = "${head}var($name$fallback)$tail"
        return if (res.length <= MAX_VAR_OUTPUT) res else text
    }

    /** Viewport units (`100dvh`, `50vw`) as px, so calc() can add them to other lengths (the Drawer's
     *  `calc(100dvh - 6rem)`). The small, large and dynamic viewports are the same natively. */
    /** cq* lengths in CSS text as px (Contain 3 §6.1: a gradient stop's `5cqw` in a composed value the converter leaves
     *  as text), as `viewportUnits`; a unit whose container is not laid out yet stays. */
    fun containerUnits(text: String, containers: NNContainers?, env: NNStyleEnv): String {
        if (!text.contains("cq")) return text
        val c = containers ?: NNContainers()
        val out = StringBuilder()
        var last = 0
        val m = containerUnit.matcher(text)
        while (m.find()) {
            val n = NNSwift.double(m.group(1)) ?: continue
            val basis = c.unit(m.group(2), env) ?: continue
            out.append(text, last, m.start()).append(NNSwift.description(n * basis / 100)).append("px")
            last = m.end()
        }
        return out.append(text, last, text.length).toString()
    }

    /** Whether CSS text has a cq* length (`5cqw`): a shorthand with one is expanded per element (NNInlineStyle). */
    fun hasContainerUnits(text: String): Boolean = text.contains("cq") && containerUnit.matcher(text).find()

    fun viewportUnits(text: String, width: Double, height: Double): String {
        if (!(text.contains("vh") || text.contains("vw") || text.contains("vmin") || text.contains("vmax"))) return text
        val out = StringBuilder()
        var last = 0
        val m = viewportUnit.matcher(text)
        while (m.find()) {
            val n = NNSwift.double(m.group(1)) ?: continue
            val unit = m.group(2)
            val basis = if (unit.endsWith("vh")) height else if (unit.endsWith("vw")) width else if (unit == "vmin") minOf(width, height) else maxOf(width, height)
            out.append(text, last, m.start()).append(NNSwift.description(n * basis / 100)).append("px")
            last = m.end()
        }
        return out.append(text, last, text.length).toString()
    }

    /** `rem` lengths as px at the root font size `rem` (the style table's: NNStyleTable.finish). Done on the text, so what
     *  is parsed and memoized here depends on the text alone, never on which table was built last (SPEC §15). */
    fun remUnits(text: String, rem: Double): String {
        if (!text.contains("rem")) return text
        val out = StringBuilder()
        var last = 0
        val m = remUnit.matcher(text)
        while (m.find()) {
            val n = NNSwift.double(m.group(1)) ?: continue
            out.append(text, last, m.start()).append(NNSwift.description(n * rem)).append("px")
            last = m.end()
        }
        return out.append(text, last, text.length).toString()
    }

    /** `em` and the font-relative units (`ch`, `ex`, `cap`, `ic`, `lh`) as px in the element's font (a composed value's
     *  text: `box-shadow: 0 0 0 .25em`, `translate: 2ch`), before it is parsed. */
    internal fun fontUnits(text: String, font: NNFontContext): String {
        if (!(text.contains("em") || text.contains("ch") || text.contains("ex") || text.contains("cap") || text.contains("ic") || text.contains("lh"))) return text
        val out = StringBuilder()
        var last = 0
        val m = fontUnit.matcher(text)
        while (m.find()) {
            val n = NNSwift.double(m.group(1)) ?: continue
            val px = when (m.group(2)) {
                "em" -> font.em
                "rem" -> font.rem
                "ch" -> font.units.ch
                "ex" -> font.units.ex
                "cap" -> font.units.cap
                "ic" -> font.units.ic
                "lh" -> font.units.lineHeight
                "rch" -> font.rootUnits.ch
                "rex" -> font.rootUnits.ex
                "rcap" -> font.rootUnits.cap
                "ric" -> font.rootUnits.ic
                else -> font.rootUnits.lineHeight
            }
            out.append(text, last, m.start()).append(NNSwift.description(n * px)).append("px")
            last = m.end()
        }
        return out.append(text, last, text.length).toString()
    }

    /** Whether the text reads an environment variable the keyboard changes (NNStyleEnv.keyboard, covered). */
    fun movesWithKeyboard(text: String): Boolean = text.contains("keyboard-inset") || text.contains("safe-area-inset-bottom")

    /** `env(safe-area-inset-top|right|bottom|left[, fallback])` and `env(keyboard-inset-height[, fallback])` as px. */
    fun environment(text: String, env: NNStyleEnv): String {
        if (!text.contains("env(")) return text
        val out = StringBuilder()
        var last = 0
        val m = environmentVariable.matcher(text)
        while (m.find()) {
            val value = NNEnvLength.variable(m.group(1), env) ?: 0.0
            out.append(text, last, m.start()).append(NNSwift.description(value)).append("px")
            last = m.end()
        }
        return out.append(text, last, text.length).toString()
    }

    // NSRegularExpression (ICU) semantics: \w and \d are Unicode classes. The JVM needs UNICODE_CHARACTER_CLASS for
    // that; Android's regex is ICU's (Unicode classes already) and rejects the flag with IllegalArgumentException.
    private fun icu(regex: String): Pattern =
        try { Pattern.compile(regex, Pattern.UNICODE_CHARACTER_CLASS) } catch (e: IllegalArgumentException) { Pattern.compile(regex) }
    private val environmentVariable: Pattern = icu("env\\(\\s*(safe-area-inset-(?:top|right|bottom|left)|keyboard-inset-height)\\s*(?:,[^()]*(?:\\([^()]*\\)[^()]*)*)?\\)")
    private val remUnit: Pattern = icu("(?<![\\w.])(-?\\d*\\.?\\d+)rem(?![\\w-])")
    /** Whether the text has a font-relative length (`calc(200% + 3ch)`): resolved once the element's font is known. */
    internal fun hasFontUnits(text: String): Boolean = fontUnit.matcher(text).find()
    private val fontUnit: Pattern = icu("(?<![\\w.])(-?\\d*\\.?\\d+)(r?em|r?ch|r?ex|r?cap|r?ic|r?lh)(?![\\w-])")
    private val containerUnit: Pattern = icu("(?<![\\w.])(-?\\d*\\.?\\d+)(cqmin|cqmax|cqw|cqh|cqi|cqb)(?![\\w-])")
    private val viewportUnit: Pattern = icu("(?<![\\w.])(-?\\d*\\.?\\d+)(dvh|svh|lvh|vh|dvw|svw|lvw|vw|vmin|vmax)(?![\\w-])")

    /** `a` then `b`, with a space when the last character of `a` and the first of `b` would merge into one token. */
    private fun glue(a: String, b: String): String {
        if (a.isEmpty() || b.isEmpty()) return a + b
        val x = a[a.length - 1]
        val y = b[0]
        // `-` too: `var(--dash)-` is two `-` delims, not the ident `--` (CSS Variables §3; NNCSSText.swift)
        fun word(c: Char) = isDigit(c) || isNameStart(c) || c == '%' || c == '-'
        return if (word(x) && (word(y) || y == '.') && y != '%') "$a $b" else a + b
    }

    // MARK: - Tokens

    sealed class Token {
        /** unit "" for plain numbers */
        class Number(val value: Double, val unit: String) : Token() {
            override fun equals(other: Any?) = other is Number && other.value == value && other.unit == unit
            override fun hashCode() = unit.hashCode()
        }
        data class Ident(val name: String) : Token()
        data class Hash(val text: String) : Token()
        /** arguments split at top-level commas */
        data class Function(val name: String, val args: List<List<Token>>) : Token()
        /** + - * / (calc), / (color alpha) */
        data class Op(val op: Char) : Token()
        /** `"…"` / `'…'`, escapes decoded (`content`) */
        data class Str(val text: String) : Token()
    }

    private class Scanner(val s: String) {
        var i = 0
        fun first(): Char? = if (i < s.length) s[i] else null
        fun second(): Char? = if (i + 1 < s.length) s[i + 1] else null
        fun removeFirst() { i += 1 }
    }

    /** Top-level comma-separated groups of tokens. */
    fun tokenize(text: String): List<List<Token>> = groups(Scanner(text))

    private fun groups(s: Scanner, depth: Int = 0): List<List<Token>> {
        if (depth >= MAX_GROUP_DEPTH) {
            var level = 1
            while (level > 0) {
                val ch = s.first() ?: break
                s.removeFirst()
                if (ch == '(') level += 1 else if (ch == ')') level -= 1
            }
            return listOf(emptyList())
        }
        val out = ArrayList<ArrayList<Token>>()
        out.add(ArrayList())
        while (true) {
            val c = s.first() ?: break
            if (c == ')') { s.removeFirst(); break }
            if (c == ',') { s.removeFirst(); out.add(ArrayList()); continue }
            if (c == ' ' || c == '\n' || c == '\t') { s.removeFirst(); continue }
            if (c == '#') {
                s.removeFirst()
                out.last().add(Token.Hash("#" + word(s)))
                continue
            }
            if (c == '"' || c == '\'') {
                out.last().add(Token.Str(quoted(s)))
                continue
            }
            // CSS tokenization: a sign directly followed by a digit is part of the number ("-3px"); calc() operators
            // are whitespace-separated
            if (isDigit(c) || c == '.' || ((c == '-' || c == '+') && s.second().let { it != null && (isDigit(it) || it == '.') })) {
                out.last().add(number(s))
                continue
            }
            if (c == '(') { // a parenthesized calc() term: `calc((var(--a) - var(--b)) * 12px)`
                s.removeFirst()
                out.last().add(Token.Function("calc", groups(s, depth + 1)))
                continue
            }
            if (c == '+' || c == '*' || c == '/' || (c == '-' && !(s.second()?.let { isNameStart(it) } ?: false))) {
                s.removeFirst()
                out.last().add(Token.Op(c))
                continue
            }
            val name = word(s)
            if (name.isEmpty()) { s.removeFirst(); continue } // stray character
            if (s.first() == '(') {
                s.removeFirst()
                val q = s.first()
                if (name.lowercase() == "url" && q != null && q != '"' && q != '\'') { // `url(/a.png)`: the address as written
                    val raw = StringBuilder()
                    while (true) { val ch = s.first() ?: break; if (ch == ')') break; raw.append(ch); s.removeFirst() }
                    if (s.first() != null) s.removeFirst()
                    out.last().add(Token.Function("url", listOf(listOf(Token.Str(NNSwift.trimWhitespaces(raw.toString()))))))
                    continue
                }
                out.last().add(Token.Function(name.lowercase(), groups(s, depth + 1)))
            } else {
                out.last().add(Token.Ident(name.lowercase()))
            }
        }
        return if (out.size == 1 && out[0].isEmpty()) emptyList() else out
    }

    /** A quoted string from its opening quote: JSON escapes (`\"`, `\\`, `\n`, `\u201C`: the converter writes strings
     *  with JSON.stringify) and CSS hex escapes (`\201C `). Works on code points, as Swift's unicode scalars. */
    private fun quoted(s: Scanner): String {
        val quote = s.first()!!
        s.removeFirst()
        val out = StringBuilder()
        while (true) {
            val c = s.first() ?: break
            s.removeFirst()
            if (c == quote) break
            val e = s.first()
            if (c != '\\' || e == null) { out.append(c); continue }
            s.removeFirst()
            when {
                e == 'n' -> out.append('\n')
                e == 't' -> out.append('\t')
                e == 'r' -> out.append('\r')
                e == 'b' -> out.append('\u0008')
                e == 'f' -> out.append('\u000C')
                e == 'u' && s.i + 4 <= s.s.length && s.s.substring(s.i, s.i + 4).all { isHex(it) } -> {
                    val v = s.s.substring(s.i, s.i + 4).toInt(16)
                    s.i += 4
                    out.appendCodePoint(if (Character.isValidCodePoint(v) && v !in 0xD800..0xDFFF) v else 0xFFFD)
                }
                isHex(e) -> {
                    val hex = StringBuilder().append(e)
                    while (hex.length < 6) { val h = s.first() ?: break; if (!isHex(h)) break; hex.append(h); s.removeFirst() }
                    if (s.first() == ' ') s.removeFirst()
                    val v = hex.toString().toInt(16)
                    out.appendCodePoint(if (Character.isValidCodePoint(v) && v !in 0xD800..0xDFFF) v else 0xFFFD)
                }
                else -> out.append(e)
            }
        }
        return out.toString()
    }

    private fun isHex(c: Char) = isDigit(c) || c in 'a'..'f' || c in 'A'..'F'

    /** A string as JSON writes it (the converter's `content` strings are JSON.stringify output, kept in that form). */
    fun jsonQuoted(text: String): String {
        val out = StringBuilder("\"")
        for (c in text) {
            when {
                c == '"' -> out.append("\\\"")
                c == '\\' -> out.append("\\\\")
                c == '\n' -> out.append("\\n")
                c == '\r' -> out.append("\\r")
                c == '\t' -> out.append("\\t")
                c == '\u0008' -> out.append("\\b")
                c == '\u000C' -> out.append("\\f")
                c.code < 0x20 -> out.append(String.format("\\u%04x", c.code))
                else -> out.append(c)
            }
        }
        return out.append('"').toString()
    }

    private fun isDigit(c: Char) = c in '0'..'9'
    private fun isNameStart(c: Char) = c == '-' || c == '_' || c in 'a'..'z' || c in 'A'..'Z'

    private fun word(s: Scanner): String {
        val start = s.i
        while (true) {
            val c = s.first() ?: break
            if (!(isNameStart(c) || isDigit(c))) break
            s.removeFirst()
        }
        return s.s.substring(start, s.i)
    }

    private fun number(s: Scanner): Token {
        val n = StringBuilder()
        s.first()?.let { if (it == '-' || it == '+') { n.append(it); s.removeFirst() } }
        while (true) {
            val c = s.first() ?: break
            if (!(isDigit(c) || c == '.' || ((c == 'e' || c == 'E') && s.second().let { it != null && (isDigit(it) || it == '-') }))) break
            n.append(c)
            s.removeFirst()
            if (c == 'e' || c == 'E') {
                if (s.first() == '-') { n.append('-'); s.removeFirst() }
            }
        }
        val unit = if (s.first() == '%') { s.removeFirst(); "%" } else word(s).lowercase()
        return Token.Number(NNSwift.double(n) ?: 0.0, unit)
    }

    // MARK: - calc()

    /** A calc() result: px and % kept apart (mixed sums are approximated by their px part), or a plain
     *  number/angle/time. */
    /** CSS absolute units in px (`4cm` in an svg's width attribute, `12pt` in an inline style). */
    val ABSOLUTE_UNITS = mapOf("pt" to 4.0 / 3, "pc" to 16.0, "in" to 96.0, "cm" to 96 / 2.54, "mm" to 96 / 25.4, "q" to 96 / 101.6)

    private class Quantity(val px: Double = 0.0, val percent: Double = 0.0, val deg: Double = 0.0, val plain: Double = 0.0,
                           val sec: Double = 0.0)

    private fun quantity(t: Token): Quantity? = when (t) {
        is Token.Number -> when (t.unit) {
            "" -> Quantity(plain = t.value)
            "px" -> Quantity(px = t.value)
            "rem" -> Quantity(px = t.value * 16) // a style table's text has its rem in px already (`remUnits`)
            "%" -> Quantity(percent = t.value)
            in ABSOLUTE_UNITS -> Quantity(px = t.value * ABSOLUTE_UNITS.getValue(t.unit))
            "deg" -> Quantity(deg = t.value)
            "rad" -> Quantity(deg = t.value * 180 / Math.PI)
            "turn" -> Quantity(deg = t.value * 360)
            "grad" -> Quantity(deg = t.value * 0.9)
            "s" -> Quantity(sec = t.value)
            "ms" -> Quantity(sec = t.value / 1000)
            else -> null
        }
        is Token.Function -> when (t.name) {
            "calc" -> t.args.firstOrNull()?.let { evaluate(it) }
            // min()/max()/clamp() compare like-typed values (Base UI's Drawer: `max(0px, calc(…))`, `clamp(0, …, 1)`);
            // the comparison uses the sum of the parts (a mixed px/% argument is compared by its px part)
            "min", "max", "clamp" -> run {
                val values = t.args.mapNotNull { evaluate(it) }
                if (values.size != t.args.size || values.isEmpty()) return@run null
                fun key(q: Quantity) = q.px + q.percent + q.deg + q.plain + q.sec
                if (t.name == "clamp") {
                    if (values.size != 3) return@run null
                    val lo = values[0]
                    val v = values[1]
                    val hi = values[2]
                    return@run if (key(v) < key(lo)) lo else if (key(v) > key(hi)) (if (key(hi) < key(lo)) lo else hi) else v
                }
                values.drop(1).fold(values[0]) { acc, q ->
                    if (t.name == "min") (if (key(q) < key(acc)) q else acc) else (if (key(q) > key(acc)) q else acc)
                }
            }
            else -> null
        }
        else -> null
    }

    /** A time (`0.2s`, `150ms`, a calc()/min()/max()/clamp() of times: `calc(0.8 * 0.1s)`) in seconds; null: not a time. */
    internal fun seconds(t: Token): Double? = when {
        t is Token.Number -> if (t.unit == "s") t.value else if (t.unit == "ms") t.value / 1000 else null
        t is Token.Function && t.name in listOf("calc", "min", "max", "clamp") ->
            quantity(t)?.takeIf { it.px == 0.0 && it.percent == 0.0 && it.deg == 0.0 && it.plain == 0.0 }?.sec
        else -> null
    }

    /** Left-to-right with * and / binding tighter than + and -. */
    private fun evaluate(tokens: List<Token>): Quantity? {
        val terms = ArrayList<Pair<Double, Quantity>>()
        var sign = 1.0
        var cur: Quantity? = null
        var pendingOp: Char? = null
        for (t in tokens) {
            if (t is Token.Op) {
                val o = t.op
                if (o == '+' || o == '-') {
                    cur?.let { terms.add(sign to it) }
                    cur = null
                    sign = if (o == '-') -1.0 else 1.0
                } else {
                    pendingOp = o
                }
                continue
            }
            val q = quantity(t) ?: return null
            val c = cur
            val op = pendingOp
            if (c != null && op != null) {
                // one side of * and / is a plain number in valid CSS
                fun isPlain(x: Quantity) = x.px == 0.0 && x.percent == 0.0 && x.deg == 0.0 && x.sec == 0.0
                val scale = if (isPlain(q)) q.plain else c.plain
                val base = if (isPlain(q)) c else q
                val k = if (op == '*') scale else (if (scale == 0.0) 0.0 else 1 / scale)
                cur = if (op == '*') {
                    Quantity(base.px * k, base.percent * k, base.deg * k, if (isPlain(q) && isPlain(c)) c.plain * q.plain else base.plain * k,
                        base.sec * k)
                } else {
                    Quantity(c.px * k, c.percent * k, c.deg * k, c.plain * k, c.sec * k)
                }
                pendingOp = null
            } else {
                cur = q
            }
        }
        cur?.let { terms.add(sign to it) }
        var px = 0.0
        var percent = 0.0
        var deg = 0.0
        var plain = 0.0
        var sec = 0.0
        for ((s, q) in terms) {
            px += s * q.px; percent += s * q.percent; deg += s * q.deg; plain += s * q.plain
            sec += s * q.sec
        }
        return Quantity(px, percent, deg, plain, sec)
    }

    /** An `animation-range-start` / `-end` entry: `normal`, a length-percentage, or a named range and its offset
     *  (`entry 10%`: `Lst(Keyword("entry"), Percent(10))`; omitted: 0% for a start, 100% for an end), as the converter's
     *  (styles/props.ts rangeEdge). iOS twin: NNCSSText.rangeEdge. */
    fun rangeEdge(g: List<Token>, end: Boolean): NNStyleValue? {
        val t = g.firstOrNull() ?: return null
        if (g.size > 2) return null
        if (t is Token.Ident) {
            if (t.name == "normal" && g.size == 1) return NNStyleValue.Keyword("normal")
            if (t.name !in listOf("cover", "contain", "entry", "exit", "entry-crossing", "exit-crossing", "scroll")) return null
            val o = if (g.size > 1) percentOrLength(g[1]) ?: return null else NNStyleValue.Percent(if (end) 100.0 else 0.0)
            return NNStyleValue.Lst(listOf(NNStyleValue.Keyword(t.name), o))
        }
        return if (g.size == 1) length(t) else null
    }

    /** A view timeline's inset: `auto` or a length-percentage. */
    fun inset(t: Token): NNStyleValue? = if (t == Token.Ident("auto")) NNStyleValue.Keyword("auto") else percentOrLength(t)

    /** `length`, keeping a plain percentage typed (`0%` is `Percent(0)`, as the converter writes it). */
    fun percentOrLength(t: Token): NNStyleValue? = if (t is Token.Number && t.unit == "%") NNStyleValue.Percent(t.value) else length(t)

    /** A length/percentage token (also calc()): px number or % value; a sum of both (`calc(100% + 2px)`, the Drawer's
     *  closed transform) is `.list([.percent, .number])`, which NNTransform.length resolves against the box. */
    fun length(t: Token): NNStyleValue? {
        val q = quantity(t) ?: return null
        if (q.percent != 0.0 && q.px == 0.0) return NNStyleValue.Percent(q.percent)
        if (q.percent != 0.0) return NNStyleValue.Lst(listOf(NNStyleValue.Percent(q.percent), NNStyleValue.Num(q.px)))
        return NNStyleValue.Num(if (q.px != 0.0) q.px else q.plain) // a unitless 0 is a length
    }

    /** A translation's length: `length`, except that min()/max()/clamp() comparing a percentage with px (Base UI's
     *  Drawer: `translateY(max(100dvh, 100%))`, the viewport units already px) keep the comparison as the expression
     *  `Lst([Keyword("min" | "max"), operands…])` (clamp(a, b, c) = max(a, min(b, c))), which NNTransform.length
     *  resolves against the box (NNEnvLength.resolve). The Swift twin: NNCSSText.translation. */
    fun translation(t: Token): NNStyleValue? {
        if (t is Token.Function && t.name == "calc" && t.args.size == 1 && t.args[0].size == 1 && t.args[0][0] is Token.Function) return translation(t.args[0][0])
        if (t !is Token.Function || (t.name != "min" && t.name != "max" && t.name != "clamp")) return length(t)
        val parts = t.args.map { a -> if (a.size == 1) translation(a[0]) else length(Token.Function("calc", listOf(a))) }
        fun hasPercent(v: NNStyleValue?): Boolean = v is NNStyleValue.Percent || (v is NNStyleValue.Lst && v.items.any { hasPercent(it) })
        if (!parts.any { hasPercent(it) }) return length(t)
        val v = parts.filterNotNull()
        if (v.size != t.args.size || (t.name == "clamp" && v.size != 3)) return null
        fun kw(s: String) = NNStyleValue.Keyword(s)
        return if (t.name == "clamp") NNStyleValue.Lst(listOf(kw("max"), v[0], NNStyleValue.Lst(listOf(kw("min"), v[1], v[2]))))
        else NNStyleValue.Lst(listOf(kw(t.name)) + v)
    }

    fun angle(t: Token): Double? {
        val q = quantity(t) ?: return null
        return if (q.deg != 0.0) q.deg else q.plain
    }

    /** `N` or `N%` (filter amounts, scale factors). */
    private fun factor(t: Token): Double? {
        val q = quantity(t) ?: return null
        return if (q.percent != 0.0) q.percent / 100 else q.plain
    }

    // MARK: - Colors

    fun color(t: Token, current: NNColor): NNColor? {
        when (t) {
            is Token.Hash -> return NNColor.fromHex(t.text)
            is Token.Ident -> return when (t.name) {
                "transparent" -> NNColor.clear
                "currentcolor" -> current
                else -> namedColors[t.name.lowercase()]
            }
            is Token.Function -> {
                val args = t.args
                if (args.firstOrNull()?.firstOrNull() == Token.Ident("from")) return relative(t.name, args, current)
                when (t.name) {
                    "hsl", "hsla", "hwb", "oklab", "oklch", "lab", "lch" -> {
                        // `hsl(222 47% 11% / .5)`, `hsl(222, 47%, 11%)`, `hwb(270 20% 10%)`, `oklch(62.3% 0.214 259.8)`,
                        // `lab(66.98% -58.27 19.54)`: channels in order, `none` = 0
                        val c = args.flatten().filter { it !is Token.Op }
                        if (c.size < 3) return null
                        fun value(x: Token, percent: Double): Double? = when { // a number, or a percentage of `percent`
                            x is Token.Number && x.unit == "%" -> x.value / 100 * percent
                            x is Token.Number && x.unit == "" -> x.value
                            x == Token.Ident("none") -> 0.0
                            else -> null
                        }
                        val alpha = if (c.size > 3) (value(c[3], 1.0) ?: 1.0).coerceIn(0.0, 1.0) else 1.0
                        if (t.name.startsWith("hsl") || t.name == "hwb") {
                            val h = (if (c[0] == Token.Ident("none")) 0.0 else angle(c[0])) ?: return null
                            val x = value(c[1], 100.0) ?: return null
                            val y = value(c[2], 100.0) ?: return null
                            if (t.name == "hwb") return colorFromHwb(h, x / 100, y / 100, alpha)
                            return colorFromHsl(h, x / 100, y / 100, alpha)
                        }
                        if (t.name == "lab" || t.name == "lch") { // L 0…100; a and b: 100% = 125, chroma: 100% = 150
                            val l = minOf(100.0, maxOf(0.0, value(c[0], 100.0) ?: return null))
                            val x = value(c[1], if (t.name == "lab") 125.0 else 150.0) ?: return null
                            if (t.name == "lab") return colorFromLab(doubleArrayOf(l, x, value(c[2], 125.0) ?: return null), alpha)
                            val h = (if (c[2] == Token.Ident("none")) 0.0 else angle(c[2])) ?: return null
                            val chroma = maxOf(0.0, x)
                            return colorFromLab(doubleArrayOf(l, chroma * StrictMath.cos(h * Math.PI / 180), chroma * StrictMath.sin(h * Math.PI / 180)), alpha)
                        }
                        val l = (value(c[0], 1.0) ?: return null).coerceIn(0.0, 1.0)
                        val x = value(c[1], 0.4) ?: return null
                        if (t.name == "oklab") return colorFromOklab(doubleArrayOf(l, x, value(c[2], 0.4) ?: return null), alpha)
                        val h = (if (c[2] == Token.Ident("none")) 0.0 else angle(c[2])) ?: return null
                        val chroma = maxOf(0.0, x)
                        return colorFromOklab(doubleArrayOf(l, chroma * StrictMath.cos(h * Math.PI / 180), chroma * StrictMath.sin(h * Math.PI / 180)), alpha)
                    }
                    "color" -> {
                        val a = args.firstOrNull() ?: return null
                        val space = (a.firstOrNull() as? Token.Ident)?.name ?: return null
                        val n = a.mapNotNull { if (it is Token.Number) (if (it.unit == "%") it.value / 100 else it.value) else null }
                        if (n.size < 3) return null
                        val alpha = if (n.size > 3) n[3] else 1.0
                        return when (space) {
                            "display-p3", "srgb" -> NNColor(n[0], n[1], n[2], alpha, space == "display-p3")
                            "srgb-linear" -> colorFromLinearSRGB(doubleArrayOf(n[0], n[1], n[2]), alpha)
                            // CSS Color 4 §10.4: linear Display P3 → linear sRGB
                            "display-p3-linear" -> colorFromLinearSRGB(doubleArrayOf(1.2249401 * n[0] - 0.2249404 * n[1],
                                -0.0420569 * n[0] + 1.0420571 * n[1], -0.0196376 * n[0] - 0.0786361 * n[1] + 1.0982735 * n[2]), alpha)
                            "xyz", "xyz-d65" -> colorFromXyzD65(doubleArrayOf(n[0], n[1], n[2]), alpha)
                            "xyz-d50" -> colorFromXyzD50(doubleArrayOf(n[0], n[1], n[2]), alpha)
                            else -> colorFromPredefined(space, doubleArrayOf(n[0], n[1], n[2]), alpha)
                        }
                    }
                    "rgb", "rgba" -> {
                        val n = args.flatten().mapNotNull {
                            if (it is Token.Number) (if (it.unit == "%") it.value / 100 * 255 else it.value)
                            else if (it == Token.Ident("none")) 0.0 else null // a missing channel is 0 (CSS Color 4 §4.4)
                        }
                        if (n.size < 3) return null
                        val alpha = if (n.size > 3) (if (n[3] > 1) n[3] / 255 else n[3]) else 1.0
                        fun channel(v: Double) = Math.min(Math.max(v, 0.0), 255.0) / 255 // clamped (CSS Color 4 §5.1)
                        return NNColor(channel(n[0]), channel(n[1]), channel(n[2]), Math.min(Math.max(alpha, 0.0), 1.0))
                    }
                    "color-mix" -> {
                        fun part(g: List<Token>): Pair<NNColor, Double?>? {
                            var c: NNColor? = null
                            for (x in g) { c = color(x, current); if (c != null) break }
                            if (c == null) return null
                            val p = g.firstNotNullOfOrNull { if (it is Token.Number && it.unit == "%") it.value / 100 else null }
                            return c to p
                        }
                        if (args.size != 3 || args[0].size < 2) return null
                        val space = (args[0][1] as? Token.Ident)?.name ?: return null
                        val m1 = part(args[1]) ?: return null
                        val m2 = part(args[2]) ?: return null
                        val w1 = m1.second ?: (m2.second?.let { 1 - it } ?: 0.5)
                        val w2 = m2.second ?: (1 - w1)
                        val sum = w1 + w2
                        if (!(sum > 0)) return NNColor.clear
                        // `in hsl longer hue`: the hue interpolation method (CSS Color 4 §12.4)
                        val method = if (args[0].size >= 4) (args[0][2] as? Token.Ident)?.name ?: "shorter" else "shorter"
                        var mixed = m1.first.mixed(m2.first, w1 / sum, space, method)
                        if (sum < 1) mixed = mixed.copy(a = mixed.a * sum)
                        return mixed
                    }
                    else -> return null
                }
            }
            else -> return null
        }
    }

    /** A relative color (CSS Color 5 §4): \`hsl(from currentcolor 120 s l)\`, \`oklch(from var(--c) l c h / 50%)\`,
     *  \`color(from x rec2020 r g b)\`: the origin's channels in the function's space replace the channel keywords (in
     *  calc(), min(), max() and clamp() too), then it parses as the absolute color. */
    private fun relative(name: String, args: List<List<Token>>, current: NNColor): NNColor? {
        if (args.size != 1) return null
        var tokens = args[0]
        if (tokens.size < 2) return null
        val origin = color(tokens[1], current) ?: return null
        tokens = tokens.drop(2)
        var space = name
        if (name == "color") {
            space = (tokens.firstOrNull() as? Token.Ident)?.name ?: return null
            tokens = tokens.drop(1)
        }
        val channels = origin.channels(space) ?: return null
        fun substituted(t: Token): Token = when (t) {
            is Token.Ident -> channels[t.name]?.let { Token.Number(it, "") } ?: t
            is Token.Function -> {
                val inner = Token.Function(t.name, t.args.map { g -> g.map { substituted(it) } })
                val q = quantity(inner)
                if (q != null && q.px == 0.0 && q.deg == 0.0 && q.sec == 0.0) {
                    if (q.percent != 0.0) Token.Number(q.percent, "%") else Token.Number(q.plain, "")
                } else inner
            }
            else -> t
        }
        val body = tokens.map { substituted(it) }
        return color(Token.Function(name, listOf(if (name == "color") listOf<Token>(Token.Ident(space)) + body else body)), current)
    }

    /** `light-dark(<light>, <dark>)` (the converter's form of light-dark() and of system colors that differ by scheme;
     *  nested, in any value) replaced by the side the element's used color scheme picks (CSS Color 5 §2). */
    fun lightDark(text: String, dark: Boolean): String {
        if (!text.contains("light-dark(")) return text
        val head = "light-dark("
        val out = StringBuilder()
        var i = 0
        while (i < text.length) {
            if (!text.startsWith(head, i) || (i > 0 && isNameChar(text[i - 1]))) { out.append(text[i]); i++; continue }
            // the arguments: up to the top-level comma, then to the matching parenthesis
            var depth = 0; var j = i + head.length; var comma = -1
            while (j < text.length) {
                val ch = text[j]
                if (ch == '(') depth++ else if (ch == ')') { if (depth == 0) break; depth-- } else if (ch == ',' && depth == 0 && comma < 0) comma = j
                j++
            }
            if (comma < 0 || j >= text.length) { out.append(text[i]); i++; continue }
            val side = if (dark) text.substring(comma + 1, j) else text.substring(i + head.length, comma)
            out.append(lightDark(NNSwift.trimWhitespaces(side), dark))
            i = j + 1
        }
        return out.toString()
    }

    private fun isNameChar(c: Char): Boolean = c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c == '-' || c == '_'

    // MARK: - Composed properties

    private val cache = ConcurrentHashMap<String, NNStyleValue>()
    private const val MAX_CACHED = 4096 // entries per memo (Swift twin: the same)

    /** The typed value of a composed property from its substituted text (memoized). */
    fun value(prop: NNProp, text: String, currentColor: NNColor): NNStyleValue {
        if (prop == NNProp.fill || prop == NNProp.stroke) { // SVG paints other than colors stay as written (NNSVG reads them)
            val t = NNSwift.trimWhitespaces(text)
            if (t == "none" || t.startsWith("url(") || t.startsWith("context-")) return NNStyleValue.Keyword(t)
            if (t.lowercase() == "currentcolor") return NNStyleValue.Keyword("currentColor") // the element's color, not a cached one
        }
        val key = "${prop.rawValue}|$text"
        cache[key]?.let { return it } // a text with currentcolor is never cached
        val usesCurrent = text.contains("currentcolor", ignoreCase = true)
        val v = parse(prop, tokenize(text), currentColor)
        if (!usesCurrent) {
            if (cache.size >= MAX_CACHED) cache.clear() // (texts made per frame, a swipe's `--swipe-amount`: bounded, as Swift)
            cache[key] = v
        }
        return v
    }

    /** A color property's value from its substituted text, null when the text is not one color (`orange red` from
     *  `var(--b,orange)var(--c)`): invalid at computed-value time, the declaration is unset (CSS Variables 1 §3.1). SVG
     *  paints (`fill`, `stroke`) as [value]. */
    fun colorValue(prop: NNProp, text: String, currentColor: NNColor): NNStyleValue? {
        if (prop != NNProp.fill && prop != NNProp.stroke) {
            if (oneColor.size >= MAX_CACHED) oneColor.clear()
            val ok = oneColor.getOrPut(text) { // whether a text is one color does not depend on currentcolor's value
                val groups = tokenize(text)
                groups.size == 1 && groups[0].size == 1 && color(groups[0][0], currentColor) != null
            }
            if (!ok) return null
        }
        return value(prop, text, currentColor)
    }
    private val oneColor = ConcurrentHashMap<String, Boolean>()

    /** Whether a registered custom property's computed text matches its syntax (NNStyleTable.syntax: `color`, `length`):
     *  one token of that type; a light-dark() colour on both sides. Functions count as matching (calc(), colour
     *  functions: the painter evaluates them). Swift twin: NNCSSText.matchesSyntax. */
    fun matchesSyntax(syntax: String, text: String): Boolean = syntaxMatches.also { if (it.size >= MAX_CACHED) it.clear() }.getOrPut("$syntax|$text") {
        if (syntax == "color" && text.contains("light-dark(")) {
            matchesSyntax(syntax, lightDark(text, false)) && matchesSyntax(syntax, lightDark(text, true))
        } else if (syntax == "color" || syntax == "length") {
            val g = tokenize(text)
            if (g.size != 1 || g[0].size != 1) false else when (val t = g[0][0]) {
                is Token.Function -> true
                else -> if (syntax == "color") color(t, NNColor(0.0, 0.0, 0.0)) != null
                    else t is Token.Number && (if (t.unit.isEmpty()) t.value == 0.0 else t.unit.lowercase() !in nonLengthUnits)
            }
        } else true
    }
    private val syntaxMatches = ConcurrentHashMap<String, Boolean>()
    private val nonLengthUnits = setOf("%", "deg", "rad", "grad", "turn", "s", "ms", "hz", "khz", "dpi", "dpcm", "dppx", "x", "fr")

    private val noneGroups = listOf(listOf<Token>(Token.Ident("none")))
    private val autoGroups = listOf(listOf<Token>(Token.Ident("auto")))

    private fun parse(prop: NNProp, groups: List<List<Token>>, current: NNColor): NNStyleValue {
        val none = groups.isEmpty() || groups == noneGroups
        return when (prop) {
            NNProp.boxShadow, NNProp.textShadow -> NNStyleValue.Lst(groups.mapNotNull { shadow(it, current, currentKeyword = prop == NNProp.textShadow) })
            NNProp.filter, NNProp.backdropFilter ->
                if (none) NNStyleValue.Lst(emptyList()) else NNStyleValue.Lst(groups.flatten().mapNotNull { filter(it, current) })
            // a token that is not a function, or a function with a keyword argument (`scale(invalid)`), makes the
            // declaration invalid (CSS Transforms 1 §7): none, so an SVG element's transform attribute applies
            NNProp.transform -> {
                val fns = groups.flatten()
                val invalid = fns.any { t ->
                    if (t is Token.Function && t.name == "perspective" && t.args.flatten() == listOf(Token.Ident("none"))) false
                    else t !is Token.Function || t.args.flatten().any { it is Token.Ident }
                }
                if (none || invalid) NNStyleValue.Lst(emptyList()) else NNStyleValue.Lst(fns.mapNotNull { transformFunction(it) })
            }
            NNProp.translate -> {
                val g = groups.firstOrNull()
                if (none || g == null) NNStyleValue.Keyword("none") else {
                    val v = g.mapNotNull { translation(it) }
                    if (v.size > 2 && v[2] != NNStyleValue.Num(0.0)) NNStyleValue.Lst(v.subList(0, 3)) // a z (CSS Transforms 2 §5.1)
                    else if (v.isEmpty()) NNStyleValue.Keyword("none") else NNStyleValue.Lst(listOf(v[0], if (v.size > 1) v[1] else NNStyleValue.Num(0.0)))
                }
            }
            NNProp.scale -> {
                val g = groups.firstOrNull()
                if (none || g == null) NNStyleValue.Keyword("none") else {
                    val v = g.mapNotNull { factor(it) }
                    if (v.size > 2 && v[2] != 1.0) NNStyleValue.Lst(v.subList(0, 3).map { NNStyleValue.Num(it) }) // a z (CSS Transforms 2 §5.1)
                    else if (v.isEmpty()) NNStyleValue.Keyword("none")
                    else NNStyleValue.Lst(listOf(NNStyleValue.Num(v[0]), NNStyleValue.Num(if (v.size > 1) v[1] else v[0])))
                }
            }
            NNProp.rotate -> {
                val g = if (none) null else groups.firstOrNull()
                val a = g?.mapNotNull { angle(it) }?.lastOrNull()
                if (g == null || a == null) NNStyleValue.Keyword("none") else {
                    // an axis (CSS Transforms 2 §5.1): `x`/`y`/`z` or three numbers before the angle
                    var axis: List<Double> = g.mapNotNull { if (it is Token.Number && it.unit == "") it.value else null }
                    for (t in g) if (t is Token.Ident) axis = when (t.name) { "x" -> listOf(1.0, 0.0, 0.0); "y" -> listOf(0.0, 1.0, 0.0); "z" -> listOf(0.0, 0.0, 1.0); else -> axis }
                    if (axis.size == 4) axis = axis.dropLast(1) // a unitless 0 angle
                    if (axis.size == 3 && (axis[0] != 0.0 || axis[1] != 0.0)) NNStyleValue.Lst((axis + a).map { NNStyleValue.Num(it) })
                    else NNStyleValue.Num(if (axis.size == 3 && axis[2] < 0) -a else a)
                }
            }
            NNProp.backgroundImage, NNProp.maskImage, NNProp.borderImageSource, NNProp.listStyleImage -> backgroundImage(groups, current)
            // `scrollbar-color` through a var(): `auto`, or colours (not drawn: NNComputedStyle.hidesScrollbars)
            NNProp.scrollbarColor -> NNStyleValue.Keyword(if (groups == autoGroups) "auto" else "custom")
            NNProp.scrollSnapType -> {
                // `x mandatory`, `both`, `inline proximity`: axis then strictness (proximity when left out)
                val words = (groups.firstOrNull() ?: emptyList()).mapNotNull { (it as? Token.Ident)?.name?.lowercase() }
                val axis = words.firstOrNull()
                if (axis == null || axis == "none") NNStyleValue.Keyword("none") else {
                    val a = if (axis == "inline") "x" else if (axis == "block") "y" else axis
                    NNStyleValue.Keyword(a + " " + (words.drop(1).firstOrNull() ?: "proximity"))
                }
            }
            else -> if (prop.isColor) {
                groups.firstOrNull()?.firstOrNull()?.let { color(it, current) }?.let { NNStyleValue.Color(it) } ?: NNStyleValue.Keyword("currentColor")
            } else {
                NNStyleValue.Keyword("none")
            }
        }
    }

    private val inset = Token.Ident("inset")

    /** `keepZero`: a drop-shadow() of zero offsets and blur stays (a filter list's function: `drop-shadow(0 0) url(#f)` is no
     *  list of url()s alone); box-shadow drops it. */
    /** `currentKeyword` (text-shadow, inherited): a shadow without a color or in `currentcolor` gets no `color` member,
     *  so it is drawn in each element's own color where it is inherited (CSS Color 4 §6.4: currentcolor inherits as a
     *  keyword; Text Decoration 3 §4: the color defaults to currentcolor). */
    private fun shadow(g: List<Token>, current: NNColor, keepZero: Boolean = false, currentKeyword: Boolean = false): NNStyleValue? {
        val lengths = ArrayList<Double>()
        var shadowColor = current
        var isInset = false
        var isCurrent = true
        for (t in g) {
            if (t == inset) { isInset = true; continue }
            val l = length(t)
            if (l is NNStyleValue.Num) { lengths.add(l.value); continue }
            color(t, current)?.let { shadowColor = it; isCurrent = t == Token.Ident("currentcolor") }
        }
        if (lengths.size < 2) return null
        val blur = if (lengths.size > 2) lengths[2] else 0.0
        val spread = if (lengths.size > 3) lengths[3] else 0.0
        val keyword = currentKeyword && isCurrent
        // Tailwind composes five shadow slots: the unused ones are `0 0 #0000`
        if ((shadowColor.a == 0.0 && !keyword) || (!keepZero && lengths[0] == 0.0 && lengths[1] == 0.0 && blur == 0.0 && spread == 0.0)) return null
        val o = linkedMapOf<String, NNStyleValue>("x" to NNStyleValue.Num(lengths[0]), "y" to NNStyleValue.Num(lengths[1]),
            "blur" to NNStyleValue.Num(blur), "spread" to NNStyleValue.Num(spread))
        if (!keyword) o["color"] = NNStyleValue.Color(shadowColor)
        if (isInset) o["inset"] = NNStyleValue.Keyword("inset")
        return NNStyleValue.Obj(o)
    }

    private fun filter(t: Token, current: NNColor): NNStyleValue? {
        if (t !is Token.Function) return null
        val first = t.args.firstOrNull() ?: emptyList()
        return when (val name = t.name) {
            "blur" -> NNStyleValue.Lst(listOf(NNStyleValue.Keyword("blur"), first.firstOrNull()?.let { length(it) } ?: NNStyleValue.Num(0.0)))
            "url" -> { // an SVG <filter> (dom/NNSVG: on SVG content)
                val u = (first.firstOrNull() as? Token.Str)?.text
                if (u.isNullOrEmpty()) null else NNStyleValue.Lst(listOf(NNStyleValue.Keyword("url"), NNStyleValue.Keyword(u)))
            }
            "hue-rotate" -> NNStyleValue.Lst(listOf(NNStyleValue.Keyword(name), NNStyleValue.Num(first.firstOrNull()?.let { angle(it) } ?: 0.0)))
            "drop-shadow" -> {
                val o = (shadow(first, current, keepZero = true) as? NNStyleValue.Obj)?.members ?: return null
                NNStyleValue.Lst(listOf(NNStyleValue.Keyword(name), o["x"]!!, o["y"]!!, o["blur"]!!, o["color"]!!))
            }
            "brightness", "contrast", "grayscale", "invert", "opacity", "saturate", "sepia" ->
                NNStyleValue.Lst(listOf(NNStyleValue.Keyword(name), NNStyleValue.Num(first.firstOrNull()?.let { factor(it) } ?: 1.0)))
            else -> null
        }
    }

    private fun transformFunction(t: Token): NNStyleValue? {
        if (t !is Token.Function) return null
        val a = t.args.flatten()
        val lengths = a.mapNotNull { translation(it) }
        val angles = a.mapNotNull { angle(it) }
        val factors = a.mapNotNull { factor(it) }
        val zero = NNStyleValue.Num(0.0)
        fun kw(s: String) = NNStyleValue.Keyword(s)
        fun num(d: Double) = NNStyleValue.Num(d)
        return when (t.name) {
            "translate" -> NNStyleValue.Lst(listOf(kw("translate"), lengths.firstOrNull() ?: zero, if (lengths.size > 1) lengths[1] else zero))
            // 3D functions (CSS Transforms 2 §12): kept 2D when they are (a zero z, a z axis), else their own forms
            "translate3d", "translatez" -> {
                val xyz = if (t.name == "translatez") listOf(zero, zero, lengths.firstOrNull() ?: zero)
                    else listOf(lengths.firstOrNull() ?: zero, if (lengths.size > 1) lengths[1] else zero, if (lengths.size > 2) lengths[2] else zero)
                if (xyz[2] == zero) NNStyleValue.Lst(listOf(kw("translate"), xyz[0], xyz[1])) else NNStyleValue.Lst(listOf<NNStyleValue>(kw("translate3d")) + xyz)
            }
            "scalez" -> NNStyleValue.Lst(listOf(kw("scale3d"), num(1.0), num(1.0), num(factors.firstOrNull() ?: 1.0)))
            "rotatex", "rotatey", "rotate3d" -> {
                // the axis as plain numbers, then the angle (rotateX(a) = rotate3d(1, 0, 0, a))
                val q = a.mapNotNull { quantity(it) }
                val deg = q.lastOrNull()?.let { if (it.deg != 0.0) it.deg else it.plain } ?: return null
                val axis = when (t.name) { "rotatex" -> listOf(1.0, 0.0, 0.0); "rotatey" -> listOf(0.0, 1.0, 0.0); else -> q.dropLast(1).map { it.plain } }
                if (axis.size != 3) return null
                if (axis[0] == 0.0 && axis[1] == 0.0) {
                    if (axis[2] == 0.0) null else NNStyleValue.Lst(listOf(kw("rotate"), num(if (axis[2] < 0) -deg else deg)))
                } else NNStyleValue.Lst(listOf<NNStyleValue>(kw("rotate3d")) + (axis + deg).map { num(it) })
            }
            "perspective" -> { // `none` (identity) is 0; a length at least 1px (`perspective(0)`: Transforms 2 §13)
                if (a.contains(Token.Ident("none"))) NNStyleValue.Lst(listOf(kw("perspective"), num(0.0)))
                else {
                    val d = a.mapNotNull { quantity(it) }.firstOrNull() ?: return null
                    NNStyleValue.Lst(listOf(kw("perspective"), num(maxOf(if (d.px != 0.0) d.px else d.plain, 1.0))))
                }
            }
            "matrix3d" -> {
                val n = a.mapNotNull { if (it is Token.Number && it.unit == "") it.value else null }
                if (n.size == 16) NNStyleValue.Lst(listOf<NNStyleValue>(kw("matrix3d")) + n.map { num(it) }) else null
            }
            "translatex" -> NNStyleValue.Lst(listOf(kw("translate"), lengths.firstOrNull() ?: zero, zero))
            "translatey" -> NNStyleValue.Lst(listOf(kw("translate"), zero, lengths.firstOrNull() ?: zero))
            "rotate", "rotatez" -> NNStyleValue.Lst(listOf(kw("rotate"), num(angles.firstOrNull() ?: 0.0)))
            "scale3d" -> if (factors.size > 2 && factors[2] != 1.0) NNStyleValue.Lst(listOf(kw("scale3d"), num(factors[0]), num(factors[1]), num(factors[2]))) else {
                val x = factors.firstOrNull() ?: 1.0
                NNStyleValue.Lst(listOf(kw("scale"), num(x), num(if (factors.size > 1) factors[1] else x)))
            }
            "scale" -> {
                val x = factors.firstOrNull() ?: 1.0
                NNStyleValue.Lst(listOf(kw("scale"), num(x), num(if (factors.size > 1) factors[1] else x)))
            }
            "scalex" -> NNStyleValue.Lst(listOf(kw("scale"), num(factors.firstOrNull() ?: 1.0), num(1.0)))
            "scaley" -> NNStyleValue.Lst(listOf(kw("scale"), num(1.0), num(factors.firstOrNull() ?: 1.0)))
            "skew" -> NNStyleValue.Lst(listOf(kw("skew"), num(angles.firstOrNull() ?: 0.0), num(if (angles.size > 1) angles[1] else 0.0)))
            "skewx" -> NNStyleValue.Lst(listOf(kw("skew"), num(angles.firstOrNull() ?: 0.0), num(0.0)))
            "skewy" -> NNStyleValue.Lst(listOf(kw("skew"), num(0.0), num(angles.firstOrNull() ?: 0.0)))
            "matrix" -> {
                val n = a.mapNotNull { if (it is Token.Number && it.unit == "") it.value else null }
                if (n.size == 6) NNStyleValue.Lst(listOf<NNStyleValue>(kw("matrix")) + n.map { num(it) }) else null
            }
            else -> null
        }
    }

    /** Compositing and Blending 1 §5 (and plus-lighter): `mix-blend-mode` and `background-blend-mode` values. */
    val blendModes: Set<String> = setOf("normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn",
        "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity", "plus-lighter")

    private val inIdent = Token.Ident("in")

    /** `background-image` layers, top first: gradients, `url()` images (`{type: url, url}`) and `none`; "none" when no
     *  layer is an image. */
    fun backgroundImage(groups: List<List<Token>>, current: NNColor): NNStyleValue {
        val layers = groups.map { g -> g.firstOrNull()?.let { image(it, current) } ?: NNStyleValue.Keyword("none") }
        // several layers stay a list even when all are none: their count picks the background color's clip (NNPaint)
        return if (layers.size > 1 || layers.any { it != NNStyleValue.Keyword("none") }) NNStyleValue.Lst(layers) else NNStyleValue.Keyword("none")
    }

    private fun image(t: Token, current: NNColor): NNStyleValue? {
        if (t is Token.Function && t.name == "url") {
            val url = (t.args.firstOrNull()?.firstOrNull() as? Token.Str)?.text
            if (!url.isNullOrEmpty()) return NNStyleValue.Obj(linkedMapOf("type" to NNStyleValue.Keyword("url"), "url" to NNStyleValue.Keyword(url)))
        }
        return gradient(t, current)
    }

    private fun gradient(t: Token, current: NNColor): NNStyleValue? {
        if (t !is Token.Function) return null
        val name = t.name
        if (!name.endsWith("linear-gradient") && !name.endsWith("radial-gradient") && !name.endsWith("conic-gradient")) return null
        val conic = name.contains("conic")
        var args = t.args
        val o = linkedMapOf<String, NNStyleValue>(
            "type" to NNStyleValue.Keyword(if (name.contains("linear")) "linear" else if (conic) "conic" else "radial"),
            "space" to NNStyleValue.Keyword("srgb"))
        // repeating-*: the stops repeat along the gradient line (NNGradient)
        if (name.startsWith("repeating-")) o["repeating"] = NNStyleValue.Keyword("true")
        var method = false
        // a leading group without a color is the gradient line / shape plus the interpolation space
        val head = args.firstOrNull()
        if (head != null && head.none { color(it, current) != null }) {
            args = args.drop(1)
            val words = ArrayList<String>()
            val size = ArrayList<NNStyleValue>()
            var at: ArrayList<Token>? = null
            for ((i, tok) in head.withIndex()) {
                if (at != null) { at.add(tok); continue }
                when {
                    tok == inIdent -> {}
                    tok == atIdent -> at = ArrayList()
                    tok is Token.Ident && i > 0 && head[i - 1] == inIdent -> { o["space"] = NNStyleValue.Keyword(tok.name); method = true }
                    // a polar space's hue interpolation method (CSS Color 4 §12.4): `in oklch longer hue`
                    method && tok is Token.Ident && tok.name in HUE_METHODS && i + 1 < head.size && (head[i + 1] as? Token.Ident)?.name == "hue" ->
                        o["hue"] = NNStyleValue.Keyword(tok.name)
                    method && tok is Token.Ident && tok.name == "hue" && i > 0 && (head[i - 1] as? Token.Ident)?.name in HUE_METHODS -> {}
                    tok is Token.Ident -> words.add(tok.name)
                    tok is Token.Number && tok.unit in setOf("deg", "rad", "turn", "grad") -> o["angle"] = NNStyleValue.Num(angle(tok) ?: 0.0)
                    // a computed angle: shadcn-v4's shimmer `calc(90deg + var(--shimmer-angle))`
                    tok is Token.Function && tok.name in setOf("calc", "min", "max", "clamp") && (quantity(tok)?.deg ?: 0.0) != 0.0 ->
                        o["angle"] = NNStyleValue.Num(quantity(tok)!!.deg)
                    else -> sumLength(tok)?.let { size.add(it) } // a radial size: `40px`, `900px 500px`, `50% 30%`
                }
            }
            val to = words.indexOf("to")
            if (to >= 0) o["to"] = NNStyleValue.Keyword(words.subList(to + 1, words.size).joinToString(" "))
            // radial: shape, extent keyword or explicit size, center (`at <x> <y>`)
            if (words.contains("circle") || (size.size == 1 && !words.contains("ellipse"))) o["shape"] = NNStyleValue.Keyword("circle")
            words.firstOrNull { it in EXTENTS }?.let { o["extent"] = NNStyleValue.Keyword(it) }
            if (size.isNotEmpty()) o["size"] = NNStyleValue.Lst(size)
            at?.let { o["at"] = position(it) }
        }
        val stops = ArrayList<NNStyleValue>()
        for (g in args) {
            var c: NNColor? = null
            for (x in g) {
                c = color(x, current) ?: continue
                // no method: Oklab once a stop is not a legacy sRGB color (CSS Images 4 §3.5, CSS Color 4 §12.1; the
                // converter writes `in oklab` where its authored stops were, as their text here is hex)
                if (!method && x is Token.Function && x.name in NON_LEGACY_COLORS) o["space"] = NNStyleValue.Keyword("oklab")
                break
            }
            if (c == null) continue // hints are ignored
            // `calc(100% - 12px)` stays a sum: NNGradient resolves it on the line; conic positions are degrees or %
            val positions = if (conic) g.mapNotNull { x ->
                val q = quantity(x) ?: return@mapNotNull null
                if (q.percent != 0.0) NNStyleValue.Percent(q.percent) else NNStyleValue.Num(if (q.deg != 0.0) q.deg else q.plain)
            } else g.mapNotNull { sumLength(it) }
            if (positions.isEmpty()) stops.add(NNStyleValue.Lst(listOf(NNStyleValue.Color(c), NNStyleValue.Keyword("auto"))))
            for (p in positions) stops.add(NNStyleValue.Lst(listOf(NNStyleValue.Color(c), p))) // two positions = two stops
        }
        if (stops.isEmpty()) return null
        o["stops"] = NNStyleValue.Lst(stops)
        return NNStyleValue.Obj(o)
    }

    private val NON_LEGACY_COLORS = setOf("lab", "lch", "oklab", "oklch", "color", "color-mix")
    private val HUE_METHODS = setOf("shorter", "longer", "increasing", "decreasing")
    private val atIdent = Token.Ident("at")
    private val EXTENTS = setOf("closest-side", "closest-corner", "farthest-side", "farthest-corner")
    private val POSITION_KEYWORDS = mapOf("left" to (0 to 0.0), "right" to (0 to 100.0), "top" to (1 to 0.0), "bottom" to (1 to 100.0), "center" to (-1 to 50.0))

    /** A `<position>` of one or two keywords or lengths (`top`, `right top`, `5% 15%`, `calc(100% - 10px) 80%`) as
     *  [x, y]: percentages, px or %+px sums. */
    fun position(tokens: List<Token>): NNStyleValue {
        val xy = arrayOfNulls<NNStyleValue>(2)
        val free = ArrayList<NNStyleValue>()
        for (t in tokens.take(2)) {
            val k = (t as? Token.Ident)?.let { POSITION_KEYWORDS[it.name] }
            if (k != null) {
                if (k.first >= 0) xy[k.first] = NNStyleValue.Percent(k.second) else free.add(NNStyleValue.Percent(50.0))
            } else sumLength(t)?.let { free.add(it) }
        }
        // lengths and `center` fill the axes the keywords left, x first
        for (v in free) { if (xy[0] == null) xy[0] = v else if (xy[1] == null) xy[1] = v }
        return NNStyleValue.Lst(listOf(xy[0] ?: NNStyleValue.Percent(50.0), xy[1] ?: NNStyleValue.Percent(50.0)))
    }

    // MARK: - Plain properties and animations from runtime templates

    /** The value of a non-composed property from its substituted template text (a declaration the converter left to
     *  the runtime because it reads vars only the element knows: `transform-origin: var(--transform-origin)`,
     *  `max-height: var(--available-height)`, `transition-duration: calc(var(--drawer-swipe-strength) * .4s)`).
     *  null: invalid (the property is unset). Memoized. */
    /** A runtime template's substituted text for an inset, size or margin holding anchor() / anchor-size() (a `var()` in
     *  the value made it `{"${'$'}css": …}`), as the converter writes anchor values (styles/anchor.ts anchorText): typed
     *  `attr(name type(…))` as `attr(name)`, white space collapsed; the anchor pass evaluates it (dom/NNAnchors). Null for
     *  any other property or text. */
    fun anchorTemplate(prop: NNProp, text: String): String? {
        if (!text.contains("anchor(") && !text.contains("anchor-size(") || prop !in anchorProps) return null
        return NNSwift.trimWhitespaces(text).replace(TYPED_ATTR, "attr(${'$'}1)")
            .replace(SPACES, " ").replace(OPEN_SPACE, "(").replace(SPACE_CLOSE, ")")
    }
    private val anchorProps by lazy { setOf(NNProp.top, NNProp.right, NNProp.bottom, NNProp.left, NNProp.marginTop, NNProp.marginRight, NNProp.marginBottom,
        NNProp.marginLeft, NNProp.width, NNProp.height, NNProp.minWidth, NNProp.minHeight, NNProp.maxWidth, NNProp.maxHeight) } // (lazy: NNProp's init reads NNCSSText)
    private val TYPED_ATTR = Regex("""\battr\(\s*([^\s(),]+)[^()]*(?:\([^()]*\)[^()]*)*\)""")
    private val SPACES = Regex("""\s+""")
    private val OPEN_SPACE = Regex("""\(\s+""")
    private val SPACE_CLOSE = Regex("""\s+\)""")

    fun plain(prop: NNProp, text: String): NNStyleValue? {
        anchorTemplate(prop, text)?.let { return NNStyleValue.Keyword(it) } // (placed after layout: dom/NNAnchors)
        val key = "p${prop.rawValue}|$text"
        cache[key]?.let { return it }
        val v = parsePlain(prop, text)
        if (v != null) cache[key] = v
        return v
    }

    /** A flex-basis as typed from `text`: null for a literal below 0 (`-50px`: invalid, Flexbox §7.2; the declaration is
     *  dropped); a math function's is clamped at 0 (CSS Values 4 §10.12). iOS's twin. */
    fun flexBasis(v: NNStyleValue, text: String): NNStyleValue? {
        val n = when (v) {
            is NNStyleValue.Num -> v.value
            is NNStyleValue.Percent -> v.value
            is NNStyleValue.Em -> v.value
            is NNStyleValue.Rem -> v.value
            is NNStyleValue.Viewport -> v.value
            else -> return v
        }
        if (!(n < 0)) return v
        if (!text.contains("(")) return null
        return if (v is NNStyleValue.Percent) NNStyleValue.Percent(0.0) else NNStyleValue.Num(0.0)
    }

    private fun parsePlain(prop: NNProp, text: String): NNStyleValue? =
        if (prop != NNProp.flexBasis) parseValue(prop, text) else parseValue(prop, text)?.let { flexBasis(it, text) }

    private fun parseValue(prop: NNProp, text: String): NNStyleValue? {
        val trimmed = NNSwift.trimWhitespaces(text)
        if (trimmed.isEmpty()) return null
        val groups = tokenize(trimmed)
        val first = groups.firstOrNull()
        if (first == null || first.isEmpty()) return null
        when (prop) {
            NNProp.transformOrigin, NNProp.perspectiveOrigin -> {
                // keywords and lengths; one value centers the other axis; `calc(100% + 4px)` (Base UI's side origin)
                // keeps both parts: NNTransform.length adds them; a transform-origin's third value is its z (a length)
                // (an axis named twice is invalid, `left left`, unless the first was a `center`: `center left`)
                var x: NNStyleValue? = null
                var y: NNStyleValue? = null
                var z: NNStyleValue? = null
                var xCenter = false
                fun horizontal(v: NNStyleValue): Boolean {
                    if (x != null) { if (!xCenter || y != null) return false; y = NNStyleValue.Percent(50.0) }
                    x = v; xCenter = false
                    return true
                }
                for (t in first) {
                    when ((t as? Token.Ident)?.name) {
                        "left" -> if (!horizontal(NNStyleValue.Percent(0.0))) return null
                        "right" -> if (!horizontal(NNStyleValue.Percent(100.0))) return null
                        "top" -> { if (y != null) return null; y = NNStyleValue.Percent(0.0) }
                        "bottom" -> { if (y != null) return null; y = NNStyleValue.Percent(100.0) }
                        "center" -> if (x == null) { x = NNStyleValue.Percent(50.0); xCenter = true } else if (y == null) y = NNStyleValue.Percent(50.0) else return null
                        else -> {
                            val l = sumLength(t) ?: return null
                            // a length never follows a lone vertical keyword (`top 100%` is invalid: Transforms 1 §6)
                            if (x == null) { if (y != null) return null; x = l } else if (y == null) y = l else if (prop == NNProp.transformOrigin && l is NNStyleValue.Num) z = l else return null
                        }
                    }
                }
                if (z != null && z != NNStyleValue.Num(0.0)) return NNStyleValue.Lst(listOf(x ?: NNStyleValue.Percent(50.0), y ?: NNStyleValue.Percent(50.0), z))
                return NNStyleValue.Lst(listOf(x ?: NNStyleValue.Percent(50.0), y ?: NNStyleValue.Percent(50.0)))
            }
            NNProp.opacity -> {
                val q = quantity(first[0]) ?: return null
                val n = if (q.percent != 0.0) q.percent / 100 else q.plain
                return NNStyleValue.Num(minOf(maxOf(n, 0.0), 1.0))
            }
            NNProp.transitionDuration, NNProp.transitionDelay, NNProp.transitionTimingFunction -> {
                // one value per comma-separated transition: a list when they differ (matched to transition-property by index)
                val items = groups.mapNotNull { g ->
                    val t = g.firstOrNull() ?: return@mapNotNull null
                    if (prop == NNProp.transitionTimingFunction) timingFunction(t) else quantity(t)?.let { NNStyleValue.Num(it.sec) }
                }
                if (items.size != groups.size || items.isEmpty()) return null
                return if (items.all { it == items[0] }) items[0] else NNStyleValue.Lst(items)
            }
            NNProp.touchAction -> { // Tailwind's `var(--tw-pan-x,) var(--tw-pan-y,) var(--tw-pinch-zoom,)`: the keywords left, as written
                val words = first.mapNotNull { (it as? Token.Ident)?.name?.lowercase() }
                return if (groups.size == 1 && words.size == first.size) NNStyleValue.Keyword(words.joinToString(" ")) else null
            }
            NNProp.transitionBehavior -> { // `normal` | `allow-discrete` per transition: one keyword, or a list when they differ
                val items = groups.mapNotNull { g ->
                    (g.singleOrNull() as? Token.Ident)?.name?.lowercase()?.takeIf { it == "normal" || it == "allow-discrete" }?.let { NNStyleValue.Keyword(it) }
                }
                if (items.size != groups.size || items.isEmpty()) return null
                return if (items.all { it == items[0] }) items[0] else NNStyleValue.Lst(items)
            }
            NNProp.transitionProperty -> return NNStyleValue.Lst(groups.mapNotNull { g ->
                (g.firstOrNull() as? Token.Ident)?.let { NNStyleValue.Keyword(camel(it.name)) }
            })
            NNProp.aspectRatio -> { // `16 / 9`, `1.5`, `auto`; `auto 16 / 9` (either order) as the converter's `[auto, r]` (NNAutoRatio)
                val auto = first.any { it is Token.Ident && it.name == "auto" }
                val ratio = first.filter { !(it is Token.Ident && it.name == "auto") }
                if (auto && ratio.isEmpty()) return NNStyleValue.Keyword("auto")
                if (ratio[0] !is Token.Number) return if (auto) null else keyword(first[0])
                val q = evaluate(ratio) ?: return if (auto) null else keyword(first[0])
                if (!(q.plain > 0) || q.plain.isInfinite()) return NNStyleValue.Keyword("auto") // degenerate (`1 / 0`): auto
                return if (auto) NNStyleValue.Lst(listOf(NNStyleValue.Keyword("auto"), NNStyleValue.Num(q.plain))) else NNStyleValue.Num(q.plain)
            }
            NNProp.gridTemplateColumns, NNProp.gridTemplateRows -> {
                val only = first.singleOrNull()
                if (only is Token.Ident && (only.name == "none" || only.name == "subgrid")) {
                    return if (only.name == "none") NNStyleValue.Lst(emptyList()) else NNStyleValue.Keyword(only.name)
                }
                return gridTracks(tokenize(namedLines(trimmed)).firstOrNull() ?: emptyList())?.let { NNStyleValue.Lst(it) }
            }
            NNProp.gridAutoColumns, NNProp.gridAutoRows -> {
                if (first == listOf(Token.Ident("auto"))) return NNStyleValue.Lst(emptyList()) // the initial value, as the converter leaves it
                if (first.any { it is Token.Function && it.name == "repeat" }) return null // <track-size>+ (Chrome)
                return gridTracks(first)?.let { NNStyleValue.Lst(it) }
            }
            NNProp.outlineWidth, NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth -> { // <line-width> keywords
                val only = first[0]
                if (first.size == 1 && only is Token.Ident) mapOf("thin" to 1.0, "medium" to 3.0, "thick" to 5.0)[only.name]?.let { return NNStyleValue.Num(it) }
                return if (first.size == 1) sumLength(first[0]) else null
            }
            NNProp.textIndent -> return if (first.size == 1) sumLength(first[0]) else null // a calc() of one kind folded; a %/px sum keeps both parts
            NNProp.fontStyle -> { // `oblique <angle>` is oblique (the angle is not drawn: the converter's)
                if (first[0] == Token.Ident("oblique")) return NNStyleValue.Keyword("oblique")
                return if (first.size == 1) keyword(first[0]) else null
            }
            NNProp.quotes -> { // pairs of strings, as written (the table's: NNStyleValue.decode); `auto` | `none`
                val only = first[0]
                if (first.size == 1 && only is Token.Ident) return NNStyleValue.Keyword(only.name)
                val strings = first.mapNotNull { (it as? Token.Str)?.text }
                if (strings.size != first.size || strings.isEmpty() || strings.size % 2 != 0) return null
                return NNStyleValue.Lst(strings.map { NNStyleValue.Keyword(it) })
            }
            NNProp.gridColumnStart, NNProp.gridColumnEnd, NNProp.gridRowStart, NNProp.gridRowEnd -> return gridLine(trimmed)
            NNProp.gridTemplateAreas -> {
                if (first == listOf(Token.Ident("none"))) return NNStyleValue.Lst(emptyList())
                return gridAreas(first)?.let { NNStyleValue.Lst(it) }
            }
            NNProp.alignItems, NNProp.alignContent, NNProp.alignSelf, NNProp.justifyContent, NNProp.justifyItems, NNProp.justifySelf -> {
                // as the converter types them: start/end → flex-start/flex-end, a content distribution's normal → stretch (the
                // items' and selves' `normal` kept: a grid's replaced items start under it), `first baseline` → baseline;
                // flow-start/flow-end (the start and end of the flex flow, reversed directions included: Chrome 157) → flex-start/flex-end
                val k = first.firstNotNullOfOrNull { t -> (t as? Token.Ident)?.name?.takeIf { it != "safe" && it != "unsafe" && it != "first" && it != "last" } }
                    ?: return null
                // `last baseline`: its fallback alignment, safe end (CSS Align 3 §4.2), as the converter types it
                if (k == "baseline" && first.contains(Token.Ident("last"))) return NNStyleValue.Keyword("flex-end")
                val v = if ((k == "start" || k == "end") && prop == NNProp.justifyContent) k // the writing mode's (NNYoga.flexJustify)
                else when (k) {
                    "start", "self-start", "flow-start" -> "flex-start"
                    "end", "self-end", "flow-end" -> "flex-end"
                    "normal" -> if (prop == NNProp.alignContent || prop == NNProp.justifyContent) "stretch" else k
                    else -> k
                }
                // `safe center` / `safe flex-end` as the converter keeps them (NNYoga.apply's S_SAFE_ALIGN); a safe start is start
                return NNStyleValue.Keyword(if (first.contains(Token.Ident("safe")) && v != "flex-start" && v != "start") "safe $v" else v)
            }
            NNProp.fontSize -> {
                val only = first.singleOrNull()
                if (only is Token.Ident) {
                    if (only.name == "larger") return NNStyleValue.Em(1.2)
                    if (only.name == "smaller") return NNStyleValue.Em(0.8333)
                    absoluteFontSizes[only.name]?.let { return NNStyleValue.Num(it) }
                    return NNStyleValue.Keyword(only.name)
                }
                // calc()/min()/max()/clamp() with font-relative units (Radix Themes' `calc(var(--scale) * 1em)`): computed in
                // the parent's font by the resolver's font-size step (NNEnvLength), as a converter-left one
                if (only is Token.Function && only.name in listOf("calc", "min", "max", "clamp") && NNEnvLength.hasRelativeLength(trimmed)) {
                    return NNStyleValue.Keyword(trimmed)
                }
                return length(first[0])?.let { pxPart(it) }
            }
            NNProp.borderTopStyle, NNProp.borderRightStyle, NNProp.borderBottomStyle, NNProp.borderLeftStyle -> return keyword(first[0])
            NNProp.animationName, NNProp.animationDuration, NNProp.animationDelay, NNProp.animationTimingFunction, NNProp.animationIterationCount,
            NNProp.animationDirection, NNProp.animationFillMode, NNProp.animationPlayState -> {
                // one entry per comma-separated animation, as the table's lists
                val items = groups.mapNotNull { g ->
                    val t = g.firstOrNull() ?: return@mapNotNull null
                    when (prop) {
                        NNProp.animationDuration, NNProp.animationDelay -> quantity(t)?.let { NNStyleValue.Num(it.sec) }
                        NNProp.animationTimingFunction -> timingFunction(t)
                        NNProp.animationIterationCount -> if (t is Token.Number && t.unit == "") NNStyleValue.Num(t.value) else keyword(t)
                        else -> if (t is Token.Str) NNStyleValue.Keyword(t.text)
                            else if (prop == NNProp.animationName && t is Token.Ident) NNStyleValue.Keyword(asWritten(t.name, trimmed)) // names keep their case
                            else keyword(t)
                    }
                }
                return if (items.size == groups.size) NNStyleValue.Lst(items) else null
            }
            NNProp.animationTimeline, NNProp.animationRangeStart, NNProp.animationRangeEnd -> {
                // scroll-driven animations, one entry per animation (dom/NNAnimations' scroll timelines; the converter's)
                val items = groups.mapNotNull { g ->
                    if (prop != NNProp.animationTimeline) return@mapNotNull rangeEdge(g, prop == NNProp.animationRangeEnd)
                    if (g.size != 1) return@mapNotNull null
                    val t = g[0]
                    if (t is Token.Ident && (t.name == "auto" || t.name == "none" || t.name.startsWith("--")))
                        return@mapNotNull NNStyleValue.Keyword(if (t.name.startsWith("--")) asWritten(t.name, trimmed) else t.name)
                    if (t is Token.Function && t.name == "view" && t.args.size <= 1) { // `view(<axis> <inset>{1,2})`
                        var axis = "block"
                        val insets = ArrayList<NNStyleValue>()
                        for (a in t.args.firstOrNull() ?: emptyList()) {
                            if (a is Token.Ident && a.name in listOf("block", "inline", "x", "y")) axis = a.name
                            else insets.add(inset(a) ?: return@mapNotNull null)
                        }
                        if (insets.size > 2) return@mapNotNull null
                        val first = insets.firstOrNull() ?: NNStyleValue.Keyword("auto")
                        return@mapNotNull NNStyleValue.Lst(listOf(NNStyleValue.Keyword("view"), NNStyleValue.Keyword(axis), first, insets.getOrNull(1) ?: first))
                    }
                    if (t !is Token.Function || t.name != "scroll" || t.args.size > 1 || (t.args.firstOrNull()?.size ?: 0) > 2) return@mapNotNull null
                    var scroller = "nearest"
                    var axis = "block"
                    for (a in t.args.firstOrNull() ?: emptyList()) {
                        val k = (a as? Token.Ident)?.name ?: return@mapNotNull null
                        if (k in listOf("nearest", "root", "self")) scroller = k else if (k in listOf("block", "inline", "x", "y")) axis = k else return@mapNotNull null
                    }
                    NNStyleValue.Lst(listOf(NNStyleValue.Keyword("scroll"), NNStyleValue.Keyword(scroller), NNStyleValue.Keyword(axis)))
                }
                return if (items.size == groups.size) NNStyleValue.Lst(items) else null
            }
            NNProp.scrollTimelineName, NNProp.scrollTimelineAxis, NNProp.viewTimelineName, NNProp.viewTimelineAxis -> {
                val k = (first.singleOrNull() as? Token.Ident)?.name ?: return null
                if (prop == NNProp.scrollTimelineName || prop == NNProp.viewTimelineName) return if (k == "none" || k.startsWith("--")) NNStyleValue.Keyword(asWritten(k, trimmed)) else null
                return if (k in listOf("block", "inline", "x", "y")) NNStyleValue.Keyword(k) else null
            }
            NNProp.viewTimelineInset -> { // `auto | <length-percentage>`, once or twice (start, end)
                val v = first.mapNotNull { inset(it) }
                if (groups.size != 1 || v.size != first.size || v.size !in 1..2) return null
                return NNStyleValue.Lst(listOf(v[0], v.getOrNull(1) ?: v[0]))
            }
            NNProp.timelineScope -> { // `none`, `all` or a list of dashed idents (Scroll-driven Animations 1 §4.2)
                val k = (first.singleOrNull() as? Token.Ident)?.name
                if (groups.size == 1 && (k == "none" || k == "all")) return NNStyleValue.Keyword(k!!)
                val names = groups.mapNotNull { g -> (g.singleOrNull() as? Token.Ident)?.name?.takeIf { it.startsWith("--") }?.let { NNStyleValue.Keyword(asWritten(it, trimmed)) } }
                return if (names.size == groups.size) NNStyleValue.Lst(names) else null
            }
            NNProp.zIndex, NNProp.flexGrow, NNProp.flexShrink, NNProp.fontWeight, NNProp.order -> {
                val q = quantity(first[0]) ?: return keyword(first[0])
                if (first[0] is Token.Number) { // a literal (a math function clamps and rounds instead, CSS Values 4 §10.9, §10.12)
                    if ((prop == NNProp.flexGrow || prop == NNProp.flexShrink) && q.plain < 0) return null // invalid (Flexbox §7.3)
                    // an <integer> has digits and a sign only (`1.5`, `1e1`, `5px` are invalid, CSS Values 4 §5.2)
                    if ((prop == NNProp.zIndex || prop == NNProp.order) && !trimmed.all { it in '0'..'9' || it == '+' || it == '-' }) return null
                }
                if (prop == NNProp.flexGrow || prop == NNProp.flexShrink) return NNStyleValue.Num(maxOf(0.0, q.plain))
                // an <integer> calc() rounds to the nearest integer, halves up (CSS Values 4 §10.9)
                return NNStyleValue.Num(if (prop == NNProp.zIndex || prop == NNProp.order) kotlin.math.floor(q.plain + 0.5) else q.plain)
            }
            NNProp.tabSize -> { // a count of spaces (a multiplier) or a non-negative length
                val only = first[0]
                val q = (if (first.size == 1) quantity(only) else null) ?: return keyword(first[0])
                if (only is Token.Number && only.unit == "") return if (q.plain >= 0) NNStyleValue.Multiplier(q.plain) else null
                return if (q.px >= 0 && q.percent == 0.0) NNStyleValue.Num(q.px) else null
            }
            NNProp.lineHeight -> {
                // a unitless line height is a multiplier (Tailwind 4's `var(--tw-leading, calc(1.25 / 0.875))`)
                val only = first[0]
                val q = (if (first.size == 1) quantity(only) else null) ?: return keyword(first[0])
                if (q.px == 0.0 && q.percent == 0.0 && only is Token.Number && only.unit == "em") return NNStyleValue.Em(q.plain)
                return if (q.percent != 0.0) NNStyleValue.Percent(q.percent) else if (q.px != 0.0) NNStyleValue.Num(q.px) else NNStyleValue.Multiplier(q.plain)
            }
            NNProp.content -> return content(groups)
            // a <position> (CSS Images 3 §5.5): background-position's, without its 3-value form
            NNProp.objectPosition -> return if (first.size == 3 || first.size > 4) null else backgroundPosition(first)
            NNProp.backgroundSize, NNProp.backgroundPosition, NNProp.backgroundRepeat, NNProp.backgroundClip, NNProp.backgroundOrigin,
            NNProp.maskSize, NNProp.maskPosition, NNProp.maskRepeat, NNProp.maskOrigin, NNProp.maskClip, NNProp.backgroundAttachment ->
                return backgroundLayers(prop, groups)
            // a counter style name, or a string marker JSON-quoted as the converter writes it (`var(--marker)`)
            NNProp.listStyleType -> {
                if (first.size != 1) return null
                val only = first[0]
                return when (only) { is Token.Str -> NNStyleValue.Keyword(jsonQuoted(only.text)); is Token.Ident -> NNStyleValue.Keyword(only.name); else -> null }
            }
            // dash lengths as written ("6 5"), split by NNSVG against the viewport; `url(#id)`; keywords
            NNProp.strokeDasharray, NNProp.clipPath, NNProp.mask, NNProp.markerStart, NNProp.markerMid, NNProp.markerEnd,
            NNProp.paintOrder -> return NNStyleValue.Keyword(trimmed)
            else -> {
                val only = first[0]
                if (first.size == 1 && only is Token.Ident) return NNStyleValue.Keyword(only.name)
                if (first.size == 1 && only is Token.Number) {
                    val v = only.value
                    return when (only.unit) {
                        "px", "" -> NNStyleValue.Num(v)
                        "%" -> NNStyleValue.Percent(v)
                        "rem" -> NNStyleValue.Rem(v)
                        in ABSOLUTE_UNITS -> NNStyleValue.Num(v * ABSOLUTE_UNITS.getValue(only.unit))
                        "em" -> NNStyleValue.Em(v)
                        "vh", "dvh", "svh", "lvh" -> NNStyleValue.Viewport(v, true)
                        "vw", "dvw", "svw", "lvw" -> NNStyleValue.Viewport(v, false)
                        else -> null
                    }
                }
                // calc()/min()/max()/clamp() with font-relative units (a template's em custom property: shadcn/typeset's
                // `calc(var(--typeset-flow) * 1.4)` with `--typeset-flow: 1.25em`): `quantity` has no font, so the runtime
                // length step computes it in the element's font (NNEnvLength), as a converter-left `calc(2ch + 4px)`
                if (first.size == 1 && only is Token.Function && only.name in listOf("calc", "min", "max", "clamp") &&
                    NNEnvLength.hasRelativeLength(trimmed)) return NNStyleValue.Keyword(trimmed)
                // `calc-size(auto, size)` (CSS Values 5 §7) lays out as its basis keyword; keyframes keep it interpolable
                // (NNLayoutAnimations)
                if (first.size == 1 && only is Token.Function && only.name == "calc-size" && NNProp.boxLengths.contains(prop) && only.args.size == 2) {
                    val k = (only.args[0].firstOrNull() as? Token.Ident)?.name
                    if (k != null && k in listOf("auto", "fit-content", "min-content", "max-content") && only.args[1] == listOf(Token.Ident("size"))) return NNStyleValue.Keyword(k)
                }
                // Keep min/max/clamp operands after var() substitution until layout knows the percentage basis.
                if (NNProp.boxLengths.contains(prop)) return translation(first[0])
                // a %/px sum: Yoga lengths keep both parts (NNYoga resolves them against the containing block), and
                // vertical-align's (of the line height: NNLineBox.align); elsewhere, where no box size is known, its px part
                return length(first[0])?.let { if (NNProp.percentLengths.contains(prop) || prop == NNProp.verticalAlign) it else pxPart(it) }
            }
        }
    }

    /** `content` from template text (Tailwind's `content: var(--tw-content)`), in the converter's shapes (props.ts
     *  contentValue): `none`/`normal`, one string JSON-quoted, or a list of parts (strings, `[attr, name]`,
     *  `[counter, name, style]`, `[counters, name, separator, style]`, open-/close-quote). null: invalid. */
    fun content(groups: List<List<Token>>): NNStyleValue? {
        val tokens = groups.singleOrNull() ?: return null
        if (tokens.isEmpty()) return null
        val only = tokens.singleOrNull()
        if (only is Token.Ident && (only.name == "none" || only.name == "normal")) return NNStyleValue.Keyword(only.name)
        val parts = ArrayList<NNStyleValue>()
        fun result(): NNStyleValue {
            val p0 = parts.singleOrNull()
            return if (p0 is NNStyleValue.Keyword && p0.value.startsWith("\"")) p0 else NNStyleValue.Lst(parts)
        }
        for (t in tokens) {
            when {
                t is Token.Str -> parts.add(NNStyleValue.Keyword(jsonQuoted(t.text)))
                t is Token.Op && t.op == '/' -> return if (parts.isEmpty()) null else result()
                t is Token.Ident && t.name in setOf("open-quote", "close-quote", "no-open-quote", "no-close-quote") -> parts.add(NNStyleValue.Keyword(t.name))
                t is Token.Function && t.name == "url" -> { // an image (props.ts contentValue)
                    val u = t.args.firstOrNull()?.firstOrNull() as? Token.Str ?: return null
                    parts.add(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("url"), NNStyleValue.Keyword(u.text))))
                }
                t is Token.Function && (t.name == "image-set" || t.name == "-webkit-image-set") -> {
                    val u = t.args.firstNotNullOfOrNull { g ->
                        when (val x = g.firstOrNull()) {
                            is Token.Str -> x.text
                            is Token.Function -> if (x.name == "url") (x.args.firstOrNull()?.firstOrNull() as? Token.Str)?.text else null
                            else -> null
                        }
                    } ?: return null
                    parts.add(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("url"), NNStyleValue.Keyword(u))))
                }
                t is Token.Function && (t.name == "attr" || t.name == "counter" || t.name == "counters") -> {
                    val words = t.args.mapNotNull { g -> when (val x = g.firstOrNull()) { is Token.Ident -> x.name; is Token.Str -> x.text; else -> null } }
                    fun kw(s: String) = NNStyleValue.Keyword(s)
                    when {
                        // `attr(name, "fallback")`: an untyped attr()'s fallback string, JSON-quoted (props.ts contentValue)
                        t.name == "attr" && words.isNotEmpty() -> {
                            val fb = (t.args.getOrNull(1)?.singleOrNull() as? Token.Str)?.text
                            parts.add(NNStyleValue.Lst(if (t.args.size == 2 && t.args[0].size == 1 && fb != null) listOf(kw("attr"), kw(words[0]), kw(jsonQuoted(fb))) else listOf(kw("attr"), kw(words[0]))))
                        }
                        t.name == "counter" && words.isNotEmpty() ->
                            parts.add(NNStyleValue.Lst(listOf(kw("counter"), kw(words[0]), kw(if (words.size > 1) words[1] else "decimal"))))
                        t.name == "counters" && words.size >= 2 ->
                            parts.add(NNStyleValue.Lst(listOf(kw("counters"), kw(words[0]), kw(jsonQuoted(words[1])), kw(if (words.size > 2) words[2] else "decimal"))))
                        else -> return null
                    }
                }
                else -> return null
            }
        }
        return result()
    }

    /** Font sizes of the absolute keywords (CSS Fonts 4 §2.5, as the converter's table). */
    private val absoluteFontSizes = mapOf("xx-small" to 9.0, "x-small" to 10.0, "small" to 13.0, "medium" to 16.0, "large" to 18.0,
        "x-large" to 24.0, "xx-large" to 32.0, "xxx-large" to 48.0)

    /** `[a b]` line names as a `names("a b")` token (the tokenizer keeps strings' case; custom idents are case-sensitive). */
    fun namedLines(text: String): String = Regex("""\[([^\]]*)\]""").replace(text) { " names(\"${it.groupValues[1]}\") " }

    private fun cssWords(text: String): List<String> = text.split(' ', '\t', '\n').filter { it.isNotEmpty() }

    /** `grid-template-areas`' rows (Grid §7.3) as the table holds them (props.ts gridAreas): one string per row, its cells
     *  separated by one space (`.`… an empty cell). null: not strings. */
    fun gridAreas(tokens: List<Token>): List<NNStyleValue>? {
        val rows = ArrayList<NNStyleValue>()
        for (t in tokens) {
            if (t !is Token.Str) return null
            val cells = cssWords(t.text).map { w -> if (w.all { it == '.' }) "." else w }
            if (cells.isEmpty()) return null
            rows.add(NNStyleValue.Keyword(cells.joinToString(" ")))
        }
        return rows
    }

    /** `grid-template`'s areas form (Grid §7.4): `[<line-names>? <string> <track-size>? <line-names>?]+` → the row track
     *  list (names and sizes, `auto` where a row has none) and the areas; null: not that form. */
    fun gridTemplateAreasForm(rows: String): Pair<NNStyleValue, NNStyleValue>? {
        val tokens = tokenize(namedLines(rows)).firstOrNull() ?: emptyList()
        val list = ArrayList<Token>(); val strings = ArrayList<Token>()
        var sized = true
        for (t in tokens) {
            when {
                t is Token.Str -> { if (!sized) list.add(Token.Ident("auto")); strings.add(t); sized = false }
                t is Token.Function && t.name == "names" -> { if (!sized) { list.add(Token.Ident("auto")); sized = true }; list.add(t) }
                else -> { if (sized) return null; list.add(t); sized = true }
            }
        }
        if (!sized) list.add(Token.Ident("auto"))
        if (strings.isEmpty()) return null
        val tracks = gridTracks(list) ?: return null
        val areas = gridAreas(strings) ?: return null
        return Pair(NNStyleValue.Lst(tracks), NNStyleValue.Lst(areas))
    }

    /** A grid track list as the table holds it (props.ts gridTracks): px lengths, `"1fr"`, `"auto"`, `"min-content"`,
     *  `{min, max}` for minmax(), `{fitContent}` for fit-content(), integer repeat() expanded, `{repeat: "auto-fill", tracks}`,
     *  `{names}` for the line names before a track (`names("a b")` tokens, NNCSSText.namedLines). null: invalid. */
    /** A repeat() count's cap: the grid engine's track limit (nn_grid MAX_GRID_TRACKS, Grid §7.2.3.1 lets UAs clamp; an
     *  expanded `repeat(1e20, 1fr)` ran out of memory). Swift: NNCSSText.maxGridTracks. */
    const val MAX_GRID_TRACKS = 10000
    private fun gridTracks(tokens: List<Token>): List<NNStyleValue>? {
        fun track(t: Token): NNStyleValue? = when {
            t is Token.Number && t.unit == "fr" ->
                NNStyleValue.Keyword((if (t.value == Math.rint(t.value)) t.value.toLong().toString() else NNSwift.description(t.value)) + "fr")
            t is Token.Number && t.unit == "em" -> NNStyleValue.Em(t.value) // of the grid's font size, as the table's
            t is Token.Number && t.unit == "rem" -> NNStyleValue.Rem(t.value)
            t is Token.Ident && (t.name == "auto" || t.name == "min-content" || t.name == "max-content") -> NNStyleValue.Keyword(t.name)
            t is Token.Function && t.name == "minmax" && t.args.size == 2 -> {
                val lo = t.args[0].firstOrNull()?.let { track(it) }
                val hi = t.args[1].firstOrNull()?.let { track(it) }
                if (lo == null || hi == null) null else NNStyleValue.Obj(mapOf("min" to lo, "max" to hi))
            }
            t is Token.Function && t.name == "fit-content" ->
                t.args.firstOrNull()?.firstOrNull()?.let { length(it) }?.let { NNStyleValue.Obj(mapOf("fitContent" to it)) }
            else -> length(t)?.takeIf { it !is NNStyleValue.Lst }
        }
        // line names: one entry per line, adjacent groups merged, each name once
        fun merge(out: ArrayList<NNStyleValue>, names: List<NNStyleValue>) {
            if (names.isEmpty()) return
            val have = ArrayList<NNStyleValue>()
            ((out.lastOrNull() as? NNStyleValue.Obj)?.members?.get("names")?.list)?.let { have.addAll(it); out.removeAt(out.size - 1) }
            for (n in names) if (n !in have) have.add(n)
            out.add(NNStyleValue.Obj(mapOf("names" to NNStyleValue.Lst(have))))
        }
        fun named(out: ArrayList<NNStyleValue>, t: Token): Boolean {
            if (t !is Token.Function || t.name != "names") return false
            (t.args.firstOrNull()?.firstOrNull() as? Token.Str)?.let { merge(out, cssWords(it.text).map { w -> NNStyleValue.Keyword(w) }) }
            return true
        }
        val out = ArrayList<NNStyleValue>()
        for (t in tokens) {
            if (named(out, t)) continue
            if (t is Token.Function && t.name == "repeat" && t.args.size >= 2) {
                val one = ArrayList<NNStyleValue>()
                for (r in t.args.drop(1).flatten()) {
                    if (named(one, r)) continue
                    one.add(track(r) ?: return null)
                }
                val count = t.args[0].firstOrNull()
                when {
                    count is Token.Number && count.unit == "" -> repeat(count.value.toInt().coerceIn(0, MAX_GRID_TRACKS)) {
                        for (v in one) {
                            val names = (v as? NNStyleValue.Obj)?.members?.get("names")?.list
                            if (names != null) merge(out, names) else out.add(v)
                        }
                    }
                    count is Token.Ident && (count.name == "auto-fill" || count.name == "auto-fit") ->
                        out.add(NNStyleValue.Obj(mapOf("repeat" to NNStyleValue.Keyword(count.name), "tracks" to NNStyleValue.Lst(one))))
                    else -> return null
                }
                continue
            }
            out.add(track(t) ?: return null)
        }
        return out
    }

    /** A grid line as the table types it (props.ts gridLine, Grid §8.3): an integer, `{span: n}`, `auto`, or a named line
     *  `{name}`, `{name, index}`, `{span, name}` (in any order: `span 2 a`, `a 2`). Names keep their case. */
    fun gridLine(text: String): NNStyleValue {
        var span = false
        var index: Double? = null
        var name: String? = null
        for (w in cssWords(text)) {
            val n = w.toDoubleOrNull()?.takeIf { it.isFinite() && it == Math.rint(it) }
            when {
                w.lowercase() == "span" -> span = true
                n != null -> index = n
                w.lowercase() != "auto" -> name = w
            }
        }
        if (span) return name?.let { NNStyleValue.Obj(mapOf("span" to NNStyleValue.Num(maxOf(index ?: 1.0, 1.0)), "name" to NNStyleValue.Keyword(it))) }
            ?: NNStyleValue.Obj(mapOf("span" to NNStyleValue.Num(index ?: 1.0)))
        if (name != null) return index?.let { NNStyleValue.Obj(mapOf("name" to NNStyleValue.Keyword(name), "index" to NNStyleValue.Num(it))) }
            ?: NNStyleValue.Obj(mapOf("name" to NNStyleValue.Keyword(name)))
        return index?.let { NNStyleValue.Num(it) } ?: NNStyleValue.Keyword("auto")
    }

    /** `grid-area` / `grid-row` / `grid-column` text as its 1 to `most` lines (`/`-separated), null unless each is a valid
     *  `<grid-line>` (Grid §8.3): `auto`, a custom ident, an integer other than 0 with an optional ident, `span` first or
     *  last with a positive integer and / or an ident. Chrome 157 drops the whole declaration otherwise (`'1 / 1'` quoted,
     *  five parts, `0`, `1.5`, `2px`, `span 0`, `1 2`, `1 / / 2`: all its lines auto). */
    fun gridLines(text: String, most: Int): List<NNStyleValue>? {
        val parts = text.split('/')
        if (parts.size > most || !parts.all { validGridLine(it) }) return null
        return parts.map { gridLine(it) }
    }

    private fun validGridLine(text: String): Boolean {
        val words = cssWords(text).map { it.lowercase() }
        if (words == listOf("auto")) return true
        if (words.isEmpty() || words.size > 3) return false
        var span: Int? = null
        val ints = ArrayList<Int>()
        var idents = 0
        for ((i, w) in words.withIndex()) {
            val n = w.toIntOrNull() ?: (if (w.endsWith(".0")) w.dropLast(2).toIntOrNull() else null) // (a style number: "2.0")
            when {
                w == "span" -> { if (span != null) return false; span = i }
                n != null -> ints.add(n)
                customIdent(w) -> idents += 1
                else -> return false
            }
        }
        if (ints.size > 1 || idents > 1 || ints.firstOrNull() == 0) return false
        val s = span ?: return ints.isNotEmpty() || idents == 1
        return (s == 0 || s == words.size - 1) && words.size > 1 && (ints.firstOrNull() ?: 1) > 0
    }

    private val notCustomIdents = setOf("auto", "span", "inherit", "initial", "unset", "default", "revert", "revert-layer")

    /** A `<custom-ident>` (Values 4 §4.2, lowercased): an ident, not a CSS-wide keyword nor `auto` / `span`. */
    private fun customIdent(w: String): Boolean {
        if (w.isEmpty() || w in notCustomIdents) return false
        fun start(c: Char) = c.isLetter() || c == '_' || c.code > 127
        val lead = (if (w[0] == '-') w.drop(1) else w).firstOrNull() ?: return false
        if (!(start(lead) || (w[0] == '-' && lead == '-'))) return false
        return w.all { start(it) || it.isDigit() || it == '-' }
    }

    /** A `calc(% + px)` sum approximated by its px part (where a box size is not known). */
    private fun pxPart(v: NNStyleValue): NNStyleValue {
        if (v is NNStyleValue.Lst && v.items.size == 2 && v.items[1] is NNStyleValue.Num) return v.items[1]
        return v
    }

    /** A length that may be a sum of a percentage and px (`calc(100% + 4px)`): `.list([.percent, .number])`. */
    private fun sumLength(t: Token): NNStyleValue? {
        val q = quantity(t) ?: return null
        if (q.percent != 0.0 && q.px != 0.0) return NNStyleValue.Lst(listOf(NNStyleValue.Percent(q.percent), NNStyleValue.Num(q.px)))
        if (q.percent != 0.0) return NNStyleValue.Percent(q.percent)
        return NNStyleValue.Num(if (q.px != 0.0) q.px else q.plain)
    }

    private fun keyword(t: Token): NNStyleValue? = (t as? Token.Ident)?.let { NNStyleValue.Keyword(it.name) }

    /** An identifier as [text] writes it (the tokens are lowercased; names such as keyframes are case-sensitive). */
    internal fun asWritten(k: String, text: String): String {
        val word = StringBuilder()
        for (c in "$text ") {
            if (c.isLetterOrDigit() || c == '-' || c == '_' || c.code > 127) { word.append(c); continue }
            if (word.toString().lowercase() == k) return word.toString()
            word.setLength(0)
        }
        return k
    }

    private fun camel(s: String): String {
        val out = StringBuilder()
        var upper = false
        for (c in s) {
            if (c == '-') { upper = out.isNotEmpty(); continue }
            if (upper) out.append(c.uppercase()) else out.append(c)
            upper = false
        }
        return out.toString()
    }

    /** An easing as the converter types it: keyword, `[x1, y1, x2, y2]`, `["steps", n, position]` or `["linear", y0, x0,
     *  …]` (every input given: the compiler's linearEasing). */
    internal fun timingFunction(t: Token): NNStyleValue? = when {
        // as the converter (Easing 1 §4)
        t is Token.Ident && t.name == "step-start" -> NNStyleValue.Lst(listOf(NNStyleValue.Keyword("steps"), NNStyleValue.Num(1.0), NNStyleValue.Keyword("start")))
        t is Token.Ident && t.name == "step-end" -> NNStyleValue.Lst(listOf(NNStyleValue.Keyword("steps"), NNStyleValue.Num(1.0), NNStyleValue.Keyword("end")))
        t is Token.Ident -> NNStyleValue.Keyword(t.name)
        t is Token.Function && t.name == "cubic-bezier" -> {
            val n = t.args.flatten().mapNotNull { if (it is Token.Number && it.unit == "") it.value else null }
            if (n.size == 4) NNStyleValue.Lst(n.map { NNStyleValue.Num(it) }) else null
        }
        t is Token.Function && t.name == "steps" -> run {
            val c = t.args.firstOrNull()?.firstOrNull()
            if (c !is Token.Number || c.unit != "") return@run null
            var position = "end"
            ((t.args.drop(1).firstOrNull()?.firstOrNull()) as? Token.Ident)?.let { position = it.name }
            NNStyleValue.Lst(listOf(NNStyleValue.Keyword("steps"), NNStyleValue.Num(c.value), NNStyleValue.Keyword(position)))
        }
        t is Token.Function && t.name == "linear" -> linearEasing(t.args)
        else -> null
    }

    /** `linear(<stops>)` → `["linear", y0, x0, y1, x1, …]`: the first input 0, the last at least the largest before it,
     *  inputs never decreasing, runs without one spaced evenly between their neighbours; a stop with two percentages is
     *  two points (CSS Easing 2 §2.1; the compiler's linearEasing). null: invalid. */
    private fun linearEasing(args: List<List<Token>>): NNStyleValue? {
        val ys = ArrayList<Double>()
        val xs = ArrayList<Double?>()
        for (g in args) {
            val y = g.firstOrNull()
            if (y !is Token.Number || y.unit != "" || g.size > 3) return null
            if (g.size == 1) { ys.add(y.value); xs.add(null) }
            for (t in g.drop(1)) {
                if (t !is Token.Number || t.unit != "%") return null
                ys.add(y.value); xs.add(t.value / 100)
            }
        }
        val n = ys.size
        if (n < 2) return null
        if (xs[0] == null) xs[0] = 0.0
        if (xs[n - 1] == null) xs[n - 1] = maxOf(1.0, xs.filterNotNull().maxOrNull() ?: 1.0)
        var max = Double.NEGATIVE_INFINITY
        for (i in 0 until n) xs[i]?.let { val v = maxOf(it, max); xs[i] = v; max = v }
        var i = 1
        while (i < n) {
            if (xs[i] != null) { i++; continue }
            var j = i
            while (xs[j] == null) j++
            val a = xs[i - 1]!!
            val b = xs[j]!!
            for (k in i until j) xs[k] = a + (b - a) * (k - i + 1) / (j - i + 1)
            i = j
        }
        fun r(v: Double) = Math.round(v * 10000) / 10000.0
        val out = arrayListOf<NNStyleValue>(NNStyleValue.Keyword("linear"))
        for (k in 0 until n) { out.add(NNStyleValue.Num(r(ys[k]))); out.add(NNStyleValue.Num(r(xs[k]!!))) }
        return NNStyleValue.Lst(out)
    }

    private val invalid = NNStyleValue.Keyword("invalid")

    /** The `animation` shorthand → its eight longhands, one list entry per comma-separated animation (CSS Animations
     *  §3.10: the first time is the duration, the second the delay; a keyword goes to the first longhand it is valid
     *  for that is not set yet, and only then to the name). null: invalid. */
    fun animation(text: String): Map<NNProp, NNStyleValue>? {
        val key = "animation|$text"
        val hit = cache[key]
        if (hit != null) {
            if (hit !is NNStyleValue.Obj) return null
            val out = LinkedHashMap<NNProp, NNStyleValue>()
            for ((k, v) in hit.members) NNProp.byName[k]?.firstOrNull()?.let { out[it] = v }
            return out
        }
        val groups = tokenize(NNSwift.trimWhitespaces(text))
        val lists = if (groups.isEmpty()) null else parseAnimations(groups, text)
        if (lists == null) { cache[key] = invalid; return null }
        val named = LinkedHashMap<String, NNStyleValue>()
        for ((p, v) in lists) named[p.name] = v
        cache[key] = NNStyleValue.Obj(named)
        return lists
    }

    private val directions = setOf("normal", "reverse", "alternate", "alternate-reverse")
    private val fills = setOf("none", "forwards", "backwards", "both")
    private val easings = setOf("ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end")

    private fun parseAnimations(groups: List<List<Token>>, text: String): Map<NNProp, NNStyleValue>? {
        val lists = LinkedHashMap<NNProp, ArrayList<NNStyleValue>>()
        fun add(p: NNProp, v: NNStyleValue) { lists.getOrPut(p) { ArrayList() }.add(v) }
        for (g in groups) {
            var name: String? = null
            var duration: Double? = null
            var delay: Double? = null
            var timing: NNStyleValue? = null
            var count: NNStyleValue? = null
            var direction: String? = null
            var fill: String? = null
            var play: String? = null
            for (t in g) {
                when {
                    t is Token.Number && (t.unit == "s" || t.unit == "ms") -> {
                        val sec = if (t.unit == "ms") t.value / 1000 else t.value
                        if (duration == null) duration = sec else delay = sec
                    }
                    t is Token.Number && t.unit == "" -> count = NNStyleValue.Num(t.value)
                    t is Token.Function && t.name == "calc" -> {
                        val q = quantity(t) ?: return null
                        if (q.sec != 0.0 || q.plain == 0.0) { if (duration == null) duration = q.sec else delay = q.sec }
                        else count = NNStyleValue.Num(q.plain)
                    }
                    t is Token.Function && (t.name == "cubic-bezier" || t.name == "steps" || t.name == "linear") -> timing = timingFunction(t) ?: return null
                    t is Token.Ident -> {
                        val k = t.name
                        if (easings.contains(k) && timing == null) timing = timingFunction(t)
                        else if (k == "infinite" && count == null) count = NNStyleValue.Keyword(k)
                        else if (directions.contains(k) && direction == null) direction = k
                        else if (fills.contains(k) && fill == null) fill = k
                        else if ((k == "running" || k == "paused") && play == null) play = k
                        else if (name == null) name = asWritten(k, text)
                        else return null
                    }
                    else -> return null
                }
            }
            add(NNProp.animationName, NNStyleValue.Keyword(name ?: "none"))
            add(NNProp.animationDuration, NNStyleValue.Num(duration ?: 0.0))
            add(NNProp.animationDelay, NNStyleValue.Num(delay ?: 0.0))
            add(NNProp.animationTimingFunction, timing ?: NNStyleValue.Keyword("ease"))
            add(NNProp.animationIterationCount, count ?: NNStyleValue.Num(1.0))
            add(NNProp.animationDirection, NNStyleValue.Keyword(direction ?: "normal"))
            add(NNProp.animationFillMode, NNStyleValue.Keyword(fill ?: "none"))
            add(NNProp.animationPlayState, NNStyleValue.Keyword(play ?: "running"))
            add(NNProp.animationTimeline, NNStyleValue.Keyword("auto")) // the shorthand resets it (CSS Animations 2)
        }
        return lists.mapValues { NNStyleValue.Lst(it.value) }
    }

    // MARK: - Shorthands finished at runtime

    /** Shorthands the converter leaves to the runtime when they read vars only the element knows (`background:
     *  var(--button-bg)`, `border: 1px solid var(--x)`, an inline `background: repeating-linear-gradient(… var(--y) …)`),
     *  and the longhands each one sets. Each longhand holds `shorthandTemplate(key, text)`; the resolver substitutes the
     *  text once and expands it (`shorthand`). */
    val borderShorthands: Map<String, List<String>> = linkedMapOf(
        "border" to listOf("Top", "Right", "Bottom", "Left"), "borderTop" to listOf("Top"), "borderRight" to listOf("Right"),
        "borderBottom" to listOf("Bottom"), "borderLeft" to listOf("Left"), "borderInline" to listOf("Left", "Right"),
        "borderBlock" to listOf("Top", "Bottom"), "borderInlineStart" to listOf("Left"), "borderInlineEnd" to listOf("Right"),
        "borderBlockStart" to listOf("Top"), "borderBlockEnd" to listOf("Bottom"))

    val shorthandTargets: Map<String, List<NNProp>> by lazy {
        val m = linkedMapOf(
            "background" to listOf(NNProp.backgroundColor, NNProp.backgroundImage, NNProp.backgroundSize, NNProp.backgroundPosition,
                NNProp.backgroundRepeat, NNProp.backgroundClip, NNProp.backgroundOrigin, NNProp.backgroundAttachment),
            "outline" to listOf(NNProp.outlineWidth, NNProp.outlineStyle, NNProp.outlineColor),
            "flex" to listOf(NNProp.flexGrow, NNProp.flexShrink, NNProp.flexBasis),
            "gridColumn" to listOf(NNProp.gridColumnStart, NNProp.gridColumnEnd),
            "gridRow" to listOf(NNProp.gridRowStart, NNProp.gridRowEnd),
            // Radix Themes' `grid-area: var(--grid-area)`, Tailwind's `border-spacing: var(--tw-border-spacing-x) var(--tw-border-spacing-y)`
            "gridArea" to listOf(NNProp.gridRowStart, NNProp.gridColumnStart, NNProp.gridRowEnd, NNProp.gridColumnEnd),
            "borderSpacing" to listOf(NNProp.borderSpacingX, NNProp.borderSpacingY),
            "transition" to listOf(NNProp.transitionProperty, NNProp.transitionDuration, NNProp.transitionTimingFunction, NNProp.transitionDelay, NNProp.transitionBehavior),
            // (a longhand's template, `animation-delay: 0s, calc(var(--d) + 5s)`, is its own list: NNStyleResolver)
            "animation" to NNStyleResolver.animationProps,
            "font" to listOf(NNProp.fontStyle, NNProp.fontWeight, NNProp.fontSize, NNProp.lineHeight, NNProp.fontFamily, NNProp.fontVariantLigatures,
                NNProp.fontVariantCaps, NNProp.fontVariantNumeric, NNProp.fontVariantEastAsian, NNProp.fontVariantPosition, NNProp.fontKerning),
            "textDecoration" to listOf(NNProp.textDecorationLine, NNProp.textDecorationStyle, NNProp.textDecorationColor, NNProp.textDecorationThickness))
        for ((key, sides) in borderShorthands) {
            m[key] = sides.flatMap { side -> listOf("Width", "Style", "Color").map { NNProp.valueOf("border$side$it") } }
        }
        m
    }

    private const val MARKER = '\u0000'

    /** The template text a longhand of shorthand `key` holds. */
    fun shorthandTemplate(key: String, text: String): String = "$MARKER$key$MARKER$text"

    /** (shorthand key, its text) of a longhand's template, null for an ordinary template. */
    fun shorthandParts(template: String): Pair<String, String>? {
        if (template.isEmpty() || template[0] != MARKER) return null
        val end = template.indexOf(MARKER, 1)
        if (end < 0) return null
        return template.substring(1, end) to template.substring(end + 1)
    }

    /** A shorthand's substituted text → the values of its longhands (unset ones at their initial values); null: invalid.
     *  `fonts`: the table's faces, the families `font` may name. */
    fun shorthand(key: String, text: String, fonts: Map<String, List<NNFontFace>> = emptyMap()): Map<NNProp, NNStyleValue>? {
        val cacheKey = "s$key|${if (fonts.isEmpty()) "" else fonts.keys.sorted().joinToString(",")}|$text"
        val hit = cache[cacheKey]
        if (hit != null) {
            if (hit !is NNStyleValue.Obj) return null
            val out = LinkedHashMap<NNProp, NNStyleValue>()
            for ((k, v) in hit.members) NNProp.byName[k]?.firstOrNull()?.let { out[it] = v }
            return out
        }
        var out: MutableMap<NNProp, NNStyleValue>? = null
        when (key) {
            "background" -> out = background(text)?.toMutableMap()
            "flex", "transition", "gridColumn", "gridRow", "gridArea", "borderSpacing", "font", "textDecoration" -> {
                val decls = NNInlineStyle.decls(key, text, fonts)
                if (decls.isNotEmpty()) out = LinkedHashMap<NNProp, NNStyleValue>().also { m -> for (d in decls) m[d.prop] = d.value }
            }
            else -> {
                val sides = borderShorthands[key]
                if (sides != null) {
                    out = LinkedHashMap<NNProp, NNStyleValue>().also { m -> for (d in NNInlineStyle.border(text, sides)) m[d.prop] = d.value }
                } else if (key == "outline") {
                    out = LinkedHashMap<NNProp, NNStyleValue>().also { m ->
                        // `auto` is an outline style only (the focus ring), not a border one: taken out before the border parse
                        val words = text.split(" ").filter { it.isNotEmpty() }
                        val auto = words.any { it.lowercase() == "auto" }
                        for (d in NNInlineStyle.border(if (auto) words.filter { it.lowercase() != "auto" }.joinToString(" ") else text, listOf("Top"))) {
                            val p = if (d.prop == NNProp.borderTopStyle) NNProp.outlineStyle else if (d.prop == NNProp.borderTopWidth) NNProp.outlineWidth else NNProp.outlineColor
                            m[p] = d.value
                        }
                        if (auto) m[NNProp.outlineStyle] = NNStyleValue.Keyword("auto")
                    }
                } else if ((NNProp.byName[key]?.size ?: 0) > 1) { // a multi-side key (`padding`, `borderRadius`, `gap`…)
                    val decls = NNInlineStyle.decls(key, text, fonts)
                    if (decls.isNotEmpty()) out = LinkedHashMap<NNProp, NNStyleValue>().also { m -> for (d in decls) m[d.prop] = d.value }
                }
            }
        }
        val targets = shorthandTargets[key] ?: NNProp.byName[key]
        if (out != null && targets != null) for (p in targets) if (out[p] == null) out[p] = NNProp.initial[p.ordinal]
        cache[cacheKey] = out?.let { o -> NNStyleValue.Obj(LinkedHashMap<String, NNStyleValue>().also { m -> for ((p, v) in o) m[p.name] = v }) } ?: invalid
        return out
    }

    private val repeatWords = setOf("repeat", "no-repeat", "space", "round", "repeat-x", "repeat-y")
    private val boxWords = setOf("border-box", "padding-box", "content-box", "text")

    /** The `background` shorthand (CSS Backgrounds 3 §3.10), layers top first: an image (gradient, url(), none), a
     *  position with an optional `/ size`, a repeat style, an attachment, up to two boxes (origin, then clip); the last layer may have
     *  the color. A layer without an image keeps its place (it paints nothing). null: nothing recognizable. */
    fun background(text: String): Map<NNProp, NNStyleValue>? {
        val groups = tokenize(NNSwift.trimWhitespaces(text))
        if (groups.isEmpty()) return null
        val images = ArrayList<NNStyleValue>(); val sizes = ArrayList<NNStyleValue>(); val positions = ArrayList<NNStyleValue>()
        val repeats = ArrayList<NNStyleValue>(); val origins = ArrayList<NNStyleValue>(); val clips = ArrayList<NNStyleValue>()
        val attachments = ArrayList<NNStyleValue>()
        var bg: NNStyleValue = NNStyleValue.Color(NNColor.clear)
        var colored = false
        for ((i, g) in groups.withIndex()) {
            var img: NNStyleValue = NNStyleValue.Keyword("none")
            val pos = ArrayList<Token>(); var size = ArrayList<Token>(); val rep = ArrayList<String>(); val boxes = ArrayList<String>()
            var afterSlash = false
            var attachment = "scroll"
            for (t in g) {
                if (t is Token.Op && t.op == '/') { afterSlash = true; continue }
                val image = image(t, NNColor.black)
                if (image != null) { img = image; continue }
                val w = (t as? Token.Ident)?.name
                when {
                    w == "none" -> {}
                    w != null && repeatWords.contains(w) -> rep.add(w)
                    w != null && boxWords.contains(w) -> boxes.add(w)
                    w == "scroll" || w == "fixed" || w == "local" -> attachment = if (w == "fixed") w else "scroll" // (local: scroll)
                    w == "cover" || w == "contain" -> size = arrayListOf(t)
                    else -> {
                        val c = if (i == groups.size - 1) color(t, NNColor.black) else null
                        // one color, in the last layer: a second (`orange red` from `var(--b,orange)var(--c)`) is invalid
                        if (c != null) { if (colored) return null; colored = true
                            bg = if (t == Token.Ident("currentcolor")) NNStyleValue.Keyword("currentColor") else NNStyleValue.Color(c) }
                        else if (afterSlash) size.add(t) else pos.add(t)
                    }
                }
            }
            images.add(img)
            sizes.add(backgroundSize(size))
            positions.add(backgroundPosition(pos))
            repeats.add(backgroundRepeat(rep))
            origins.add(NNStyleValue.Keyword(boxes.firstOrNull() ?: "padding-box"))
            clips.add(NNStyleValue.Keyword(if (boxes.size > 1) boxes[1] else boxes.firstOrNull() ?: "border-box"))
            attachments.add(NNStyleValue.Keyword(attachment))
        }
        // as the converter: the layer longhands only with an image (without one they paint nothing), the boxes always
        // (they clip the colour: `background: lime content-box`)
        if (images.none { it != NNStyleValue.Keyword("none") }) return linkedMapOf(NNProp.backgroundColor to bg, NNProp.backgroundImage to NNStyleValue.Keyword("none"),
            NNProp.backgroundClip to NNStyleValue.Lst(clips), NNProp.backgroundOrigin to NNStyleValue.Lst(origins))
        return linkedMapOf(NNProp.backgroundColor to bg, NNProp.backgroundImage to NNStyleValue.Lst(images),
            NNProp.backgroundSize to NNStyleValue.Lst(sizes), NNProp.backgroundPosition to NNStyleValue.Lst(positions),
            NNProp.backgroundRepeat to NNStyleValue.Lst(repeats), NNProp.backgroundClip to NNStyleValue.Lst(clips),
            NNProp.backgroundOrigin to NNStyleValue.Lst(origins), NNProp.backgroundAttachment to NNStyleValue.Lst(attachments))
    }

    /** A background longhand's layer list, as the table holds it (an inline `backgroundSize: "12px 12px, auto"`, a
     *  template `background-position: var(--p)`): sizes, positions, `[x, y]` repeats, clip or origin boxes. */
    fun backgroundLayers(prop: NNProp, groups: List<List<Token>>): NNStyleValue? {
        val layers = groups.map { g ->
            when (prop) {
                NNProp.backgroundSize, NNProp.maskSize -> backgroundSize(g)
                NNProp.backgroundPosition, NNProp.maskPosition -> backgroundPosition(g)
                NNProp.backgroundRepeat, NNProp.maskRepeat -> backgroundRepeat(g.mapNotNull { (it as? Token.Ident)?.name })
                NNProp.backgroundAttachment -> (g.firstOrNull() as? Token.Ident)?.let { NNStyleValue.Keyword(if (it.name == "fixed") "fixed" else "scroll") }
                else -> (g.firstOrNull() as? Token.Ident)?.let { NNStyleValue.Keyword(it.name) }
            }
        }
        if (layers.isEmpty() || layers.any { it == null }) return null
        return NNStyleValue.Lst(layers.map { it!! })
    }

    /** One layer's `<repeat-style>` as `[x, y]`: `repeat-x`, `repeat-y`, one keyword for both axes, or two. */
    fun backgroundRepeat(words: List<String>): NNStyleValue {
        val xy = if (words.firstOrNull() == "repeat-x") listOf("repeat", "no-repeat") else if (words.firstOrNull() == "repeat-y") listOf("no-repeat", "repeat")
            else if (words.isEmpty()) listOf("repeat", "repeat") else if (words.size == 1) listOf(words[0], words[0]) else words.take(2)
        return NNStyleValue.Lst(xy.map { NNStyleValue.Keyword(it) })
    }

    /** `auto` | `cover` | `contain` | `[w, h]` (px, %, or `auto`). */
    fun backgroundSize(tokens: List<Token>): NNStyleValue {
        if (tokens.isEmpty()) return NNStyleValue.Keyword("auto")
        val k = (tokens[0] as? Token.Ident)?.name
        if (k == "cover" || k == "contain") return NNStyleValue.Keyword(k)
        val v = tokens.take(2).map { t ->
            if (t == Token.Ident("auto")) NNStyleValue.Keyword("auto")
            else if (t is Token.Number && t.unit == "em") NNStyleValue.Em(t.value) // the box's font size (@tailwindcss/forms' 1.5em chevron)
            else if (t is Token.Number && t.unit == "rem") NNStyleValue.Rem(t.value)
            else sumLength(t) ?: NNStyleValue.Keyword("auto")
        }
        return if (v.size == 1 && v[0] == NNStyleValue.Keyword("auto")) NNStyleValue.Keyword("auto")
            else NNStyleValue.Lst(listOf(v[0], if (v.size > 1) v[1] else NNStyleValue.Keyword("auto")))
    }

    private val edgeKeywords = mapOf("left" to (0 to 0.0), "right" to (0 to 100.0), "top" to (1 to 0.0), "bottom" to (1 to 100.0), "center" to (-1 to 50.0))

    /** A `<bg-position>` as `[x%, x px, y%, y px]` (one to four values: keywords, lengths, keyword-offset pairs). */
    fun backgroundPosition(tokens: List<Token>): NNStyleValue {
        fun offset(t: Token): Pair<Double, Double>? {
            val q = quantity(t) ?: return null
            return q.percent to (if (q.px != 0.0) q.px else q.plain)
        }
        val axes = arrayOfNulls<Pair<Double, Double>>(2)
        val free = ArrayList<Pair<Double, Double>>()
        var i = 0
        while (i < tokens.size) {
            val t = tokens[i]
            val e = (t as? Token.Ident)?.let { edgeKeywords[it.name] }
            if (e != null) {
                // a keyword followed by an offset (3/4-value syntax): measured from that edge
                var a = e.second to 0.0
                if (e.first >= 0 && i + 1 < tokens.size && tokens.size > 2) {
                    val o = offset(tokens[i + 1])
                    if (o != null) { a = if (e.second == 100.0) (100 - o.first) to -o.second else o; i += 1 }
                }
                if (e.first >= 0 && axes[e.first] == null) axes[e.first] = a else free.add(a)
            } else offset(t)?.let { free.add(it) }
            i += 1
        }
        for (a in free) { if (axes[0] == null) axes[0] = a else if (axes[1] == null) axes[1] = a }
        val dflt = if (tokens.isEmpty()) 0.0 to 0.0 else 50.0 to 0.0
        val x = axes[0] ?: dflt
        val y = axes[1] ?: dflt
        return NNStyleValue.Lst(listOf(NNStyleValue.Num(x.first), NNStyleValue.Num(x.second), NNStyleValue.Num(y.first), NNStyleValue.Num(y.second)))
    }
}

package dev.nextnative.text

/** word-break: break-all's opportunities (pure Kotlin: the JVM harness checks them against Chrome's pairs,
 *  ios/Tests/Style/fixtures/break-all-pairs.json). The Swift twin is NNInlineContent.breaksAllBetween. */
object NNBreakAll {
    /** A word-break: break-all opportunity between `a` and `b` (CSS Text 3 §5.2): letters, digits and UAX #14's
     *  alphabetic symbols break as ideographs, so between two of them, or one and other text unless UAX #14 keeps ID
     *  there: not after OP, QU, GL or PR (LB12, LB14, LB19, LB23a; Blink tailors `+` as a letter), not before CL, CP, EX,
     *  IS, SY, QU, GL, BA, NS, IN, PO or a mark (LB9, LB12a, LB13, LB19, LB21, LB22, LB23a); as Blink, before an ASCII
     *  hyphen or vertical line after a letter that is not an ideograph. Neither a letter: false (normal line breaking).
     *  The classes from general categories and short lists. */
    fun between(a: Int, b: Int): Boolean {
        val ga = Character.getType(a)
        val gb = Character.getType(b)
        if (space(ga) || space(gb) || a == 0x200B || b == 0x200B || !(letter(a, ga) || letter(b, gb))) return false
        // no break after OP, QU, GL, PR, a format character
        if (ga == T_PS || ga == T_PI || ga == T_PF || ga == T_CF || a == 0x22 || a == 0x27 || a == 0xA1 || a == 0xBF || a == 0x2011 ||
            prefix(a, ga)) return false
        if (b == 0x2D || b == 0x7C) return !isIdeograph(a)
        // no break before CL, QU, a mark, a format character, BA (dashes), PO, CP, EX, IS, SY, NS, IN
        when (gb) {
            T_PE, T_PI, T_PF, T_MN, T_MC, T_ME, T_CF -> return false
            T_PD -> return b == 0x2014 || b == 0x2E3A || b == 0x2E3B || b == 0xFE63 || b == 0xFF0D // B2, HY, ID dashes
        }
        if (b < 0x80) return "!\"'),./:;?]}%".indexOf(b.toChar()) < 0
        return b !in POSTFIX && b !in NO_BREAK_BEFORE
    }

    /** A break between `a` and `b` that `word-break: keep-all` suppresses (CSS Text 3 §5.2: between two typographic
     *  letter units or NU / AL / AI / ID characters: break-all's letters, ideographs included); punctuation keeps its
     *  opportunities (`字、字`). The Swift twin: NNInlineContent.keepsAllBetween. */
    /** A letter break-all treats as an ideograph (UAX #14 ID). */
    fun idLetter(c: Int): Boolean = letter(c, Character.getType(c))

    fun keepsAll(a: Int, b: Int): Boolean = letter(a, Character.getType(a)) && letter(b, Character.getType(b))

    /** UAX #14 PO (postfix numeric) characters. */
    private val POSTFIX = setOf(0x25, 0xA2, 0xB0, 0x66A, 0x2030, 0x2031, 0x2032, 0x2033, 0x2034, 0x2035, 0x2036, 0x2037, 0x2103,
        0x2109, 0xFF05, 0xFFE0)
    /** Beyond ASCII: no break before these (IS, EX, CL, NS, IN, BA that are not Pd). */
    private val NO_BREAK_BEFORE = setOf(0x37E, 0x589, 0x60C, 0x60D, 0x61B, 0x61F, 0x2025, 0x2026, 0x2027, 0x203C, 0x203D, 0x2044,
        0x2047, 0x2048, 0x2049, 0x22EF, 0x3001, 0x3002, 0x3005, 0x303B, 0x309B, 0x309C, 0x309D, 0x309E, 0x30FB, 0x30FD, 0x30FE,
        0xFF01, 0xFF0C, 0xFF0E, 0xFF1A, 0xFF1B, 0xFF1F)

    private const val T_PS = Character.START_PUNCTUATION.toInt()
    private const val T_PE = Character.END_PUNCTUATION.toInt()
    private const val T_PI = Character.INITIAL_QUOTE_PUNCTUATION.toInt()
    private const val T_PF = Character.FINAL_QUOTE_PUNCTUATION.toInt()
    private const val T_PD = Character.DASH_PUNCTUATION.toInt()
    private const val T_MN = Character.NON_SPACING_MARK.toInt()
    private const val T_MC = Character.COMBINING_SPACING_MARK.toInt()
    private const val T_ME = Character.ENCLOSING_MARK.toInt()
    private const val T_CF = Character.FORMAT.toInt()

    private fun space(g: Int) = g == Character.SPACE_SEPARATOR.toInt() || g == Character.LINE_SEPARATOR.toInt() ||
        g == Character.PARAGRAPH_SEPARATOR.toInt() || g == Character.CONTROL.toInt()

    /** A letter for break-all: general category L or N, or UAX #14 AL: ASCII `#&*<=>@^_`~`, other symbols (not PR/PO)
     *  and `§¶·•`. */
    private fun letter(c: Int, g: Int): Boolean = when (g) {
        Character.UPPERCASE_LETTER.toInt(), Character.LOWERCASE_LETTER.toInt(), Character.TITLECASE_LETTER.toInt(),
        Character.MODIFIER_LETTER.toInt(), Character.OTHER_LETTER.toInt(), Character.DECIMAL_DIGIT_NUMBER.toInt(),
        Character.LETTER_NUMBER.toInt(), Character.OTHER_NUMBER.toInt() -> true
        Character.MATH_SYMBOL.toInt(), Character.CURRENCY_SYMBOL.toInt(), Character.MODIFIER_SYMBOL.toInt(), Character.OTHER_SYMBOL.toInt() ->
            if (c < 0x80) "#&*<=>@^_`~".indexOf(c.toChar()) >= 0 else !prefix(c, g) && c !in POSTFIX
        else -> if (c < 0x80) "#&*<=>@^_`~".indexOf(c.toChar()) >= 0 else c == 0xA7 || c == 0xB6 || c == 0xB7 || c == 0x2022
    }

    /** UAX #14 PR (prefix numeric): currency symbols but the postfix ones, `\ ± № − ∓` (not `+`: Blink's break-all tailoring). */
    private fun prefix(c: Int, g: Int): Boolean =
        if (g == Character.CURRENCY_SYMBOL.toInt()) c != 0xA2 && c != 0x20A7 && c != 0xFFE0
        else c == 0x5C || c == 0xB1 || c == 0x2116 || c == 0x2212 || c == 0x2213

    /** CJK ideographs, kana, CJK symbols and emoji (UAX #14 ID): no break-all break before `-` or `|` after them. */
    private fun isIdeograph(c: Int) = c >= 0x1F000 || c in 0x2E80..0x2FDF || c in 0x3000..0x30FF || c in 0x3190..0x9FFF ||
        c in 0xF900..0xFAFF || c in 0xFF00..0xFF60
}

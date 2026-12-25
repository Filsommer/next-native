// Bidirectional text (rtl-bidi): HTML's auto directionality (`dir=auto`, <bdi>), the bidi controls `unicode-bidi`
// stands for, and the visual order of a line's characters (UAX #9 by java.text.Bidi, ICU's, in the framework), which
// NNTextLayout draws and measures by: CoreText reorders iOS's lines itself. The Swift twin of the first part is
// ios/Runtime/DOM/NNBidi.swift.

package dev.nextnative.text

import dev.nextnative.dom.NNElement
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp

object NNBidi {
    /** The bidi controls an inline element's `unicode-bidi` stands for (CSS Writing Modes 4 §2.4.2), in its direction:
     *  embeddings, isolates (`dir`, <bdi>) and overrides (<bdo>); null for `normal`. */
    fun controls(s: NNComputedStyle): Pair<String, String>? {
        val k = s[NNProp.unicodeBidi].keyword ?: return null
        val rtl = s.isRTL
        return when (k) {
            "embed" -> Pair(if (rtl) "‫" else "‪", "‬")
            "isolate" -> Pair(if (rtl) "⁧" else "⁦", "⁩")
            "bidi-override" -> Pair(if (rtl) "‮" else "‭", "‬")
            "isolate-override" -> Pair(if (rtl) "⁧‮" else "⁦‭", "‬⁩")
            "plaintext" -> Pair("⁨", "⁩") // a first-strong isolate
            else -> null
        }
    }

    /** The direction of a text's first strong character (UAX #9 P2, isolates not skipped): "rtl" for a Hebrew, Arabic…
     *  letter (bidi classes R, AL), "ltr" for another letter (L); null when it has none (digits, punctuation, spaces).
     *  By general category and block, as the Swift twin (the same answer on both platforms). */
    fun firstStrong(text: String): String? {
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            // the marks are strong too (UAX #9: LRM is L, RLM R, ALM AL; WPT text-align-start-016's `&rlm;TIN`)
            if (cp == 0x200E) return "ltr"
            if (cp == 0x200F || cp == 0x061C) return "rtl"
            when (Character.getType(cp).toByte()) {
                Character.UPPERCASE_LETTER, Character.LOWERCASE_LETTER, Character.TITLECASE_LETTER, Character.MODIFIER_LETTER,
                Character.OTHER_LETTER -> return if (isRTL(cp)) "rtl" else "ltr"
            }
            i += Character.charCount(cp)
        }
        return null
    }

    /** The right-to-left blocks: Hebrew to Arabic Extended-A (with Syriac, Thaana, N'Ko, Samaritan, Mandaic), the Hebrew
     *  and Arabic presentation forms, and the supplementary planes' right-to-left scripts. */
    fun isRTL(cp: Int): Boolean = cp in 0x0590..0x08FF || cp in 0xFB1D..0xFDFF || cp in 0xFE70..0xFEFF ||
        cp in 0x10800..0x10FFF || cp in 0x1E800..0x1EFFF

    /** Whether an element's directionality comes from its content (HTML §3.2.6.4): `dir=auto`, or a <bdi> without a
     *  valid `dir`. */
    fun isAuto(tag: String, dir: String?): Boolean = dir == "auto" || (tag == "bdi" && dir != "ltr" && dir != "rtl")

    /** HTML's auto directionality: the first strong character of the element's text (an input's or textarea's value),
     *  skipping <bdi>, script, style, textarea and elements with a `dir` of their own; null when it has none (the element
     *  then inherits its parent's direction). */
    fun autoDirection(el: NNElement): String? {
        if (el.tag == "input" || el.tag == "textarea") return (el.props["value"]?.string ?: el.props["defaultValue"]?.string)?.let(::firstStrong)
        fun walk(e: NNElement): String? {
            for (c in e.children) {
                if (c.isText) { c.text?.let(::firstStrong)?.let { return it }; continue }
                if (c.tag == "bdi" || c.tag == "script" || c.tag == "style" || c.tag == "textarea") continue
                val dir = c.props["dir"]?.string?.lowercase()
                if (dir == "ltr" || dir == "rtl" || dir == "auto") continue
                walk(c)?.let { return it }
            }
            return null
        }
        return walk(el)
    }
}

/** The visual order of a paragraph's lines (UAX #9: java.text.Bidi, ICU's): NNTextLayout's lines in a paragraph with
 *  right-to-left text or an rtl base direction are laid out piece by piece (a piece: a run of one embedding level), the
 *  pieces left to right in visual order, each drawn as one direction (Canvas.drawTextRun). Left-to-right paragraphs
 *  in an ltr box (nearly all) skip it. */
internal object NNBidiLines {
    /** A paragraph's levels, or null when it needs no reordering (left-to-right text, ltr base). `rtl`: the box's
     *  direction; `auto`: `unicode-bidi: plaintext`, the base direction from the first strong character (UAX #9 P2–P3). */
    fun paragraph(text: CharArray, start: Int, end: Int, rtl: Boolean, auto: Boolean): java.text.Bidi? {
        if (end <= start) return null
        if (!rtl && !auto && !java.text.Bidi.requiresBidi(text, start, end)) return null
        val flags = when {
            auto -> if (rtl) java.text.Bidi.DIRECTION_DEFAULT_RIGHT_TO_LEFT else java.text.Bidi.DIRECTION_DEFAULT_LEFT_TO_RIGHT
            rtl -> java.text.Bidi.DIRECTION_RIGHT_TO_LEFT
            else -> java.text.Bidi.DIRECTION_LEFT_TO_RIGHT
        }
        val b = java.text.Bidi(text, start, null, 0, end - start, flags)
        return if (b.isLeftToRight) null else b
    }

    /** One line's pieces in visual order: [start, end) absolute, right-to-left or not, left x and width (px). */
    class Line(@JvmField val start: IntArray, @JvmField val end: IntArray, @JvmField val rtl: BooleanArray,
               @JvmField val x: FloatArray, @JvmField val w: FloatArray, private val width: (Int, Int) -> Float) {
        /** The pieces of the characters [a, b) left to right: `out(from, to, left, right, rtl)`. */
        inline fun frags(a: Int, b: Int, out: (Int, Int, Float, Float, Boolean) -> Unit) {
            for (k in start.indices) {
                val lo = maxOf(a, start[k]); val hi = minOf(b, end[k])
                if (lo >= hi) continue
                if (!rtl[k]) { val l = x[k] + measure(start[k], lo); out(lo, hi, l, l + measure(lo, hi), false) }
                else { val r = x[k] + w[k] - measure(start[k], lo); out(lo, hi, r - measure(lo, hi), r, true) }
            }
        }
        fun measure(a: Int, b: Int): Float = if (b <= a) 0f else width(a, b)
        /** The left edge of character i (its piece's direction: an rtl character's left is where it ends). */
        fun left(i: Int): Float { var l = Float.NaN; frags(i, i + 1) { _, _, x0, _, _ -> l = x0 }; return l }
        /** The left and right edges of [a, b) over its pieces. */
        fun extent(a: Int, b: Int): FloatArray {
            val r = floatArrayOf(Float.MAX_VALUE, -Float.MAX_VALUE)
            frags(a, b) { _, _, x0, x1, _ -> r[0] = minOf(r[0], x0); r[1] = maxOf(r[1], x1) }
            return r
        }
    }

    /** The line [start, end) of a paragraph (starting at `paraStart`) whose levels are `bidi`, its first piece at `x0`;
     *  `width(a, b)`: the advance of [a, b) (px, with justification). Trailing white space takes the paragraph's level
     *  (UAX #9 L1, createLineBidi). */
    fun line(bidi: java.text.Bidi, paraStart: Int, start: Int, end: Int, x0: Float, width: (Int, Int) -> Float): Line {
        val lb = bidi.createLineBidi(start - paraStart, end - paraStart)
        val n = lb.runCount
        val levels = ByteArray(n) { lb.getRunLevel(it).toByte() }
        val order = Array<Any>(n) { it }
        java.text.Bidi.reorderVisually(levels, 0, order, 0, n)
        val s = IntArray(n); val e = IntArray(n); val r = BooleanArray(n); val xs = FloatArray(n); val ws = FloatArray(n)
        var x = x0
        for (k in 0 until n) {
            val i = order[k] as Int
            s[k] = start + lb.getRunStart(i); e[k] = start + lb.getRunLimit(i); r[k] = levels[i].toInt() and 1 == 1
            xs[k] = x; ws[k] = if (e[k] > s[k]) width(s[k], e[k]) else 0f
            x += ws[k]
        }
        return Line(s, e, r, xs, ws, width)
    }
}

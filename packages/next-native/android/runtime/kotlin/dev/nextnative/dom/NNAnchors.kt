// CSS Anchor Positioning 1 (SPEC §14 "CSS anchor positioning"; the converter's styles/anchor.ts types it): an absolutely
// positioned or fixed box placed against the border box of another element (its anchor), found by `anchor-name`.
// After each layout the anchor pass reads the anchors' boxes (the box tree's frames, inner scroll offsets subtracted:
// scroll compensation), resolves `anchor()` / `anchor-size()` in insets, sizes and margins, `position-area`'s grid,
// self-alignment (`anchor-center`, the area's default) and the position options (`position-try-fallbacks`: the try
// tactics, `@position-try` rules, area keywords; `position-try-order`; the last successful option is kept while it
// fits), and writes the result as the box's used insets / sizes / margins (`usedStyle`, which the box's Yoga style is
// built from). A result that differs makes the document sync and lay out again (bounded). `position-visibility` hides
// the box (NNBox.anchorHidden) when its anchor is clipped away or no option fits; `container-type: anchored` containers
// answer `@container anchored(fallback: …)` with the option chosen. Scrolling runs the pass again
// (NNDocument.setVisibleRect, setScrollOffset): only the boxes a scroll can move (fixed ones; an anchor in a scroll
// container below the box's containing block). Horizontal-tb, left to right. iOS twin: DOM/NNAnchors.swift (lockstep).
package dev.nextnative.dom

import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import java.util.WeakHashMap

/** A rectangle in CSS px (document coordinates). */
class NNAnchorRect(@JvmField val x: Double, @JvmField val y: Double, @JvmField val w: Double, @JvmField val h: Double) {
    val maxX get() = x + w
    val maxY get() = y + h
    val midX get() = x + w / 2
    val midY get() = y + h / 2
}

/** The anchor functions' arithmetic (pure: the host JVM tests run it). */
object NNAnchorEval {
    /** What an expression resolves against: the containing block (padding box; the position area once one applies), an
     *  anchor's border box by name (null: the default anchor; null when none is acceptable), the element's attributes. */
    class Context(val cb: NNAnchorRect, val anchor: (String?) -> NNAnchorRect?, val attr: (String) -> String? = { null }, val em: Double = 16.0, val rem: Double = 16.0)

    sealed class Token {
        data class Num(val n: Double, val unit: String) : Token()
        data class Ident(val name: String) : Token()
        data class Fn(val name: String) : Token()
        object Open : Token()
        object Close : Token()
        object Comma : Token()
        data class Op(val c: Char) : Token()
    }

    fun tokenize(s: String): List<Token>? {
        val out = ArrayList<Token>()
        var i = 0
        fun nameStart(c: Char) = c.isLetter() || c == '_' || c == '-' || c.code > 127
        fun name(c: Char) = nameStart(c) || c in '0'..'9'
        fun digit(c: Char) = c in '0'..'9'
        fun valueBefore() = out.lastOrNull().let { it is Token.Num || it === Token.Close || it is Token.Ident }
        while (i < s.length) {
            val u = s[i]
            if (u == ' ' || u == '\t' || u == '\n') { i++; continue }
            if (u == '(') { out.add(Token.Open); i++; continue }
            if (u == ')') { out.add(Token.Close); i++; continue }
            if (u == ',') { out.add(Token.Comma); i++; continue }
            if (u == '*' || u == '/') { out.add(Token.Op(u)); i++; continue }
            val signed = (u == '-' || u == '+') && i + 1 < s.length && (digit(s[i + 1]) || s[i + 1] == '.') && !valueBefore()
            if (digit(u) || u == '.' || signed) {
                var j = i + 1
                while (j < s.length && (digit(s[j]) || s[j] == '.' || ((s[j] == 'e' || s[j] == 'E') && j + 1 < s.length && (digit(s[j + 1]) || s[j + 1] == '-')))) {
                    if (s[j] == 'e' || s[j] == 'E') j++
                    j++
                }
                val n = s.substring(i, j).toDoubleOrNull() ?: return null
                var k = j
                if (k < s.length && s[k] == '%') k++ else while (k < s.length && s[k].isLetter()) k++
                out.add(Token.Num(n, s.substring(j, k).lowercase()))
                i = k; continue
            }
            if ((u == '+' || u == '-') && !(u == '-' && i + 1 < s.length && nameStart(s[i + 1]))) { out.add(Token.Op(u)); i++; continue }
            if (nameStart(u)) {
                var j = i + 1
                while (j < s.length && name(s[j])) j++
                val nm = s.substring(i, j)
                if (j < s.length && s[j] == '(') { out.add(Token.Fn(nm.lowercase())); i = j + 1 } else { out.add(Token.Ident(nm)); i = j }
                continue
            }
            return null
        }
        return out
    }

    /** `text` (an inset, size or margin holding anchor() / anchor-size()) in px for `prop`; null when it is invalid at
     *  computed-value time (no acceptable anchor and no fallback, a side of the other axis, anchor() outside an inset). */
    fun length(text: String, prop: NNProp, cx: Context): Double? {
        val tokens = tokenize(text) ?: return null
        val p = Parser(tokens, prop, cx)
        val v = p.sum() ?: return null
        if (p.i != tokens.size || v.number) return null
        return v.px
    }

    /** The axis a property measures along (insets, sizes, margins). */
    fun vertical(prop: NNProp) = when (prop) {
        NNProp.top, NNProp.bottom, NNProp.height, NNProp.minHeight, NNProp.maxHeight, NNProp.marginTop, NNProp.marginBottom -> true
        else -> false
    }

    fun isInset(prop: NNProp) = prop == NNProp.top || prop == NNProp.right || prop == NNProp.bottom || prop == NNProp.left

    class Value(var px: Double, val number: Boolean)

    class Parser(val t: List<Token>, val prop: NNProp, val cx: Context) {
        var i = 0
        private val basis: Double get() = if (vertical(prop) && !(prop == NNProp.marginTop || prop == NNProp.marginBottom)) cx.cb.h else cx.cb.w

        fun sum(): Value? {
            val a = product() ?: return null
            while (i < t.size) {
                val o = (t[i] as? Token.Op)?.c ?: break
                if (o != '+' && o != '-') break
                i++
                val b = product() ?: return null
                if (a.number != b.number) return null
                a.px += if (o == '+') b.px else -b.px
            }
            return a
        }

        fun product(): Value? {
            var a = unary() ?: return null
            while (i < t.size) {
                val o = (t[i] as? Token.Op)?.c ?: break
                if (o != '*' && o != '/') break
                i++
                val b = unary() ?: return null
                if (o == '*') { if (!a.number && !b.number) return null; a = Value(a.px * b.px, a.number && b.number) }
                else { if (!b.number || b.px == 0.0) return null; a.px /= b.px }
            }
            return a
        }

        fun unary(): Value? {
            if (i >= t.size) return null
            when (val k = t[i]) {
                is Token.Op -> {
                    i++
                    if (k.c == '-') return unary()?.let { Value(-it.px, it.number) }
                    if (k.c == '+') return unary()
                    return null
                }
                is Token.Num -> {
                    i++
                    return when (k.unit) {
                        "" -> Value(k.n, true)
                        "px" -> Value(k.n, false)
                        "%" -> Value(k.n / 100 * basis, false)
                        "em" -> Value(k.n * cx.em, false)
                        "rem" -> Value(k.n * cx.rem, false)
                        else -> NNCSSText.ABSOLUTE_UNITS[k.unit]?.let { Value(k.n * it, false) }
                    }
                }
                Token.Open -> {
                    i++
                    val v = sum() ?: return null
                    if (i >= t.size || t[i] !== Token.Close) return null
                    i++; return v
                }
                is Token.Fn -> {
                    i++
                    when (k.name) {
                        "calc" -> {
                            val v = sum() ?: return null
                            if (i >= t.size || t[i] !== Token.Close) return null
                            i++; return v
                        }
                        "min", "max", "clamp" -> {
                            val args = ArrayList<Value>()
                            while (true) {
                                args.add(sum() ?: return null)
                                if (i >= t.size) return null
                                if (t[i] === Token.Comma) { i++; continue }
                                if (t[i] === Token.Close) { i++; break }
                                return null
                            }
                            val first = args[0]
                            if (!args.all { it.number == first.number }) return null
                            if (k.name == "clamp") { if (args.size != 3) return null; return Value(maxOf(args[0].px, minOf(args[1].px, args[2].px)), first.number) }
                            return Value(if (k.name == "min") args.minOf { it.px } else args.maxOf { it.px }, first.number)
                        }
                        "anchor", "anchor-size" -> return anchorFunction(k.name == "anchor-size")
                        else -> return null
                    }
                }
                else -> return null
            }
        }

        /** `anchor([<name>] <side>[, <fallback>])`, `anchor-size([<name>] [<size>][, <fallback>])` (the opening
         *  parenthesis read). */
        private fun anchorFunction(size: Boolean): Value? {
            var name: String? = null
            var side: Token? = null
            while (i < t.size && t[i] !== Token.Comma && t[i] !== Token.Close) {
                val k = t[i]
                if (k is Token.Ident && k.name.startsWith("--")) { name = k.name; i++ }
                else if (k is Token.Fn && k.name == "attr") {
                    val a = (t.getOrNull(i + 1) as? Token.Ident)?.name ?: return null
                    if (t.getOrNull(i + 2) !== Token.Close) return null
                    name = cx.attr(a)?.trim(); i += 3
                    if (name?.startsWith("--") != true) return null
                } else { side = k; i++ }
            }
            var resolved: Double? = null
            cx.anchor(name)?.let { rect -> resolved = if (size) sizeOf(rect, side) else position(rect, side) }
            if (i < t.size && t[i] === Token.Comma) {
                i++
                val fallback = sum()
                if (i >= t.size || t[i] !== Token.Close) return null
                i++
                if (resolved == null) return fallback?.takeIf { !it.number }
            } else {
                if (i >= t.size || t[i] !== Token.Close) return null
                i++
            }
            return resolved?.let { Value(it, false) }
        }

        /** anchor(): the side's position as this inset's length (from its containing block edge). */
        private fun position(a: NNAnchorRect, side: Token?): Double? {
            if (!isInset(prop)) return null // anchor() is valid in the insets only
            val v = vertical(prop)
            val endSide = prop == NNProp.bottom || prop == NNProp.right
            val lo = if (v) a.y else a.x
            val hi = if (v) a.maxY else a.maxX
            val pos = when (side) {
                is Token.Ident -> when (side.name.lowercase()) {
                    "top" -> if (v) lo else return null
                    "bottom" -> if (v) hi else return null
                    "left" -> if (!v) lo else return null
                    "right" -> if (!v) hi else return null
                    "start", "self-start" -> lo
                    "end", "self-end" -> hi
                    "center" -> (lo + hi) / 2
                    "inside" -> if (endSide) hi else lo
                    "outside" -> if (endSide) lo else hi
                    else -> return null
                }
                is Token.Num -> if (side.unit == "%") lo + side.n / 100 * (hi - lo) else return null
                else -> return null
            }
            val cbLo = if (v) cx.cb.y else cx.cb.x
            val cbHi = if (v) cx.cb.maxY else cx.cb.maxX
            return if (endSide) cbHi - pos else pos - cbLo
        }

        /** anchor-size(): the anchor's width or height (the property's own axis when not named). */
        private fun sizeOf(a: NNAnchorRect, side: Token?): Double? = when (side) {
            null -> if (vertical(prop)) a.h else a.w
            is Token.Ident -> when (side.name.lowercase()) {
                "width", "inline", "self-inline" -> a.w
                "height", "block", "self-block" -> a.h
                else -> null
            }
            else -> null
        }
    }

    /** A value that holds an anchor function (the converter keeps it as text). */
    fun isAnchored(v: NNStyleValue?): Boolean = v?.keyword?.let { it.contains("anchor(") || it.contains("anchor-size(") } == true

}

/** `position-area` (§3.1): the tracks of the 3 × 3 grid an area spans on each axis (0 start, 1 the anchor's, 2 end). */
data class NNAnchorArea(var x: IntRange, var y: IntRange) {
    private enum class Axis { X, Y, EITHER }

    /** The area's rectangle: the grid's lines are the containing block's edges (or the anchor's, when beyond them) and
     *  the anchor's edges. */
    fun rect(cb: NNAnchorRect, a: NNAnchorRect): NNAnchorRect {
        val lx = doubleArrayOf(minOf(cb.x, a.x), a.x, a.maxX, maxOf(cb.maxX, a.maxX))
        val ly = doubleArrayOf(minOf(cb.y, a.y), a.y, a.maxY, maxOf(cb.maxY, a.maxY))
        return NNAnchorRect(lx[x.first], ly[y.first], lx[x.last + 1] - lx[x.first], ly[y.last + 1] - ly[y.first])
    }

    val text: String get() {
        fun k(r: IntRange, s: String, e: String) = when (r.first to r.last) {
            0 to 0 -> s; 2 to 2 -> e; 1 to 1 -> "center"; 0 to 1 -> "span-$s"; 1 to 2 -> "span-$e"; else -> "span-all"
        }
        return "${k(y, "top", "bottom")} ${k(x, "left", "right")}"
    }

    companion object {
        private val STARTISH = setOf("left", "x-start", "inline-start", "self-x-start", "self-inline-start", "top", "y-start", "block-start", "self-y-start", "self-block-start", "start", "self-start")
        private val ENDISH = setOf("right", "x-end", "inline-end", "self-x-end", "self-inline-end", "bottom", "y-end", "block-end", "self-y-end", "self-block-end", "end", "self-end")
        private val XS = setOf("left", "right", "x-start", "x-end", "inline-start", "inline-end", "self-x-start", "self-x-end", "self-inline-start", "self-inline-end")
        private val YS = setOf("top", "bottom", "y-start", "y-end", "block-start", "block-end", "self-y-start", "self-y-end", "self-block-start", "self-block-end")

        private fun keyword(w: String): Pair<Axis, IntRange>? {
            val span = w.startsWith("span-")
            val k = if (span) w.substring(5) else w
            if (k == "all") return if (span) Axis.EITHER to 0..2 else null
            val axis = if (k in XS) Axis.X else if (k in YS) Axis.Y else Axis.EITHER
            if (k == "center") return if (span) null else Axis.EITHER to 1..1
            if (k in STARTISH) return axis to (if (span) 0..1 else 0..0)
            if (k in ENDISH) return axis to (if (span) 1..2 else 2..2)
            return null
        }

        /** One or two area keywords (`top`, `block-end span-inline-end`); null for `none` or an invalid value. */
        fun parse(text: String): NNAnchorArea? {
            val w = text.lowercase().split(' ').filter { it.isNotEmpty() }
            if (w.isEmpty() || w.size > 2 || w == listOf("none")) return null
            val parsed = w.mapNotNull(::keyword)
            if (parsed.size != w.size) return null
            if (parsed.size == 1) {
                val (a, r) = parsed[0]
                return when (a) { Axis.X -> NNAnchorArea(r, 0..2); Axis.Y -> NNAnchorArea(0..2, r); Axis.EITHER -> NNAnchorArea(r, r) }
            }
            val (a1, r1) = parsed[0]
            val (a2, r2) = parsed[1]
            return when {
                a1 == Axis.X && a2 != Axis.X || a1 == Axis.EITHER && a2 == Axis.Y -> NNAnchorArea(r1, r2)
                a1 == Axis.Y && a2 != Axis.Y || a1 == Axis.EITHER && a2 != Axis.Y -> NNAnchorArea(r2, r1)
                else -> null // two keywords of one axis
            }
        }

        /** The `normal` self-alignment an area gives an axis: towards the anchor (start / end), centred in the anchor's
         *  track, anchor-centred when it spans all three. */
        fun alignment(r: IntRange) = when (r.first to r.last) {
            0 to 0, 0 to 1 -> "end"
            2 to 2, 1 to 2 -> "start"
            1 to 1 -> "center"
            else -> "anchor-center"
        }
    }
}

/** The try tactics and option declarations (§5.1, §5.2): which properties a position option sets. */
object NNAnchorTry {
    val props = listOf(NNProp.top, NNProp.right, NNProp.bottom, NNProp.left, NNProp.marginTop, NNProp.marginRight, NNProp.marginBottom, NNProp.marginLeft,
        NNProp.width, NNProp.height, NNProp.minWidth, NNProp.minHeight, NNProp.maxWidth, NNProp.maxHeight, NNProp.alignSelf, NNProp.justifySelf,
        NNProp.positionArea, NNProp.positionAnchor)

    /** The declarations of option `text` over `base` (an area, `--rule` and / or tactics); null when it names no rule. */
    fun apply(text: String, base: Map<NNProp, NNStyleValue>, rules: Map<String, Map<NNProp, NNStyleValue>>): Map<NNProp, NNStyleValue>? {
        val v = HashMap(base)
        NNAnchorArea.parse(text)?.let { v[NNProp.positionArea] = NNStyleValue.Keyword(it.text); return v }
        val words = text.split(' ').filter { it.isNotEmpty() }
        for (w in words) if (w.startsWith("--")) v.putAll(rules[w] ?: return null)
        for (w in words) when (w) {
            "flip-block", "flip-y" -> flip(v, true)
            "flip-inline", "flip-x" -> flip(v, false)
            "flip-start" -> flipStart(v)
        }
        return v
    }

    private fun swap(v: HashMap<NNProp, NNStyleValue>, a: NNProp, b: NNProp) {
        val x = v[a]; val y = v[b]
        if (y == null) v.remove(a) else v[a] = y
        if (x == null) v.remove(b) else v[b] = x
    }

    private fun flip(v: HashMap<NNProp, NNStyleValue>, vertical: Boolean) {
        val s = if (vertical) NNProp.top else NNProp.left
        val e = if (vertical) NNProp.bottom else NNProp.right
        swap(v, s, e)
        swap(v, if (vertical) NNProp.marginTop else NNProp.marginLeft, if (vertical) NNProp.marginBottom else NNProp.marginRight)
        val sides = if (vertical) mapOf("top" to "bottom", "bottom" to "top", "start" to "end", "end" to "start", "self-start" to "self-end", "self-end" to "self-start")
            else mapOf("left" to "right", "right" to "left", "start" to "end", "end" to "start", "self-start" to "self-end", "self-end" to "self-start")
        for (p in listOf(s, e)) v[p]?.keyword?.let { v[p] = NNStyleValue.Keyword(rewrite(it, sides, true, emptyMap())) }
        val align = if (vertical) NNProp.alignSelf else NNProp.justifySelf
        v[align]?.keyword?.let { a ->
            val m = mapOf("start" to "end", "end" to "start", "self-start" to "self-end", "self-end" to "self-start", "flex-start" to "flex-end", "flex-end" to "flex-start", "left" to "right", "right" to "left")
            v[align] = NNStyleValue.Keyword(m[a] ?: a)
        }
        v[NNProp.positionArea]?.keyword?.let(NNAnchorArea::parse)?.let { area ->
            val r = if (vertical) area.y else area.x
            val flipped = (2 - r.last)..(2 - r.first)
            if (vertical) area.y = flipped else area.x = flipped
            v[NNProp.positionArea] = NNStyleValue.Keyword(area.text)
        }
    }

    private fun flipStart(v: HashMap<NNProp, NNStyleValue>) {
        swap(v, NNProp.top, NNProp.left); swap(v, NNProp.bottom, NNProp.right)
        swap(v, NNProp.marginTop, NNProp.marginLeft); swap(v, NNProp.marginBottom, NNProp.marginRight)
        swap(v, NNProp.width, NNProp.height); swap(v, NNProp.minWidth, NNProp.minHeight); swap(v, NNProp.maxWidth, NNProp.maxHeight)
        swap(v, NNProp.alignSelf, NNProp.justifySelf)
        val sides = mapOf("top" to "left", "left" to "top", "bottom" to "right", "right" to "bottom")
        val sizes = mapOf("width" to "height", "height" to "width", "block" to "inline", "inline" to "block", "self-block" to "self-inline", "self-inline" to "self-block")
        for (p in listOf(NNProp.top, NNProp.left, NNProp.bottom, NNProp.right, NNProp.width, NNProp.height, NNProp.minWidth, NNProp.minHeight, NNProp.maxWidth, NNProp.maxHeight,
            NNProp.marginTop, NNProp.marginLeft, NNProp.marginBottom, NNProp.marginRight)) {
            val k = v[p]
            if (NNAnchorEval.isAnchored(k)) v[p] = NNStyleValue.Keyword(rewrite(k!!.keyword!!, sides, false, sizes))
        }
        v[NNProp.positionArea]?.keyword?.let(NNAnchorArea::parse)?.let { area ->
            val x = area.x; area.x = area.y; area.y = x
            v[NNProp.positionArea] = NNStyleValue.Keyword(area.text)
        }
    }

    /** The side (and size) keywords of every anchor() (anchor-size()) in `text` swapped, before each one's fallback. */
    fun rewrite(text: String, sides: Map<String, String>, flipPercent: Boolean, sizes: Map<String, String>): String {
        val tokens = NNAnchorEval.tokenize(text) ?: return text
        val out = StringBuilder()
        var depth = 0
        class Open(val size: Boolean, val depth: Int, var args: Boolean) // an anchor function open; `args`: its first argument is read
        val stack = ArrayList<Open>()
        var prev: NNAnchorEval.Token? = null
        for (t in tokens) {
            val last = stack.lastOrNull()
            val inArgs = last != null && last.args && last.depth == depth
            val piece = when (t) {
                is NNAnchorEval.Token.Num -> {
                    val n = if (inArgs && flipPercent && t.unit == "%" && last?.size == false) 100 - t.n else t.n
                    (if (n == Math.rint(n) && Math.abs(n) < 1e15) n.toLong().toString() else n.toString()) + t.unit
                }
                is NNAnchorEval.Token.Ident -> if (inArgs) ((if (last?.size == true) sizes else sides)[t.name.lowercase()] ?: t.name) else t.name
                is NNAnchorEval.Token.Fn -> {
                    depth++
                    if (t.name == "anchor" || t.name == "anchor-size") stack.add(Open(t.name == "anchor-size", depth, true))
                    t.name + "("
                }
                NNAnchorEval.Token.Open -> { depth++; "(" }
                NNAnchorEval.Token.Close -> {
                    if (last != null && last.depth == depth) stack.removeAt(stack.size - 1)
                    depth--; ")"
                }
                NNAnchorEval.Token.Comma -> { if (last != null && last.depth == depth) last.args = false; "," }
                is NNAnchorEval.Token.Op -> t.c.toString()
            }
            val spaced = prev != null && t !== NNAnchorEval.Token.Close && t !== NNAnchorEval.Token.Comma && prev !is NNAnchorEval.Token.Fn && prev !== NNAnchorEval.Token.Open
            if (spaced) out.append(' ')
            out.append(piece)
            prev = t
        }
        return out.toString()
    }
}

/** One anchored element's state between passes. */
class NNAnchorState {
    /** The used values the box's Yoga style takes (insets, sizes, margins in px; `auto`). */
    var used: Map<NNProp, NNStyleValue> = emptyMap()
    /** The option chosen (0: the base style), its text (`none` for the base) and the fallbacks list it indexes. */
    var option = 0
    var optionText = "none"
    var lastSuccess: Int? = null
    var fallbacksText = ""
    var hidden = false
    /** A scroll can move it against its anchor (a fixed box; a scroll container between an anchor and its containing
     *  block): the scroll passes place only these. */
    var scrolls = true
}

class NNAnchors {
    /** Elements whose style names anchors, and the positioned ones that use anchor positioning (NNDocument.resolveStyles). */
    private val named = WeakHashMap<NNElement, Boolean>()
    private val states = WeakHashMap<NNElement, NNAnchorState>()
    /** The anchors by name during a pass (built on first use, dropped after it). */
    private var index: HashMap<String, ArrayList<NNElement>>? = null
    /** The anchored elements in tree order as the last full pass found them (a scroll pass keeps it). */
    private var order: List<java.lang.ref.WeakReference<NNElement>> = emptyList()
    /** During one box's placement: an anchor it found sits in a scroll container below its containing block. */
    private var sawScroller = false
    /** How many boxes the last pass placed (the DOM checks). */
    var lastPlaced = 0
        private set

    val isEmpty: Boolean get() = states.isEmpty()

    /** Called when an element's style is set. */
    fun note(el: NNElement, s: NNComputedStyle) {
        if ((s[NNProp.anchorName].keyword ?: "none") != "none") named[el] = true else named.remove(el)
        if (usesAnchors(s)) { if (states[el] == null) states[el] = NNAnchorState() }
        else states.remove(el)?.let { st -> if (st.hidden) el.box?.let { it.anchorHidden = false; it.mark(NNBox.MOUNT_PAINT) } }
    }

    /** `el`'s style with its used anchor values (the box's Yoga style). */
    fun usedStyle(el: NNElement, s: NNComputedStyle): NNComputedStyle {
        val st = states[el] ?: return s
        if (st.used.isEmpty()) return s
        val m = s.copy()
        for ((p, v) in st.used) m[p] = v
        return m
    }

    /** The option an anchored query container's anchor pass chose (`none`: its own style). */
    fun option(el: NNElement): String = states[el]?.optionText ?: "none"

    // MARK: - The pass

    /** After a layout: every anchored box placed again (`scrolled`: after a scroll, only those a scroll can move); true
     *  when a used style changed (the document syncs and lays out once more) or an anchored container's option did (its
     *  dependents restyle). */
    fun update(doc: NNDocument, scrolled: Boolean = false): Boolean {
        if (states.isEmpty()) return false
        index = null
        try { return pass(doc, scrolled) } finally { index = null }
    }

    private fun pass(doc: NNDocument, scrolled: Boolean): Boolean {
        var changed = false
        val els = ArrayList<NNElement>()
        lastPlaced = 0
        if (scrolled) {
            for (r in order) { val e = r.get() ?: continue; if (states[e]?.scrolls == true && doc.isConnected(e)) els.add(e) }
            if (els.isEmpty()) return false
        } else {
            // tree order (one walk of the document; chains of anchored anchors settle in one pass)
            var left = states.size
            fun walk(e: NNElement) {
                if (states.containsKey(e)) { els.add(e); left-- }
                for (c in e.children) { if (left <= 0) break; if (!c.isText) walk(c) }
            }
            doc.root?.let { walk(it) }
            order = els.map { java.lang.ref.WeakReference(it) }
        }
        for (el in els) {
            val st = states[el] ?: continue
            val s = el.style ?: continue
            val box = el.box ?: continue
            if (box.owner !== el || box.layoutFrame[2] < 0f) continue
            sawScroller = false
            lastPlaced++
            val r = place(el, box, s, st, doc)
            st.scrolls = sawScroller || s[NNProp.position].keyword == "fixed" || box.inFixedLayer || crossesScroller(el, containingBlockElement(el))
            if (!same(r.used, st.used)) {
                st.used = r.used
                box.placement = null // synced again (NNDocument.sync)
                changed = true
            }
            if (r.optionText != st.optionText) {
                st.optionText = r.optionText
                if ((s[NNProp.containerType].keyword ?: "").split(' ').contains("anchored")) { doc.markContainerDependents(el); changed = true }
            }
            st.option = r.option
            if (r.hidden != st.hidden) { st.hidden = r.hidden; box.anchorHidden = r.hidden; box.mark(NNBox.MOUNT_PAINT) }
        }
        return changed
    }

    private class Result(val used: Map<NNProp, NNStyleValue>, val option: Int, val optionText: String, val hidden: Boolean)
    private class Option(val index: Int, val text: String, val p: Placed)

    private fun place(el: NNElement, box: NNBox, s: NNComputedStyle, st: NNAnchorState, doc: NNDocument): Result {
        val fixed = s[NNProp.position].keyword == "fixed"
        val cb = containingBlock(box, fixed, doc) ?: return Result(st.used, st.option, st.optionText, st.hidden)
        val base = HashMap<NNProp, NNStyleValue>()
        for (p in NNAnchorTry.props) base[p] = s[p]
        val fallbacks = s[NNProp.positionTryFallbacks].keyword ?: "none"
        if (fallbacks != st.fallbacksText) { st.fallbacksText = fallbacks; st.lastSuccess = null }
        val texts = listOf("none") + (if (fallbacks == "none") emptyList() else fallbacks.split(',').map { it.trim() })
        val rules = doc.styles.positionTry
        val em = s[NNProp.fontSize].number ?: 16.0
        val rem = doc.styles.rem
        val edges = doubleArrayOf((box.insets[0] + box.insets[2]).toDouble(), (box.insets[1] + box.insets[3]).toDouble())
        val natural = doubleArrayOf(minOf(NNIntrinsic.maxContentWidth(box).toDouble(), maxOf(cb.w, 0.0)), box.layoutFrame[3].toDouble())
        val here = docRect(box, doc) ?: NNAnchorRect(0.0, 0.0, 0.0, 0.0)
        var options = ArrayList<Option>()
        for ((i, text) in texts.withIndex()) {
            val decls = (if (i == 0) base else NNAnchorTry.apply(text, base, rules)) ?: continue
            val defaultAnchor = anchorRect(decls[NNProp.positionAnchor]?.keyword ?: "auto", el, doc)
            val lookup: (String?) -> NNAnchorRect? = { name -> if (name == null) defaultAnchor else anchorRect(name, el, doc) }
            options.add(Option(i, text, placed(decls, cb, defaultAnchor, lookup, { el.declarationAttribute(it) }, em, rem, natural, here,
                s[NNProp.boxSizing].keyword != "content-box", edges) { NNIntrinsic.minContentWidth(box).toDouble() }))
        }
        if (options.isEmpty()) return Result(emptyMap(), 0, "none", false)
        // position-try-order: by the size of each option's inset-modified containing block, largest first (stable)
        val order = s[NNProp.positionTryOrder].keyword ?: "normal"
        if (order != "normal") {
            val width = order == "most-width" || order == "most-inline-size"
            options = ArrayList(options.sortedByDescending { if (width) it.p.imcb.w else it.p.imcb.h }) // (sortedBy is stable)
        }
        // the last successful option while it still fits, else the first that fits; none: the last successful (or the first)
        val chosen = options.firstOrNull { it.index == st.lastSuccess && it.p.fits } ?: options.firstOrNull { it.p.fits }
        if (chosen != null) st.lastSuccess = chosen.index
        val pick = chosen ?: options.firstOrNull { it.index == st.lastSuccess } ?: options[0]
        val visibility = s[NNProp.positionVisibility].keyword ?: "anchor-visible"
        var hidden = false
        if (visibility.contains("no-overflow") && chosen == null) hidden = true
        val defaultName = (if (pick.index == 0) base[NNProp.positionAnchor]?.keyword else NNAnchorTry.apply(pick.text, base, rules)?.get(NNProp.positionAnchor)?.keyword) ?: "auto"
        val anchorEl = anchorElement(defaultName, el, doc)
        if (visibility.contains("anchor-valid") && anchorEl == null && pick.p.usesDefault) hidden = true
        if (visibility.contains("anchor-visible") && anchorEl != null && clippedAway(anchorEl, el, fixed, doc)) hidden = true
        return Result(pick.p.used, pick.index, if (pick.index == 0) "none" else pick.text.split(' ').joinToString("/"), hidden)
    }

    class Placed(val used: Map<NNProp, NNStyleValue>, val imcb: NNAnchorRect, val fits: Boolean, val usesDefault: Boolean)

    // MARK: - Geometry

    /** A box's border box in document coordinates: its frames summed up the box tree, inner scroll offsets out; a box
     *  in the fixed layer is placed in the viewport (the page's scroll offset in). */
    fun docRect(box: NNBox, doc: NNDocument): NNAnchorRect? {
        if (box.layoutFrame[2] < 0f) return null
        var x = box.layoutFrame[0].toDouble()
        var y = box.layoutFrame[1].toDouble()
        var cur = box.parentBox
        var last = box
        while (cur != null) {
            x += cur.layoutFrame[0] - doc.innerScrollX(cur)
            y += cur.layoutFrame[1] - doc.innerScrollY(cur)
            last = cur; cur = cur.parentBox
        }
        if (last === doc.positioning.fixedRoot || last === doc.positioning.topRoot || last.inFixedLayer) y += doc.pageScrollTop()
        return NNAnchorRect(x, y, box.layoutFrame[2].toDouble(), box.layoutFrame[3].toDouble())
    }

    private fun viewport(doc: NNDocument) = NNAnchorRect(0.0, doc.pageScrollTop().toDouble(), doc.env.width.toDouble(), doc.env.height)

    /** The containing block's padding box (document coordinates): the viewport for a fixed box, else the box's
     *  absolute containing block (NNBox.absoluteChildrenBlock of its parent; the initial one the viewport's size). */
    private fun containingBlock(box: NNBox, fixed: Boolean, doc: NNDocument): NNAnchorRect? {
        if (fixed || box.inFixedLayer) return viewport(doc)
        val parent = box.parentBox ?: return null
        if (parent.layoutFrame[2] <= 0f || box.inlineBlock != null) return null
        val p = docRect(parent, doc) ?: return null
        val r = parent.absoluteChildrenBlock()
        val place = box.placement
        if (place != null && place.initialBlock) { r[2] = place.viewportWidth.toFloat(); r[3] = place.viewportHeight.toFloat() }
        return NNAnchorRect(r[0] + p.x - doc.innerScrollX(parent), r[1] + p.y - doc.innerScrollY(parent), r[2].toDouble(), r[3].toDouble())
    }

    /** The acceptable anchor element `name` refers to for `positioned` (§2): `auto` / `normal` its implicit anchor (a
     *  popover's invoker), a name the last element in tree order with that anchor-name that is laid out, not the
     *  positioned element or inside it, in its containing block's subtree and in its anchor-scope. */
    fun anchorElement(name: String, positioned: NNElement, doc: NNDocument): NNElement? {
        val a = findAnchor(name, positioned, doc)
        if (a != null && !sawScroller && crossesScroller(a, containingBlockElement(positioned))) sawScroller = true
        return a
    }

    private fun findAnchor(name: String, positioned: NNElement, doc: NNDocument): NNElement? {
        if (name == "auto" || name == "normal") return doc.topLayer.invoker(positioned)
        if (!name.startsWith("--") && !name.startsWith("attr(")) return null
        val wanted = (if (name.startsWith("attr(")) attrName(name, positioned) else name) ?: return null
        val cbEl = containingBlockElement(positioned)
        var best: NNElement? = null
        for (e in candidates(wanted, positioned)) {
            if (e === positioned) continue
            val s = e.style ?: continue
            if (!names(s, e).contains(wanted)) continue
            val b = e.box ?: continue
            if (b.owner !== e || b.layoutFrame[2] < 0f || !doc.isConnected(e) || isAncestor(positioned, e)) continue
            if (cbEl != null && !isAncestor(cbEl, e)) continue
            if (!inScope(e, wanted, positioned)) continue
            val p = s[NNProp.position].keyword
            if ((p == "absolute" || p == "fixed") && !NNStacking.precedes(e, positioned)) continue
            if (best == null || NNStacking.precedes(best, e)) best = e
        }
        return best
    }

    /** The elements that may be `positioned`'s anchor `name`: inside the anchor-scope that covers the name around it (a
     *  list row's own anchors: no scan of every row's), else every element with the name. */
    private fun candidates(name: String, positioned: NNElement): List<NNElement> {
        var cur: NNElement? = positioned
        while (cur != null) {
            if (scopes(cur, name)) {
                val out = ArrayList<NNElement>()
                fun walk(x: NNElement) { if (named.containsKey(x)) out.add(x); for (c in x.children) if (!c.isText) walk(c) }
                walk(cur)
                return out
            }
            cur = cur.parent
        }
        val m = index ?: HashMap<String, ArrayList<NNElement>>().also { m ->
            for (e in named.keys) { val s = e.style ?: continue; for (n in names(s, e)) m.getOrPut(n) { ArrayList() }.add(e) }
            index = m
        }
        return m[name] ?: emptyList()
    }

    fun anchorRect(name: String, positioned: NNElement, doc: NNDocument): NNAnchorRect? =
        anchorElement(name, positioned, doc)?.box?.let { docRect(it, doc) }

    /** `anchor-visible`: the anchor is clipped away by a clipping box between it and the positioned box's containing
     *  block (an overflow other than visible; for a fixed box the viewport too). */
    private fun clippedAway(anchor: NNElement, positioned: NNElement, fixed: Boolean, doc: NNDocument): Boolean {
        val box = anchor.box ?: return false
        val v = docRect(box, doc) ?: return false
        var lx = v.x; var hx = v.maxX; var ly = v.y; var hy = v.maxY
        val cbEl = containingBlockElement(positioned)
        var cur = anchor.parent
        while (cur != null && cur !== cbEl) {
            val s = cur.style
            val b = cur.box
            if (s != null && b != null && b.owner === cur) docRect(b, doc)?.let { r ->
                if ((s[NNProp.overflowX].keyword ?: "visible") != "visible") { lx = maxOf(lx, r.x); hx = minOf(hx, r.maxX); if (hx <= lx) return true }
                if ((s[NNProp.overflowY].keyword ?: "visible") != "visible") { ly = maxOf(ly, r.y); hy = minOf(hy, r.maxY); if (hy <= ly) return true }
            }
            cur = cur.parent
        }
        if (fixed || positioned.box?.inFixedLayer == true) {
            val port = viewport(doc)
            if (minOf(hx, port.maxX) <= maxOf(lx, port.x) || minOf(hy, port.maxY) <= maxOf(ly, port.y)) return true
        }
        return false
    }

    /** The nearest ancestor (or the element) whose anchor-scope covers `name` must contain the positioned element too. */
    private fun inScope(anchor: NNElement, name: String, positioned: NNElement): Boolean {
        var cur: NNElement? = anchor
        while (cur != null) {
            if (scopes(cur, name)) return cur === positioned || isAncestor(cur, positioned)
            cur = cur.parent
        }
        return true
    }

    companion object {
        /** A positioned box placed by anchor positioning. */
        fun usesAnchors(s: NNComputedStyle): Boolean {
            if (s.display == "none") return false
            val p = s[NNProp.position].keyword
            if (p != "absolute" && p != "fixed") return false
            if ((s[NNProp.positionArea].keyword ?: "none") != "none" || s[NNProp.justifySelf].keyword == "anchor-center" || s[NNProp.alignSelf].keyword == "anchor-center") return true
            val a = s[NNProp.positionAnchor].keyword
            if (a != null && (a.startsWith("--") || a.startsWith("attr("))) return true
            return NNAnchorTry.props.any { NNAnchorEval.isAnchored(s[it]) }
        }

        /** Equal used values (lengths within 0.01 px: frames read back from layout carry float noise). */
        fun same(a: Map<NNProp, NNStyleValue>, b: Map<NNProp, NNStyleValue>): Boolean {
            if (a.size != b.size) return false
            for ((p, v) in a) {
                val w = b[p] ?: return false
                val x = v.number; val y = w.number
                if (x != null && y != null) { if (Math.abs(x - y) > 0.01) return false } else if (v != w) return false
            }
            return true
        }

        private fun attrArg(t: String) = t.substring(5).substringBefore(')').trim()

        /** `e`'s anchor-scope covers `name`. */
        private fun scopes(e: NNElement, name: String): Boolean {
            val k = e.style?.get(NNProp.anchorScope)?.keyword
            if (k == null || k == "none") return false
            return k == "all" || k.split(',').any { w ->
                val t = w.trim()
                if (t.startsWith("attr(")) e.declarationAttribute(attrArg(t))?.trim() == name else t == name
            }
        }

        private fun attrName(text: String, el: NNElement): String? = el.declarationAttribute(attrArg(text))?.trim()?.takeIf { it.startsWith("--") }

        private fun names(s: NNComputedStyle, e: NNElement): List<String> {
            val k = s[NNProp.anchorName].keyword
            if (k == null || k == "none") return emptyList()
            return k.split(',').mapNotNull { part ->
                val w = part.trim()
                if (w.startsWith("attr(")) e.declarationAttribute(attrArg(w))?.trim() else w
            }
        }

        /** An element between `e` and `cb` (the initial containing block when null; the root and <body> left out: their
         *  overflow is the viewport's) that clips or scrolls its content. */
        fun crossesScroller(e: NNElement, cb: NNElement?): Boolean {
            var cur = e.parent
            while (cur != null && cur !== cb && cur.parent != null && cur.tag != "body") {
                val s = cur.style
                if (s != null && ((s[NNProp.overflowX].keyword ?: "visible") != "visible" || (s[NNProp.overflowY].keyword ?: "visible") != "visible")) return true
                cur = cur.parent
            }
            return false
        }

        fun isAncestor(a: NNElement, e: NNElement): Boolean {
            var cur = e.parent
            while (cur != null) { if (cur === a) return true; cur = cur.parent }
            return false
        }

        /** The element whose box is an absolute box's containing block (null: the initial one), a fixed box's: null. */
        fun containingBlockElement(el: NNElement): NNElement? {
            if (el.style?.get(NNProp.position)?.keyword != "absolute") return null
            var cur = el.parent
            while (cur != null) {
                val s = cur.style
                if (s != null && NNStacking.isContainingBlock(s, cur.parent == null)) return if (cur.parent == null) null else cur
                cur = cur.parent
            }
            return null
        }

        /** One option's used values and whether its margin box fits its inset-modified containing block (§5.3).
         *  `natural`: the box's max-content width (at most the containing block's) and laid-out height; `here`: its
         *  border box now (its static position); `edges`: its horizontal and vertical padding + border; `minWidth`: its
         *  min-content width (asked only when the max-content one does not fit). */
        fun placed(d: Map<NNProp, NNStyleValue>, cb: NNAnchorRect, defaultAnchor: NNAnchorRect?, lookup: (String?) -> NNAnchorRect?,
                   attr: (String) -> String?, em: Double, rem: Double, natural: DoubleArray, here: NNAnchorRect,
                   borderBox: Boolean, edges: DoubleArray, minWidth: () -> Double = { 0.0 }): Placed {
            val areaText = d[NNProp.positionArea]?.keyword ?: "none"
            val area = if (defaultAnchor == null) null else NNAnchorArea.parse(areaText)
            val region = area?.rect(cb, defaultAnchor!!) ?: cb
            val used = HashMap<NNProp, NNStyleValue>()
            var usesDefault = area != null
            val cx = NNAnchorEval.Context(region, { name -> if (name == null) usesDefault = true; lookup(name) }, attr, em, rem)
            fun resolve(p: NNProp): NNStyleValue {
                val v = d[p] ?: NNProp.initial[p.ordinal]
                if (!NNAnchorEval.isAnchored(v)) return v
                NNAnchorEval.length(v.keyword!!, p, cx)?.let { return NNStyleValue.Num(it) }
                // invalid at computed-value time: as `unset` (insets and sizes auto, max sizes none, margins 0)
                return when (p) {
                    NNProp.maxWidth, NNProp.maxHeight -> NNStyleValue.Keyword("none")
                    NNProp.marginTop, NNProp.marginRight, NNProp.marginBottom, NNProp.marginLeft -> NNStyleValue.Num(0.0)
                    else -> NNStyleValue.Keyword("auto")
                }
            }
            var fits = true
            var ix = 0.0; var iy = 0.0; var iw = 0.0; var ih = 0.0
            for (vertical in booleanArrayOf(false, true)) {
                val sP = if (vertical) NNProp.top else NNProp.left
                val eP = if (vertical) NNProp.bottom else NNProp.right
                val msP = if (vertical) NNProp.marginTop else NNProp.marginLeft
                val meP = if (vertical) NNProp.marginBottom else NNProp.marginRight
                val szP = if (vertical) NNProp.height else NNProp.width
                val minP = if (vertical) NNProp.minHeight else NNProp.minWidth
                val maxP = if (vertical) NNProp.maxHeight else NNProp.maxWidth
                val alP = if (vertical) NNProp.alignSelf else NNProp.justifySelf
                val lo = if (vertical) region.y else region.x
                val hi = if (vertical) region.maxY else region.maxX
                val cbLo = if (vertical) cb.y else cb.x
                val basis = hi - lo
                fun px(v: NNStyleValue, b: Double = basis): Double? = when (v) { is NNStyleValue.Num -> v.value; is NNStyleValue.Percent -> v.value / 100 * b; else -> null }
                val sV = resolve(sP); val eV = resolve(eP); val msV = resolve(msP); val meV = resolve(meP)
                val szV = resolve(szP); val minV = resolve(minP); val maxV = resolve(maxP)
                var sIn = px(sV); var eIn = px(eV)
                if (area != null) { sIn = sIn ?: 0.0; eIn = eIn ?: 0.0 } // auto insets are 0 in an area
                val ms = px(msV, cb.w) ?: 0.0
                val me = px(meV, cb.w) ?: 0.0
                val ilo = lo + (sIn ?: 0.0)
                val ihi = hi - (eIn ?: 0.0)
                val edge = if (vertical) edges[1] else edges[0]
                val toBorder = { x: Double -> if (borderBox) x else x + edge } // a used size in the box's box-sizing → its border box
                val fromBorder = { x: Double -> if (borderBox) x else maxOf(0.0, x - edge) }
                var size = px(szV)?.let(toBorder)
                px(minV)?.let(toBorder)?.let { m -> size = size?.let { maxOf(it, m) } }
                px(maxV)?.let(toBorder)?.let { m -> size = size?.let { minOf(it, m) } }
                val measured = if (vertical) natural[1] else natural[0]
                val alignText = d[alP]?.keyword ?: "normal"
                val unsafe = alignText.startsWith("unsafe ")
                var align = alignText.replace("unsafe ", "").replace("safe ", "")
                if (align == "auto" || align == "normal") align = area?.let { NNAnchorArea.alignment(if (vertical) it.y else it.x) } ?: "normal"
                if (align in setOf("self-start", "flex-start", "left", "top")) align = "start"
                if (align in setOf("self-end", "flex-end", "right", "bottom")) align = "end"
                val aligned = align in setOf("start", "end", "center", "anchor-center") || align == "stretch" && area != null
                var pos: Double
                val sz: Double
                if (!aligned) {
                    // the insets as written (Yoga places the box): both set with an auto size stretch it between them
                    sz = size ?: if (sIn != null && eIn != null) maxOf(0.0, ihi - ilo - ms - me) else measured
                    pos = if (sIn != null) lo + sIn + ms else if (eIn != null) hi - eIn - me - sz else if (vertical) here.y else here.x
                    used[sP] = sV; used[eP] = eV
                    if (area != null) { used[sP] = NNStyleValue.Num(sIn!! + lo - cbLo); used[eP] = NNStyleValue.Num(eIn!! + (if (vertical) cb.maxY else cb.maxX) - hi) }
                    val s0 = size
                    if (s0 != null && NNAnchorEval.isAnchored(d[szP])) used[szP] = NNStyleValue.Num(fromBorder(s0)) else if (szV != (d[szP] ?: NNProp.initial[szP.ordinal])) used[szP] = szV
                } else {
                    val avail = maxOf(0.0, ihi - ilo - ms - me)
                    // an auto size: fit-content across (min(max-content, max(min-content, the room)): CSS 2.1 §10.3.7), the
                    // content's height down; neither is cut to the room: a box that does not fit takes another option or is
                    // shifted (below)
                    sz = size ?: if (align == "stretch") avail else {
                        var z = if (vertical || measured <= avail) measured else maxOf(avail, minOf(measured, minWidth()))
                        px(maxV)?.let(toBorder)?.let { z = minOf(z, it) } // (a percentage of the area's size)
                        px(minV)?.let(toBorder)?.let { z = maxOf(z, it) }
                        z
                    }
                    pos = when (align) {
                        "start", "stretch" -> ilo + ms
                        "end" -> ihi - me - sz
                        "center" -> (ilo + ihi) / 2 - sz / 2
                        else -> if (defaultAnchor != null) { // anchor-center: on the default anchor's centre, kept inside its containing block when it fits
                            usesDefault = true
                            val c = (if (vertical) defaultAnchor.midY else defaultAnchor.midX) - sz / 2
                            if (sz <= avail) minOf(maxOf(c, ilo + ms), ihi - me - sz) else c
                        } else (ilo + ihi) / 2 - sz / 2
                    }
                    used[sP] = NNStyleValue.Num(pos - ms - cbLo)
                    used[eP] = NNStyleValue.Keyword("auto")
                    if (size != null || align == "stretch") used[szP] = NNStyleValue.Num(fromBorder(sz))
                    else if (!vertical) {
                        // fit-content: the width at most that (a content-sized height is the content's)
                        val cap = fromBorder(maxOf(avail, sz))
                        used[maxP] = NNStyleValue.Num(px(maxV)?.let { minOf(it, cap) } ?: cap)
                    } else px(maxV)?.let { used[maxP] = NNStyleValue.Num(it) }
                }
                if (px(msV, cb.w) != null || NNAnchorEval.isAnchored(d[msP]) || area != null) used[msP] = NNStyleValue.Num(ms)
                if (px(meV, cb.w) != null || NNAnchorEval.isAnchored(d[meP]) || area != null) used[meP] = NNStyleValue.Num(me)
                for (p in listOf(minP, maxP)) if (used[p] == null && NNAnchorEval.isAnchored(d[p])) {
                    val r = resolve(p)
                    used[p] = px(r)?.let { NNStyleValue.Num(fromBorder(toBorder(it))) } ?: r
                }
                // the margin box within the inset-modified containing block (a box at its static position fits there)
                val staticAxis = !aligned && sIn == null && eIn == null
                val overflows = pos - ms < ilo - 0.5 || pos + sz + me > ihi + 0.5
                if (!staticAxis && overflows) fits = false
                // the default overflow alignment: an aligned box that overflows its inset-modified containing block is shifted
                // into its containing block (with an area: the grid, which takes in an anchor beyond it) as little as it
                // takes, or to its start when it is larger (§3.1, Position 3 §4.4; Chrome); not when `unsafe`
                if (aligned && overflows && !unsafe) {
                    var bLo = cbLo
                    var bHi = if (vertical) cb.maxY else cb.maxX
                    if (area != null && defaultAnchor != null) {
                        bLo = minOf(bLo, if (vertical) defaultAnchor.y else defaultAnchor.x); bHi = maxOf(bHi, if (vertical) defaultAnchor.maxY else defaultAnchor.maxX)
                    }
                    pos = if (sz + ms + me <= bHi - bLo + 0.5) minOf(maxOf(pos, bLo + ms), bHi - me - sz) else bLo + ms
                    used[sP] = NNStyleValue.Num(pos - ms - cbLo)
                }
                if (vertical) { iy = ilo; ih = maxOf(0.0, ihi - ilo) } else { ix = ilo; iw = maxOf(0.0, ihi - ilo) }
            }
            return Placed(used, NNAnchorRect(ix, iy, iw, ih), fits, usesDefault)
        }
    }
}

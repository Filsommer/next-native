// Port of ios/Runtime/Style/NNStyleValue.swift (lockstep:).
// Values of the style table (schema v1) and of computed styles. Stdlib + java.* only so
// the resolver is testable on the host JVM (android/tests).

package dev.nextnative.style

import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNSwift

/** A color as emitted by the converter: sRGB `#rrggbb[aa]` or Display P3 `{"p3":[r,g,b,a]}`; components 0…1. */
class NNColor(
    @JvmField val r: Double,
    @JvmField val g: Double,
    @JvmField val b: Double,
    @JvmField val a: Double = 1.0,
    @JvmField val displayP3: Boolean = false,
) {
    fun copy(r: Double = this.r, g: Double = this.g, b: Double = this.b, a: Double = this.a, displayP3: Boolean = this.displayP3) =
        NNColor(r, g, b, a, displayP3)

    override fun equals(other: Any?): Boolean =
        other is NNColor && other.r == r && other.g == g && other.b == b && other.a == a && other.displayP3 == displayP3

    override fun hashCode(): Int {
        fun h(d: Double) = if (d == 0.0) 0 else d.hashCode()
        return (((h(r) * 31 + h(g)) * 31 + h(b)) * 31 + h(a)) * 31 + displayP3.hashCode()
    }

    override fun toString() = "NNColor(r: $r, g: $g, b: $b, a: $a${if (displayP3) ", displayP3" else ""})"

    companion object {
        val clear = NNColor(0.0, 0.0, 0.0, 0.0)
        val black = NNColor(0.0, 0.0, 0.0)
        val white = NNColor(1.0, 1.0, 1.0)

        /** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`. */
        fun fromHex(hex: String): NNColor? {
            if (!hex.startsWith("#")) return null
            var h = hex.substring(1)
            if (h.length == 3 || h.length == 4) h = h.map { "$it$it" }.joinToString("")
            if (h.length != 6 && h.length != 8) return null
            val v = NNSwift.uint64(h, 16) ?: return null
            val full = if (h.length == 8) v else (v shl 8) or 0xFF
            return NNColor(((full ushr 24) and 0xFF) / 255.0, ((full ushr 16) and 0xFF) / 255.0,
                ((full ushr 8) and 0xFF) / 255.0, (full and 0xFF) / 255.0)
        }

        /** CSS color text at runtime (inline styles, SVG presentation attributes and files): hex, `rgb()`/`rgba()`,
         *  `color(display-p3|srgb r g b / a)`, `transparent`, the 148 named colors ([namedColors]: the one table for CSS
         *  and SVG, checked against lightningcss by the converter's tests), and through [NNCSSText.color] `hsl()`, `hwb()`,
         *  `lab()`/`lch()`, `oklab()`/`oklch()`, `color(srgb-linear|xyz|xyz-d50|xyz-d65 …)` and `color-mix()` (one with
         *  `currentcolor` is the resolver's: `parse`). */
        fun fromCss(css: String): NNColor? {
            val s = NNSwift.trimWhitespaces(css).lowercase()
            if (s.startsWith("#")) return fromHex(s)
            if (s.startsWith("color(display-p3 ") || s.startsWith("color(srgb ")) {
                val parts = NNSwift.split(s.substring(6).takeWhile { it != ')' }) { it == ' ' || it == '/' }
                if (parts.size < 4) return null
                val n = parts.drop(1).mapNotNull { if (it.endsWith("%")) NNSwift.double(it.dropLast(1))?.let { v -> v / 100 } else NNSwift.double(it) }
                if (n.size < 3) return null
                return NNColor(n[0], n[1], n[2], if (n.size > 3) n[3] else 1.0, parts[0] == "display-p3")
            }
            // (`rgb(from …)` and `none` channels: the tokenized path below)
            if (s.startsWith("rgb") && !s.contains("from") && !s.contains("none")) {
                val inner = s.dropWhile { it != '(' }.drop(1).takeWhile { it != ')' }
                val nums = NNSwift.split(inner) { it == ',' || it == ' ' || it == '/' }.mapNotNull { part ->
                    if (part.endsWith("%")) NNSwift.double(part.dropLast(1))?.let { it / 100 * 255 } else NNSwift.double(part)
                }
                if (nums.size < 3) return null
                val alpha = if (nums.size > 3) (if (nums[3] > 1) nums[3] / 255 else nums[3]) else 1.0
                fun channel(v: Double) = Math.min(Math.max(v, 0.0), 255.0) / 255 // clamped (CSS Color 4 §5.1)
                return NNColor(channel(nums[0]), channel(nums[1]), channel(nums[2]), Math.min(Math.max(alpha, 0.0), 1.0))
            }
            if (s == "transparent") return clear
            namedColors[s]?.let { return it }
            // `hsl()`, `hwb()`, `lab()`, `lch()`, `oklch()`, `oklab()`, `color()`, `color-mix()`: as runtime CSS text reads them
            if (!s.startsWith("rgb") && !s.startsWith("hsl") && !s.startsWith("hwb") && !s.startsWith("okl") && !s.startsWith("lab(") && !s.startsWith("lch(")
                && !s.startsWith("color(") && !s.startsWith("color-mix(")) return null
            if (s.contains("currentcolor")) return null
            val t = NNCSSText.tokenize(s).firstOrNull()?.singleOrNull() ?: return null
            return NNCSSText.color(t, clear)
        }
    }
}

/** One declared or computed value. Strings from the table are classified once at load time. */
sealed class NNStyleValue {
    /** CSS px (== Android dp) for lengths; a plain number for unitless properties (opacity, flexGrow, fontWeight…). */
    class Num(@JvmField val value: Double) : NNStyleValue() {
        override fun equals(other: Any?) = other is Num && other.value == value
        override fun hashCode() = if (value == 0.0) 0 else value.hashCode()
        override fun toString() = "number(${NNSwift.description(value)})"
    }
    class Percent(@JvmField val value: Double) : NNStyleValue() {
        override fun equals(other: Any?) = other is Percent && other.value == value
        override fun hashCode() = if (value == 0.0) 1 else value.hashCode() + 1
        override fun toString() = "percent(${NNSwift.description(value)})"
    }
    class Em(@JvmField val value: Double) : NNStyleValue() {
        override fun equals(other: Any?) = other is Em && other.value == value
        override fun hashCode() = if (value == 0.0) 2 else value.hashCode() + 2
        override fun toString() = "em(${NNSwift.description(value)})"
    }
    /** `rem`: of the root element's font size (NNStyleTable.rem), resolved as the element computes (a table whose rem the
     *  converter left to the runtime: `remRuntime`; inline styles). */
    class Rem(@JvmField val value: Double) : NNStyleValue() {
        override fun equals(other: Any?) = other is Rem && other.value == value
        override fun hashCode() = if (value == 0.0) 3 else value.hashCode() + 3
        override fun toString() = "rem(${NNSwift.description(value)})"
    }
    /** `vh/dvh/svh/lvh` (height = true) or `vw` units, in percent of the viewport. */
    class Viewport(@JvmField val value: Double, @JvmField val height: Boolean) : NNStyleValue() {
        override fun equals(other: Any?) = other is Viewport && other.value == value && other.height == height
        override fun hashCode() = (if (value == 0.0) 0 else value.hashCode()) * 2 + (if (height) 1 else 0)
        override fun toString() = "viewport(${NNSwift.description(value)}, height: $height)"
    }
    /** Unitless `line-height` ("1.5"): inherited as the multiplier. */
    class Multiplier(@JvmField val value: Double) : NNStyleValue() {
        override fun equals(other: Any?) = other is Multiplier && other.value == value
        override fun hashCode() = if (value == 0.0) 3 else value.hashCode() + 3
        override fun toString() = "multiplier(${NNSwift.description(value)})"
    }
    data class Color(val value: NNColor) : NNStyleValue()
    /** `auto`, `none`, `normal`, `block`, `inherit`, `initial`, `currentColor`, `calc(…)`, `env(…)`, font names… */
    data class Keyword(val value: String) : NNStyleValue()
    data class Lst(val items: List<NNStyleValue>) : NNStyleValue()
    data class Obj(val members: Map<String, NNStyleValue>) : NNStyleValue()
    /** A composed value (`{"$css": …}`): CSS text over element-local vars, finished after the cascade (NNCSSText). */
    data class Template(val text: String) : NNStyleValue()

    val number: Double? get() = (this as? Num)?.value
    val keyword: String? get() = (this as? Keyword)?.value
    val color: NNColor? get() = (this as? Color)?.value
    val list: List<NNStyleValue>? get() = (this as? Lst)?.items

    companion object {
        /** `font-size: math`'s factor for a math-depth `steps` below the parent's (negative: above): 0.71 per step, the
         *  scale-down of a font without a MATH table (MathML Core §3.3), multiplied out (NNStyleValue.swift mathScale). */
        fun mathScale(steps: Double): Double {
            var f = 1.0
            repeat(minOf(kotlin.math.abs(steps).toInt(), 64)) { f *= 0.71 }
            return if (steps < 0) 1 / f else f
        }

        /** Classifies a JSON value from the style table (or an inline style) for `prop`. */
        fun decode(json: Any?, prop: NNProp?): NNStyleValue? = when (json) {
            is Double, is Boolean -> Num(NNJSON.asDouble(json)!!)
            is Number -> Num(json.toDouble())
            is String -> parse(json, prop)
            // `quotes`' marks are strings as written: "1" "9" are no numbers, " " no white space to trim (the Swift twin's)
            is List<*> -> Lst(json.mapNotNull { if (prop == NNProp.quotes && it is String) Keyword(it) else decode(it, null) })
            is Map<*, *> -> {
                @Suppress("UNCHECKED_CAST")
                val o = json as Map<String, Any?>
                val p3 = NNJSON.asDoubleList(o["p3"])
                val css = o["\$css"] as? String
                when {
                    p3 != null && p3.size == 4 -> Color(NNColor(p3[0], p3[1], p3[2], p3[3], true))
                    css != null -> Template(css)
                    else -> {
                        val members = LinkedHashMap<String, NNStyleValue>()
                        for ((k, v) in o) decode(v, null)?.let { members[k] = it }
                        Obj(members)
                    }
                }
            }
            else -> null
        }

        fun parse(raw: String, prop: NNProp?): NNStyleValue {
            val s = NNSwift.trimWhitespaces(raw)
            if (s.startsWith("#")) NNColor.fromHex(s)?.let { return Color(it) }
            if (s == "transparent") return Color(NNColor.clear)
            if (prop?.isColor == true) NNColor.fromCss(s)?.let { return Color(it) }
            // an inline `color-mix(in srgb, currentcolor 50%, transparent)`: finished per element, from its color
            if (prop?.isColor == true && s.startsWith("color-mix(", ignoreCase = true) && s.contains("currentcolor", ignoreCase = true)) {
                return Template(s.lowercase())
            }
            if (prop == NNProp.lineHeight || prop == NNProp.tabSize) NNSwift.double(s)?.let { return Multiplier(it) }
            // `overlay`: a legacy value alias of `auto` (CSS Overflow 3 §3.1), as the converter types it
            if ((prop == NNProp.overflowX || prop == NNProp.overflowY) && s.equals("overlay", ignoreCase = true)) return Keyword("auto")
            number(s, "px")?.let { return Num(it) }
            if (prop == NNProp.opacity) number(s, "%")?.let { return Num(it / 100) }
            number(s, "%")?.let { return Percent(it) }
            number(s, "rem")?.let { return Rem(it) }
            number(s, "em")?.let { return Em(it) }
            for ((unit, px) in NNCSSText.ABSOLUTE_UNITS) number(s, unit)?.let { return Num(it * px) } // 4cm, 12pt
            for (unit in arrayOf("dvh", "svh", "lvh", "vh")) number(s, unit)?.let { return Viewport(it, true) }
            for (unit in arrayOf("dvw", "svw", "lvw", "vw")) number(s, unit)?.let { return Viewport(it, false) }
            NNSwift.double(s)?.let { return Num(it) }
            // a box length's, or a list item's (\`transform-origin: calc(50% + 50px) …\`: NNTransform.length adds the parts)
            if (s.startsWith("calc(") && (prop == null || NNProp.percentLengths.contains(prop) || prop == NNProp.textIndent || prop == NNProp.verticalAlign)) mixedLength(s)?.let { return it }
            return Keyword(s)
        }

        /** `calc(100% + -32px)` (the converter's form of a %/px sum; also `-`): `.list([.percent, .number])`, which NNYoga
         *  resolves against the containing block. With rem: a runtime length (NNEnvLength), of the root's font size. */
        private fun mixedLength(s: String): NNStyleValue? {
            if (s.length < 6) return null // a lone `calc(` (Swift's dropFirst(5).dropLast() is empty)
            val inner = s.substring(5, s.length - 1).replace(" - ", " + -")
            var percent = 0.0
            var px = 0.0
            var typed = false
            for (term in inner.split(" + ")) {
                val t = NNSwift.trimWhitespaces(term)
                val pc = number(t, "%")
                if (pc != null) { percent += pc; typed = true; continue }
                px += number(t, "px") ?: return null
            }
            // `calc(0% + 40px)`: a percentage that cancelled keeps the type (NNEnvLength's Length.typed)
            return if (percent == 0.0 && !typed) Num(px) else if (px == 0.0 && percent != 0.0) Percent(percent) else Lst(listOf(Percent(percent), Num(px)))
        }

        private fun number(s: String, suffix: String): Double? {
            if (!s.endsWith(suffix)) return null
            return NNSwift.double(s.substring(0, s.length - suffix.length))
        }
    }
}

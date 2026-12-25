// Port of ios/Runtime/Style/NNCounterStyle.swift (lockstep). Counter styles (CSS Counter Styles 3): how a counter value
// is written, for list markers (`list-style-type`) and `counter()`/`counters()` in `content`. The predefined styles of
// §6 (numeric, alphabetic, additive, cyclic and fixed systems in their scripts) and the page's `@counter-style` rules
// (the converter's table `counterStyles`: system, symbols, additive-symbols, negative, prefix, suffix, range, pad,
// fallback; `extends`) run through one algorithm (§1.4 "generate a counter representation"): out of the style's range,
// or a value its system cannot write, the fallback style writes it (decimal last). The names the spec does not let a
// page redefine (decimal, disc, circle, square, disclosure-open/-closed) stay predefined.

package dev.nextnative.style

import dev.nextnative.model.NNJSON

internal class NNCounterStyle private constructor(
    /** "cyclic", "numeric", "alphabetic", "symbolic", "additive" or "fixed" (with `first`). */
    val system: String,
    val first: Int = 1,
    val symbols: List<String> = emptyList(),
    val additive: List<Pair<Int, String>> = emptyList(),
    val negative: Pair<String, String> = "-" to "",
    val prefix: String = "",
    val suffix: String = ". ",
    /** null: `auto` (the system's range). */
    val range: List<Pair<Long, Long>>? = null,
    val pad: Pair<Int, String> = 0 to "",
    val fallback: String = "decimal",
) {
    private val usesNegative get() = system == "symbolic" || system == "alphabetic" || system == "numeric" || system == "additive"

    private fun inRange(v: Int): Boolean {
        range?.let { r -> return r.any { it.first <= v && v <= it.second } }
        return when (system) {
            "alphabetic", "symbolic" -> v >= 1
            "additive" -> v >= 0
            else -> true
        }
    }

    /** The system's representation of `v` (§3.1), null when it has none (then the fallback writes it). */
    private fun initial(v: Int): String? {
        val n = symbols.size
        when (system) {
            "cyclic" -> return if (n == 0) null else symbols[((v - 1) % n + n) % n]
            "fixed" -> return if (v >= first && v - first < n) symbols[v - first] else null
            "symbolic" -> {
                if (n == 0 || v < 1 || (v - 1) / n >= 60) return null // a UA limit on the repetitions (Blink's)
                return symbols[(v - 1) % n].repeat((v - 1) / n + 1)
            }
            "alphabetic" -> {
                if (n < 2 || v < 1) return null
                var k = v
                val out = ArrayList<String>()
                while (k > 0) { k -= 1; out.add(symbols[k % n]); k /= n }
                return out.reversed().joinToString("")
            }
            "numeric" -> {
                if (n < 2) return null
                if (v == 0) return symbols[0]
                var k = v
                val out = ArrayList<String>()
                while (k > 0) { out.add(symbols[k % n]); k /= n }
                return out.reversed().joinToString("")
            }
            else -> { // additive
                if (v == 0) return additive.firstOrNull { it.first == 0 }?.second
                var k = v
                val out = StringBuilder()
                for ((w, sym) in additive) {
                    if (w <= 0 || w > k) continue
                    val times = k / w
                    if (times > 60) return null
                    repeat(times) { out.append(sym) }
                    k -= w * times
                    if (k == 0) return out.toString()
                }
                return null
            }
        }
    }

    companion object {
        /** The page's `@counter-style` rules by name (NNStyleTable: every table read adds its own). Concurrent: nn-core
         *  reads them while an OTA prepare's dry run reads a table on its own thread (iOS: `authorLock`). */
        @JvmStatic val author = java.util.concurrent.ConcurrentHashMap<String, NNCounterStyle>()

        /** The counter style named `name` (a page's, else a predefined one, else null). */
        fun named(name: String): NNCounterStyle? {
            if (name !in FIXED_NAMES) author[name]?.let { return it }
            return PREDEFINED[name.lowercase()]
        }

        /** `value` in the style `name` (`counter()`'s text: no prefix or suffix); an unknown style is decimal. */
        fun text(name: String, value: Int): String = represent(named(name) ?: DECIMAL, value, 0)

        /** A list marker's text: the style's prefix, `value` in it, its suffix (an unknown style is decimal). */
        fun marker(name: String, value: Int): String {
            val s = named(name) ?: DECIMAL
            return s.prefix + represent(s, value, 0) + s.suffix
        }

        /** Grapheme clusters, as `pad` counts them (CSS Counter Styles 3 §3.1.7; Swift's String.count). */
        private fun graphemes(t: String): Int {
            if (t.all { it.code < 0x300 }) return t.length // (no combining marks or surrogates: one per char)
            val it = java.text.BreakIterator.getCharacterInstance().apply { setText(t) }
            var n = 0
            while (it.next() != java.text.BreakIterator.DONE) n++
            return n
        }

        private fun represent(s: NNCounterStyle, value: Int, depth: Int): String {
            val fall = { represent(if (depth < 8) named(s.fallback) ?: DECIMAL else DECIMAL, value, depth + 1) }
            if (!s.inRange(value)) return fall()
            val negative = value < 0 && s.usesNegative
            var out = s.initial(if (negative) -value else value) ?: return fall()
            val count = graphemes(out) + if (negative) graphemes(s.negative.first) + graphemes(s.negative.second) else 0
            if (s.pad.first > count) out = s.pad.second.repeat(s.pad.first - count) + out
            return if (negative) s.negative.first + out + s.negative.second else out
        }

        /**
         * Defines the page's `@counter-style` rules (§3, the converter's table `counterStyles`): a rule extending another
         * of the page's waits until that one is defined, whatever their order; the members of an `extends` cycle, and a
         * rule extending a name no style has, extend decimal.
         */
        fun define(rules: Map<String, Map<String, Any?>>) {
            fun base(o: Map<String, Any?>): String? {
                val words = (NNJSON.asString(o["system"]) ?: return null).split(' ').filter { it.isNotEmpty() }
                return if (words.size == 2 && words[0] == "extends") words[1] else null
            }
            // a pending base that the page may define (a fixed name is always the predefined one)
            fun waitsOn(name: String, pending: Map<String, Map<String, Any?>>): String? {
                val b = base(pending.getValue(name)) ?: return null
                return if (b != name && b !in FIXED_NAMES && b in pending) b else null
            }
            val pending = HashMap(rules)
            while (pending.isNotEmpty()) {
                var ready = pending.keys.filter { waitsOn(it, pending) == null }
                var cycle = false
                if (ready.isEmpty()) {
                    // every rule waits on another: the members of a cycle extend decimal, those extending them wait on
                    ready = pending.keys.filter { name ->
                        var n = name
                        (0 until pending.size).any { n = waitsOn(n, pending)!!; n == name }
                    }
                    cycle = true
                }
                for (name in ready) fromJSON(pending.getValue(name), name, cycle)?.let { author[name] = it }
                for (name in ready) pending.remove(name)
            }
        }

        /** A `@counter-style` rule of the converter's table; `extends` takes the named style's descriptors first. */
        fun fromJSON(json: Map<String, Any?>, name: String, extendsDecimal: Boolean = false): NNCounterStyle? {
            val words = (NNJSON.asString(json["system"]) ?: "symbolic").split(' ').filter { it.isNotEmpty() }
            val base: NNCounterStyle? = if (words.firstOrNull() == "extends") {
                if (words.size != 2) return null
                if (extendsDecimal || words[1] == name) DECIMAL else named(words[1]) ?: DECIMAL
            } else null
            val system = base?.system ?: when (words.firstOrNull()) {
                "cyclic", "numeric", "alphabetic", "additive", "fixed" -> words[0]
                else -> "symbolic"
            }
            val first = base?.first ?: if (system == "fixed" && words.size > 1) words[1].toIntOrNull() ?: 1 else 1
            val strings = { v: Any? -> NNJSON.asList(v)?.mapNotNull { it as? String } }
            val symbols = strings(json["symbols"]) ?: base?.symbols ?: emptyList()
            val additive = NNJSON.asList(json["additive"])?.mapNotNull { t ->
                val p = NNJSON.asList(t) ?: return@mapNotNull null
                val w = NNJSON.asInt(p.getOrNull(0))?.toInt() ?: return@mapNotNull null
                val s = p.getOrNull(1) as? String ?: return@mapNotNull null
                if (p.size == 2) w to s else null
            } ?: base?.additive ?: emptyList()
            val negative = strings(json["negative"])?.takeIf { it.isNotEmpty() }?.let { it[0] to (it.getOrNull(1) ?: "") } ?: base?.negative ?: ("-" to "")
            val range = NNJSON.asList(json["range"])?.mapNotNull { t ->
                val p = NNJSON.asList(t) ?: return@mapNotNull null
                if (p.size != 2) null else (NNJSON.asInt(p[0]) ?: Int.MIN_VALUE.toLong()) to (NNJSON.asInt(p[1]) ?: Int.MAX_VALUE.toLong())
            } ?: base?.range
            val pad = NNJSON.asList(json["pad"])?.let { p ->
                val n = NNJSON.asInt(p.getOrNull(0))?.toInt()
                val s = p.getOrNull(1) as? String
                if (p.size == 2 && n != null && s != null) n to s else null
            } ?: base?.pad ?: (0 to "")
            val style = NNCounterStyle(system, first, symbols, additive, negative, NNJSON.asString(json["prefix"]) ?: base?.prefix ?: "",
                NNJSON.asString(json["suffix"]) ?: base?.suffix ?: ". ", range, pad, NNJSON.asString(json["fallback"]) ?: base?.fallback ?: "decimal")
            // a system without the symbols it needs is invalid (§3): the rule does not define the style
            val ok = when (system) {
                "additive" -> additive.isNotEmpty()
                "alphabetic", "numeric" -> symbols.size >= 2
                else -> symbols.isNotEmpty()
            }
            return if (ok) style else null
        }

        /** The names a page cannot redefine (§3: decimal, disc, square, circle, disclosure-open and -closed). */
        private val FIXED_NAMES = setOf("decimal", "disc", "square", "circle", "disclosure-open", "disclosure-closed")
        private fun digits(s: String): List<String> {
            val out = ArrayList<String>()
            var i = 0
            while (i < s.length) { val n = Character.charCount(s.codePointAt(i)); out.add(s.substring(i, i + n)); i += n }
            return out
        }
        private fun simple(system: String, symbols: List<String>, suffix: String = ". ", pad: Int = 0, fallback: String = "decimal") =
            NNCounterStyle(system, 1, symbols, suffix = suffix, pad = if (pad > 0) pad to symbols[0] else 0 to "", fallback = fallback)
        private fun additive(pairs: String, hi: Long, lower: Boolean = false): NNCounterStyle {
            val parts = pairs.split(' ')
            val list = (0 until parts.size - 1 step 2).map { parts[it].toInt() to if (lower) parts[it + 1].lowercase() else parts[it + 1] }
            return NNCounterStyle("additive", additive = list, range = listOf(1L to hi))
        }
        private val DECIMAL = simple("numeric", digits("0123456789"))
        private const val ARMENIAN = "9000 Ք 8000 Փ 7000 Ւ 6000 Ց 5000 Ր 4000 Տ 3000 Վ 2000 Ս 1000 Ռ 900 Ջ 800 Պ 700 Չ 600 Ո 500 Շ 400 Ն 300 Յ 200 Մ 100 Ճ 90 Ղ 80 Ձ 70 Հ 60 Կ 50 Ծ 40 Խ 30 Լ 20 Ի 10 Ժ 9 Թ 8 Ը 7 Է 6 Զ 5 Ե 4 Դ 3 Գ 2 Բ 1 Ա"
        private const val ROMAN = "1000 M 900 CM 500 D 400 CD 100 C 90 XC 50 L 40 XL 10 X 9 IX 5 V 4 IV 1 I"

        /** CSS Counter Styles 3 §6 (the simple predefined styles; the complex CJK and Ethiopic ones are decimal here). */
        val PREDEFINED: Map<String, NNCounterStyle> = HashMap<String, NNCounterStyle>().also { m ->
            m["decimal"] = DECIMAL
            m["decimal-leading-zero"] = simple("numeric", digits("0123456789"), pad = 2)
            for ((name, d) in listOf("arabic-indic" to "٠١٢٣٤٥٦٧٨٩", "bengali" to "০১২৩৪৫৬৭৮৯", "cambodian" to "០១២៣៤៥៦៧៨៩", "khmer" to "០១២៣៤៥៦៧៨៩",
                "devanagari" to "०१२३४५६७८९", "gujarati" to "૦૧૨૩૪૫૬૭૮૯", "gurmukhi" to "੦੧੨੩੪੫੬੭੮੯", "kannada" to "೦೧೨೩೪೫೬೭೮೯",
                "lao" to "໐໑໒໓໔໕໖໗໘໙", "malayalam" to "൦൧൨൩൪൫൬൭൮൯", "mongolian" to "᠐᠑᠒᠓᠔᠕᠖᠗᠘᠙", "myanmar" to "၀၁၂၃၄၅၆၇၈၉",
                "oriya" to "୦୧୨୩୪୫୬୭୮୯", "persian" to "۰۱۲۳۴۵۶۷۸۹", "tamil" to "௦௧௨௩௪௫௬௭௮௯", "telugu" to "౦౧౨౩౪౫౬౭౮౯",
                "thai" to "๐๑๒๓๔๕๖๗๘๙", "tibetan" to "༠༡༢༣༤༥༦༧༨༩")) {
                m[name] = simple("numeric", digits(d))
            }
            m["cjk-decimal"] = simple("numeric", digits("〇一二三四五六七八九"), suffix = "、")
            m["lower-roman"] = additive(ROMAN, 3999, lower = true)
            m["upper-roman"] = additive(ROMAN, 3999)
            m["armenian"] = additive(ARMENIAN, 9999)
            m["upper-armenian"] = m["armenian"]!!
            m["lower-armenian"] = additive(ARMENIAN, 9999, lower = true)
            m["georgian"] = additive("10000 ჵ 9000 ჰ 8000 ჯ 7000 ჴ 6000 ხ 5000 ჭ 4000 წ 3000 ძ 2000 ც 1000 ჩ 900 შ 800 ყ 700 ღ 600 ქ 500 ფ 400 ჳ 300 ტ 200 ს 100 რ 90 ჟ 80 პ 70 ო 60 ჲ 50 ნ 40 მ 30 ლ 20 კ 10 ი 9 თ 8 ჱ 7 ზ 6 ვ 5 ე 4 დ 3 გ 2 ბ 1 ა", 19999)
            m["hebrew"] = additive("10000 י׳ 9000 ט׳ 8000 ח׳ 7000 ז׳ 6000 ו׳ 5000 ה׳ 4000 ד׳ 3000 ג׳ 2000 ב׳ 1000 א׳ 400 ת 300 ש 200 ר 100 ק 90 צ 80 פ 70 ע 60 ס 50 נ 40 מ 30 ל 20 כ 19 יט 18 יח 17 יז 16 טז 15 טו 10 י 9 ט 8 ח 7 ז 6 ו 5 ה 4 ד 3 ג 2 ב 1 א", 10999)
            val latin = digits("abcdefghijklmnopqrstuvwxyz")
            m["lower-alpha"] = simple("alphabetic", latin)
            m["lower-latin"] = m["lower-alpha"]!!
            m["upper-alpha"] = simple("alphabetic", latin.map { it.uppercase() })
            m["upper-latin"] = m["upper-alpha"]!!
            m["lower-greek"] = simple("alphabetic", digits("αβγδεζηθικλμνξοπρστυφχψω"))
            m["hiragana"] = simple("alphabetic", digits("あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわゐゑをん"), suffix = "、")
            m["hiragana-iroha"] = simple("alphabetic", digits("いろはにほへとちりぬるをわかよたれそつねならむうゐのおくやまけふこえてあさきゆめみしゑひもせす"), suffix = "、")
            m["katakana"] = simple("alphabetic", digits("アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヰヱヲン"), suffix = "、")
            m["katakana-iroha"] = simple("alphabetic", digits("イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス"), suffix = "、")
            m["cjk-earthly-branch"] = NNCounterStyle("fixed", 1, digits("子丑寅卯辰巳午未申酉戌亥"), suffix = "、", fallback = "cjk-decimal")
            m["cjk-heavenly-stem"] = NNCounterStyle("fixed", 1, digits("甲乙丙丁戊己庚辛壬癸"), suffix = "、", fallback = "cjk-decimal")
            m["disc"] = simple("cyclic", listOf("•"), suffix = " ")
            m["circle"] = simple("cyclic", listOf("◦"), suffix = " ")
            m["square"] = simple("cyclic", listOf("▪"), suffix = " ")
            m["disclosure-open"] = simple("cyclic", listOf("▾"), suffix = " ")
            m["disclosure-closed"] = simple("cyclic", listOf("▸"), suffix = " ")
        }
    }
}

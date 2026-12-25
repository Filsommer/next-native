// The value formats of the date and time inputs (HTML §2.3.5 and §4.10.5.1), the twin of NNDateValue in
// ios/Runtime/Forms/NNDateControl.swift (lockstep): parsing, sanitization, the numbers valueAsNumber and step use, and
// Chrome's display strings and field widths in the device's locale. Wire values are floating (no time zone): the
// numbers are UTC.

package dev.nextnative.forms

import java.text.DateFormatSymbols
import java.text.SimpleDateFormat
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.temporal.IsoFields
import java.util.Date
import java.util.Locale
import java.util.TimeZone

object NNDateValue {
    enum class Kind(val type: String) {
        DATE("date"), TIME("time"), DATETIME_LOCAL("datetime-local"), MONTH("month"), WEEK("week");

        companion object {
            fun of(type: String): Kind? = values().firstOrNull { it.type == type }
        }
    }

    class Parts(val y: Int, val mo: Int, val d: Int, val h: Int = 0, val mi: Int = 0, val s: Int = 0, val ms: Int = 0)

    /** The value as Chrome sanitizes it: a valid string as written, else ""; datetime-local normalized (`T`, a 4-digit
     *  year, seconds and milliseconds only when not zero). */
    fun sanitize(k: Kind, s: String): String = parse(k, s)?.let { if (k == Kind.DATETIME_LOCAL) format(k, it, false) else s } ?: ""

    /** valueAsNumber: ms since 1970-01-01 (date, datetime-local, week: its Monday), ms since midnight (time), months since 1970-01. */
    fun number(k: Kind, s: String): Double? {
        val p = parse(k, s) ?: return null
        return if (k == Kind.MONTH) ((p.y - 1970) * 12 + p.mo - 1).toDouble() else epochMs(p)
    }

    fun string(k: Kind, n: Double, seconds: Boolean): String {
        if (k == Kind.MONTH) {
            val m = Math.floor(n).toInt()
            val y = 1970 + Math.floorDiv(m, 12)
            return format(k, Parts(y, m - (y - 1970) * 12 + 1, 1), false)
        }
        val ms = n.toLong()
        val t = LocalDateTime.ofEpochSecond(Math.floorDiv(ms, 1000L), (Math.floorMod(ms, 1000L) * 1_000_000).toInt(), ZoneOffset.UTC)
        if (k == Kind.WEEK) {
            val d = t.toLocalDate()
            return String.format(Locale.ROOT, "%04d-W%02d", d.get(IsoFields.WEEK_BASED_YEAR), d.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR))
        }
        val p = Parts(t.year, t.monthValue, t.dayOfMonth, t.hour, t.minute, t.second, t.nano / 1_000_000)
        return format(k, p, seconds || p.s != 0)
    }

    /** The step unit in the number's unit and the default step (HTML: days, seconds, months, weeks). */
    fun stepScale(k: Kind): Double = when (k) { Kind.DATE -> 86_400_000.0; Kind.MONTH -> 1.0; Kind.WEEK -> 604_800_000.0; else -> 1000.0 }
    fun defaultStep(k: Kind): Double = if (k == Kind.TIME || k == Kind.DATETIME_LOCAL) 60.0 else 1.0
    /** The default step base (week: the Monday 1970-W01, -259200000). */
    fun defaultBase(k: Kind): Double = if (k == Kind.WEEK) -259_200_000.0 else 0.0
    fun stepUnit(k: Kind, step: Double?): Double = (if (step != null && step > 0) step else defaultStep(k)) * stepScale(k)

    /** Snapped to the nearest step from the step base (`min`, else the default value), inside min/max. */
    fun snapped(k: Kind, s: String, min: String?, max: String?, step: Double?, base: String?): String {
        var n = number(k, s) ?: return s
        val lo = min?.let { number(k, it) }
        val hi = max?.let { number(k, it) }
        val unit = stepUnit(k, step)
        val b = lo ?: base?.let { number(k, it) } ?: defaultBase(k)
        val q = (n - b) / unit
        n = b + (if (q >= 0) Math.floor(q + 0.5) else -Math.floor(-q + 0.5)) * unit // Swift's rounded(): half away from zero
        if (hi != null && n > hi) n -= unit
        if (lo != null && n < lo) n += unit
        if (lo != null && n < lo) n = lo
        if (hi != null && n > hi) n = hi
        return string(k, n, showsSeconds(k, s, step))
    }

    /** Chrome's stepMismatch from the step base: null when `value` is on a step, else the two nearest valid values
     *  (with seconds when the step is not whole minutes). Not for `step=any`. */
    fun stepMismatch(k: Kind, value: String, step: Double?, base: Double): Pair<String, String>? {
        val n = number(k, value) ?: return null
        val unit = stepUnit(k, step)
        val q = Math.floor((n - base) / unit)
        if (n - base == q * unit) return null
        val seconds = step != null && step > 0 && step % 60 != 0.0
        return string(k, base + q * unit, seconds) to string(k, base + (q + 1) * unit, seconds)
    }

    /** Time fields show seconds when the value has them or the step is not whole minutes (Chrome). */
    fun showsSeconds(k: Kind, value: String, step: Double?): Boolean {
        if (k != Kind.TIME && k != Kind.DATETIME_LOCAL) return false
        if (step != null && step > 0 && step % 60 != 0.0) return true
        return parse(k, value)?.let { it.s != 0 } ?: false
    }

    // MARK: parsing

    fun parse(k: Kind, s: String): Parts? = when (k) {
        Kind.DATE -> date(s)
        Kind.MONTH -> {
            val p = s.split("-")
            val y = p.getOrNull(0)?.takeIf { it.length >= 4 && it.all { c -> c in '0'..'9' } }?.toIntOrNull()
            val m = p.getOrNull(1)?.takeIf { it.length == 2 && it.all { c -> c in '0'..'9' } }?.toIntOrNull()
            if (p.size == 2 && y != null && y > 0 && m != null && m in 1..12) Parts(y, m, 1) else null
        }
        Kind.WEEK -> {
            val p = s.split("-")
            val y = p.getOrNull(0)?.takeIf { it.length >= 4 && it.all { c -> c in '0'..'9' } }?.toIntOrNull()
            val w = p.getOrNull(1)?.takeIf { it.length == 3 && it[0] == 'W' && it.drop(1).all { c -> c in '0'..'9' } }?.drop(1)?.toIntOrNull()
            if (p.size == 2 && y != null && y > 0 && w != null && w >= 1 && w <= weeks(y)) {
                val monday = LocalDate.of(y, 1, 4).with(IsoFields.WEEK_OF_WEEK_BASED_YEAR, w.toLong()).with(DayOfWeek.MONDAY)
                Parts(monday.year, monday.monthValue, monday.dayOfMonth)
            } else null
        }
        Kind.TIME -> time(s)
        Kind.DATETIME_LOCAL -> {
            val t = s.indexOfFirst { it == 'T' || it == ' ' }
            val d = if (t > 0) date(s.substring(0, t)) else null
            val tm = if (d != null) time(s.substring(t + 1)) else null
            if (d != null && tm != null) Parts(d.y, d.mo, d.d, tm.h, tm.mi, tm.s, tm.ms) else null
        }
    }

    private fun digits(s: String) = s.isNotEmpty() && s.all { it in '0'..'9' }

    private fun date(s: String): Parts? {
        val p = s.split("-")
        if (p.size != 3 || p[0].length < 4 || p[1].length != 2 || p[2].length != 2 || !p.all(::digits)) return null
        val y = p[0].toIntOrNull() ?: return null
        val m = p[1].toInt()
        val d = p[2].toInt()
        if (y <= 0 || m !in 1..12 || d < 1) return null
        val days = intArrayOf(31, if (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)) 29 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)[m - 1]
        return if (d <= days) Parts(y, m, d) else null
    }

    private fun time(s: String): Parts? {
        val p = s.split(":")
        if ((p.size != 2 && p.size != 3) || p[0].length != 2 || p[1].length != 2 || !digits(p[0]) || !digits(p[1])) return null
        val h = p[0].toInt()
        val m = p[1].toInt()
        if (h !in 0..23 || m !in 0..59) return null
        var sec = 0
        var ms = 0
        if (p.size == 3) {
            val f = p[2].split(".")
            if (f.size > 2 || f[0].length != 2 || !digits(f[0])) return null
            sec = f[0].toInt()
            if (sec !in 0..59) return null
            if (f.size == 2) {
                if (f[1].length !in 1..3 || !digits(f[1])) return null
                ms = f[1].toInt() * intArrayOf(100, 10, 1)[f[1].length - 1]
            }
        }
        return Parts(1970, 1, 1, h, m, sec, ms)
    }

    /** ISO weeks in a year: 53 when it starts on a Thursday, or a Wednesday in a leap year. */
    fun weeks(y: Int): Int {
        val jan1 = LocalDate.of(y, 1, 1).dayOfWeek
        val leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
        return if (jan1 == DayOfWeek.THURSDAY || (leap && jan1 == DayOfWeek.WEDNESDAY)) 53 else 52
    }

    private fun epochMs(p: Parts): Double = (LocalDateTime.of(p.y, p.mo, p.d, p.h, p.mi, p.s).toEpochSecond(ZoneOffset.UTC) * 1000 + p.ms).toDouble()

    // MARK: formatting

    private fun format(k: Kind, p: Parts, seconds: Boolean): String {
        val date = String.format(Locale.ROOT, "%04d-%02d-%02d", p.y, p.mo, p.d)
        var time = String.format(Locale.ROOT, "%02d:%02d", p.h, p.mi)
        if (seconds || p.s != 0 || p.ms != 0) time += String.format(Locale.ROOT, ":%02d", p.s)
        if (p.ms != 0) time += "." + String.format(Locale.ROOT, "%03d", p.ms).trimEnd('0') // Chrome: the fewest digits
        return when (k) {
            Kind.DATE -> date
            Kind.TIME -> time
            Kind.DATETIME_LOCAL -> date + "T" + time
            Kind.MONTH -> String.format(Locale.ROOT, "%04d-%02d", p.y, p.mo)
            Kind.WEEK -> string(k, epochMs(p), false)
        }
    }

    /** android.text.format.DateFormat.getBestDateTimePattern, reached reflectively so this file runs in the JVM harness
     *  (android/tests: no android.*; the skeleton is then the pattern). */
    private val best: java.lang.reflect.Method? by lazy {
        try { Class.forName("android.text.format.DateFormat").getMethod("getBestDateTimePattern", Locale::class.java, String::class.java) } catch (e: Throwable) { null }
    }

    fun bestPattern(locale: Locale, skeleton: String): String = try { best?.invoke(null, locale, skeleton) as? String } catch (e: Throwable) { null } ?: skeleton

    /** The locale's pattern of the fields Chrome shows (2-digit day and month, 4-digit year, 2-digit hours). */
    fun pattern(k: Kind, seconds: Boolean, locale: Locale): String {
        val time = bestPattern(locale, if (seconds) "jjmmss" else "jjmm").replace(Regex("(?<![hHkK])[hHkK](?![hHkK])")) { it.value + it.value }
        return when (k) {
            Kind.DATE -> bestPattern(locale, "ddMMyyyy")
            Kind.TIME -> time
            Kind.DATETIME_LOCAL -> bestPattern(locale, "ddMMyyyy") + ", " + time
            Kind.MONTH -> bestPattern(locale, "MMMMyyyy")
            Kind.WEEK -> "'Week' ww, YYYY"
        }
    }

    /** The value in the locale's format ("05/07/2024", "01:45 PM", "May 2024", "Week 19, 2024"). */
    fun display(k: Kind, value: String, seconds: Boolean, locale: Locale): String {
        val p = parse(k, value) ?: return value
        if (k == Kind.WEEK) return "Week ${value.substring(value.length - 2)}, ${value.substringBefore("-W")}"
        val f = SimpleDateFormat(pattern(k, seconds, locale), locale)
        f.timeZone = TimeZone.getTimeZone("UTC")
        return f.format(Date(epochMs(p).toLong()))
    }

    class Field(val literal: String?, val letter: Char = ' ', var count: Int = 0) {
        /** Chrome's: `dd`, `mm`, `yyyy` in dates; dashes in times, months and weeks. */
        fun placeholder(letters: Boolean): String = when (letter) {
            'd' -> if (letters) "dd" else "--"
            'M', 'L' -> if (count >= 3) "---------" else if (letters) "mm" else "--"
            'y', 'Y' -> if (letters) "yyyy" else "----"
            else -> "--"
        }
    }

    /** Pattern runs: fields (letter runs) and literals (quoted text, punctuation). */
    fun fields(pattern: String): List<Field> {
        val out = ArrayList<Field>()
        var quoted = false
        val literal = StringBuilder()
        fun flush() { if (literal.isNotEmpty()) { out.add(Field(literal.toString())); literal.clear() } }
        for (ch in pattern) {
            if (ch == '\'') { quoted = !quoted; continue }
            if (!quoted && ch.isLetter()) {
                val last = out.lastOrNull()
                if (last != null && last.literal == null && last.letter == ch && literal.isEmpty()) { last.count++; continue }
                flush()
                out.add(Field(null, ch, 1))
            } else {
                literal.append(ch)
            }
        }
        flush()
        return out
    }

    private fun letters(k: Kind) = k == Kind.DATE || k == Kind.DATETIME_LOCAL

    /** The empty field: each field's placeholder (`dd`, `mm`, `yyyy`, `--`; a month name's nine dashes). */
    fun placeholder(k: Kind, seconds: Boolean, locale: Locale): String =
        fields(pattern(k, seconds, locale)).joinToString("") { it.literal ?: it.placeholder(letters(k)) }

    /** Chrome's width of the fields (its `-webkit-datetime-edit`): every field as wide as its widest value or its
     *  placeholder + 6 px (its 1 px padding on each side and 4 more), years room for six digits, the literals, + 1 px:
     *  fitted to Chrome 156's parts at 10–28 px in three fonts. CSS px. */
    fun editWidth(k: Kind, seconds: Boolean, locale: Locale, measure: (String) -> Float): Float {
        var width = 1f
        val digit = measure("0")
        for (f in fields(pattern(k, seconds, locale))) {
            if (f.literal != null) { width += measure(f.literal); continue }
            val widest = when {
                (f.letter == 'M' || f.letter == 'L') && f.count >= 3 -> DateFormatSymbols.getInstance(locale).months.filter { it.isNotEmpty() }.maxOfOrNull(measure) ?: 0f
                f.letter == 'a' -> maxOf(measure("AM"), measure("PM"))
                f.letter == 'y' || f.letter == 'Y' -> 6 * digit
                else -> 2 * digit
            }
            width += maxOf(widest, measure(f.placeholder(letters(k)))) + 6
        }
        return width
    }

    /** The Chrome indicator: 1em + 4 px square for the calendar, 1em + 7 px for the clock, 8 px after the fields. CSS px. */
    fun indicator(k: Kind, fontSize: Float): Pair<Float, Float> {
        val em = Math.round(fontSize).toFloat()
        return if (k == Kind.TIME) (em + 7) to 8f else (em + 4) to 0f
    }
}

// A minimal ECMA-402 bridge (all of Intl for an engine without one, NNJSEngine `intl = false`), the design's §1.1.1 in
// its cheapest form: a small JS facade (`FACADE`, evaluated lazily on first use: `BOOT` runs before the islands bundle)
// whose formatters call
// android.icu (API 24+) through `__nnWeb.intl(op, …)`. Hermes brings its own Intl (com.facebook.hermes.intl, the same
// android.icu underneath); there the facade only fills the constructors it lacks (PluralRules, RelativeTimeFormat,
// ListFormat). Covered: NumberFormat (decimal, currency, percent, compact, unit as
// decimal; fraction/integer digits, grouping, signDisplay), DateTimeFormat (component options and date/timeStyle,
// timeZone, hour12; format and formatToParts), PluralRules (cardinal, ordinal), Collator (sensitivity, numeric),
// RelativeTimeFormat, ListFormat, and Number/Date/String toLocale*String and localeCompare on top of them.
// Also, for both engines (Hermes 260318099 lacks them): DateTimeFormat#formatRange (DateIntervalFormat;
// formatRangeToParts as one shared literal), Intl.Locale (tags, likely subtags, week info, text direction, hour cycles,
// a region's time zones) and Intl.supportedValuesOf (android-rallly-compat: Rallly's dates and calendars).
// wass-hermes-builtins: Intl.DisplayNames (LocaleDisplayNames, Currency) and
// Intl.Segmenter (BreakIterator) for both engines, ListFormat's type / style and formatToParts, RelativeTimeFormat's
// formatToParts, and date / time text with the plain spaces Chrome writes (Android's ICU puts U+202F before AM / PM and
// U+2009 around a range's dash: "1:05\u202fPM" broke string matching on Android only).
// Not covered: NumberFormat.formatToParts beyond one literal (facade), NumberFormat#formatRange, Intl.DurationFormat.

package dev.nextnative.js

import android.icu.text.BreakIterator
import android.icu.text.ConstrainedFieldPosition
import android.icu.text.CompactDecimalFormat
import android.icu.text.DateFormat
import android.icu.text.DateIntervalFormat
import android.icu.text.DateTimePatternGenerator
import android.icu.text.DecimalFormat
import android.icu.text.DisplayContext
import android.icu.text.ListFormatter
import android.icu.text.LocaleDisplayNames
import android.icu.text.NumberFormat
import android.icu.text.PluralRules
import android.icu.text.RelativeDateTimeFormatter
import android.icu.util.Calendar
import android.icu.util.Currency
import android.icu.util.DateInterval
import android.icu.util.TimeZone
import android.icu.util.ULocale
import dev.nextnative.model.NNJSON

object NNIntl {
    // A JS formatter can outlive the cache and even the device's default zone.
    // Its opaque handle is the constructor recipe, never a reusable slot number.
    private val objects = object : LinkedHashMap<String, Any>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Any>?) = size > 64
    }

    private fun locale(tags: String?): ULocale {
        val first = tags?.split(',')?.firstOrNull { it.isNotBlank() } ?: return ULocale.getDefault()
        return ULocale.forLanguageTag(first.trim())
    }

    private fun formatter(key: String): Any = synchronized(objects) {
        objects[key] ?: run {
            val recipe = NNJSON.asList(NNJSON.parse(key)) ?: throw NNJSError("E_INTL", "Invalid formatter handle")
            val ctor = recipe.firstOrNull() as? String
            if (ctor !in setOf("nf.new", "dtf.new", "pr.new", "coll.new", "rtf.new"))
                throw NNJSError("E_INTL", "Invalid formatter constructor")
            call(ctor!!, recipe.drop(1))
            objects[key] ?: throw NNJSError("E_INTL", "Invalid formatter handle")
        }
    }

    /** `__nnWeb.intl(op, …args)`. */
    fun call(op: String, args: List<Any?>): Any? {
        fun str(i: Int) = args.getOrNull(i) as? String
        fun num(i: Int) = (args.getOrNull(i) as? Double) ?: 0.0
        fun options(i: Int): Map<String, Any?> = NNJSON.asObject(NNJSON.parse(str(i) ?: "{}")) ?: emptyMap()
        fun register(o: Any): String {
            val opts = if (o is DateFormat) NNJSONWriter.write(options(1) + ("timeZone" to o.timeZone.id)) else str(1) ?: "{}"
            val key = NNJSONWriter.write(listOf(op, locale(str(0)).toLanguageTag(), opts))
            synchronized(objects) { objects[key] = o }
            return key
        }
        fun current() = formatter(str(0) ?: throw NNJSError("E_INTL", "Missing formatter handle"))
        return when (op) {
            "facade" -> FACADE
            "polyfills" -> NNPolyfills.BODY // NNPolyfills.BOOT's lazy half (the same channel)
            "nf.new" -> {
                val loc = locale(str(0))
                val (f, resolved) = numberFormat(loc, options(1))
                NNJSONWriter.write(mapOf("id" to register(f), "resolved" to resolved))
            }
            "nf.format" -> {
                val f = current() as NumberFormat
                val n = num(1)
                if (n.isNaN()) "NaN" else synchronized(f) { f.format(n) }
            }
            "dtf.new" -> {
                val loc = locale(str(0))
                val (f, resolved) = dateFormat(loc, options(1))
                NNJSONWriter.write(mapOf("id" to register(f), "resolved" to resolved))
            }
            "dtf.format" -> (current() as DateFormat).let { f -> synchronized(f) { spaces(f.format(java.util.Date(num(1).toLong()))) } }
            "dtf.parts" -> {
                val f = (current() as DateFormat).let { synchronized(it) { it.clone() as DateFormat } }
                val date = java.util.Date(num(1).toLong())
                val text = f.format(date)
                val parts = ArrayList<Map<String, Any?>>()
                val it = f.formatToCharacterIterator(date)
                var i = it.beginIndex
                while (i < it.endIndex) {
                    it.index = i
                    val end = it.runLimit
                    val attrs = it.attributes.keys
                    val field = attrs.firstOrNull { it is DateFormat.Field } as? DateFormat.Field
                    parts.add(mapOf("type" to partType(field), "value" to spaces(text.substring(i, end))))
                    i = end
                }
                NNJSONWriter.write(parts)
            }
            "pr.new" -> {
                val type = if (options(1)["type"] == "ordinal") PluralRules.PluralType.ORDINAL else PluralRules.PluralType.CARDINAL
                register(PluralRules.forLocale(locale(str(0)), type))
            }
            "pr.select" -> (current() as PluralRules).select(num(1))
            "coll.new" -> {
                val o = options(1)
                val c = android.icu.text.Collator.getInstance(locale(str(0)))
                when (o["sensitivity"]) {
                    "base" -> c.strength = android.icu.text.Collator.PRIMARY
                    "accent" -> c.strength = android.icu.text.Collator.SECONDARY
                    "case", "variant" -> c.strength = android.icu.text.Collator.TERTIARY
                }
                if (o["numeric"] == true && c is android.icu.text.RuleBasedCollator) c.numericCollation = true
                register(c.freeze())
            }
            "coll.compare" -> (current() as android.icu.text.Collator).compare(str(1) ?: "", str(2) ?: "").toDouble()
            "rtf.new" -> {
                val o = options(1)
                val style = when (o["style"]) { "short" -> RelativeDateTimeFormatter.Style.SHORT; "narrow" -> RelativeDateTimeFormatter.Style.NARROW; else -> RelativeDateTimeFormatter.Style.LONG }
                register(RelativeDateTimeFormatter.getInstance(locale(str(0)), null, style, DisplayContext.CAPITALIZATION_NONE) to (o["numeric"] == "auto"))
            }
            "rtf.format" -> {
                @Suppress("UNCHECKED_CAST")
                val pair = current() as Pair<RelativeDateTimeFormatter, Boolean>
                val (f, auto) = pair
                val unit = when ((str(2) ?: "second").removeSuffix("s")) {
                    "year" -> RelativeDateTimeFormatter.RelativeDateTimeUnit.YEAR; "quarter" -> RelativeDateTimeFormatter.RelativeDateTimeUnit.QUARTER
                    "month" -> RelativeDateTimeFormatter.RelativeDateTimeUnit.MONTH; "week" -> RelativeDateTimeFormatter.RelativeDateTimeUnit.WEEK
                    "day" -> RelativeDateTimeFormatter.RelativeDateTimeUnit.DAY; "hour" -> RelativeDateTimeFormatter.RelativeDateTimeUnit.HOUR
                    "minute" -> RelativeDateTimeFormatter.RelativeDateTimeUnit.MINUTE; else -> RelativeDateTimeFormatter.RelativeDateTimeUnit.SECOND
                }
                if (auto) f.format(num(1), unit) else f.formatNumeric(num(1), unit)
            }
            "dtf.range" -> {
                val loc = locale(str(0))
                val o = options(1)
                val key = loc.toLanguageTag() + "\u0000" + str(1)
                val f = synchronized(ranges) { ranges.getOrPut(key) {
                    if (ranges.size > 64) ranges.clear()
                    DateIntervalFormat.getInstance(rangeSkeleton(o), loc).also { it.timeZone = timeZone(o) }
                } }
                spaces(synchronized(f) { f.format(DateInterval(num(2).toLong(), num(3).toLong())) })
            }
            "loc.new" -> localeInfo(str(0) ?: "", options(1))
            "values" -> NNJSONWriter.write(supportedValues(str(0) ?: ""))
            "lf.format" -> listFormatter(locale(str(0)), options(2)).format(NNJSON.asList(NNJSON.parse(str(1) ?: "[]"))?.map { it.toString() } ?: emptyList<String>())
            "lf.parts" -> listParts(listFormatter(locale(str(0)), options(2)), NNJSON.asList(NNJSON.parse(str(1) ?: "[]"))?.map { it.toString() } ?: emptyList())
            "canon" -> locale(str(0)).toLanguageTag()
            "dn.of" -> displayName(locale(str(0)), options(1), str(2) ?: "")
            "seg" -> segments(locale(str(0)), str(1) ?: "grapheme", str(2) ?: "")
            else -> throw NNJSError("E_INTL", "next-native: Intl operation $op is not supported")
        }
    }

    /** Date / time text as Chrome writes it: plain spaces for ICU's U+202F (before AM / PM) and U+2009 (a range's dash). */
    private fun spaces(s: String) = s.replace('\u202F', ' ').replace('\u2009', ' ')

    /** ListFormat's type (conjunction / disjunction / unit) and style (long / short / narrow): ICU's since API 33. */
    private fun listFormatter(loc: ULocale, o: Map<String, Any?>): ListFormatter {
        if (android.os.Build.VERSION.SDK_INT < 33) return ListFormatter.getInstance(loc)
        val type = when (o["type"]) { "disjunction" -> ListFormatter.Type.OR; "unit" -> ListFormatter.Type.UNITS; else -> ListFormatter.Type.AND }
        val width = when (o["style"]) { "short" -> ListFormatter.Width.SHORT; "narrow" -> ListFormatter.Width.NARROW; else -> ListFormatter.Width.WIDE }
        return ListFormatter.getInstance(loc, type, width)
    }

    /** ListFormat#formatToParts: ICU exposes element positions starting at API 33. */
    private fun listParts(f: ListFormatter, items: List<String>): String {
        val parts = ArrayList<Map<String, String>>()
        fun literal(s: String) { if (s.isNotEmpty()) parts.add(mapOf("type" to "literal", "value" to s)) }
        fun element(s: String) { parts.add(mapOf("type" to "element", "value" to s)) }
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            // the list spans: the fields whose value is the item's index (Android hides ListFormatter.Field)
            val v = f.formatToValue(items)
            val s = v.toString()
            val pos = ConstrainedFieldPosition()
            var at = 0
            while (v.nextPosition(pos)) if (pos.fieldValue is Int) { literal(s.substring(at, pos.start)); element(s.substring(pos.start, pos.limit)); at = pos.limit }
            literal(s.substring(at))
        } else if (items.isNotEmpty()) {
            // ICU chooses the final connector from the last word ("a e i" in Spanish).
            // Leave that word intact. A placeholder for each earlier word gives us just
            // the separators, even for repeated words that also appear in a separator.
            val last = items.last()
            val pattern = f.format(List(items.size) { if (it == items.lastIndex) last else "\uFFFC" })
            // Stop before the last word, which can itself contain a placeholder.
            val gaps = pattern.split('\uFFFC', limit = items.size)
            // ICU omits empty elements and joins the surrounding literals.
            val pending = StringBuilder()
            for (i in 0 until items.lastIndex) {
                pending.append(gaps[i])
                if (items[i].isEmpty()) continue
                literal(pending.toString())
                pending.clear()
                element(items[i])
            }
            val tail = gaps.last()
            val start = tail.lastIndexOf(last, tail.length) // the last item can be empty
            literal(pending.append(tail, 0, start).toString())
            if (last.isNotEmpty()) element(last)
            literal(tail.substring(start + last.length))
        }
        return NNJSONWriter.write(parts)
    }

    /** `Intl.DisplayNames#of` as V8 asks ICU: {"name"} (null when ICU has none: NO_SUBSTITUTE, the caller's fallback),
     *  {"code"} the code for fallback "code", or {"error"} for an ill-formed one (a RangeError). Region / script /
     *  calendar codes go to ICU as written (Chrome: "us" -> "us"), currencies upper-cased, languages canonicalized. */
    private fun displayName(loc: ULocale, o: Map<String, Any?>, code: String): String {
        val short = o["style"] == "short" || o["style"] == "narrow"
        val ctx = arrayOf(if (o["languageDisplay"] == "standard") DisplayContext.STANDARD_NAMES else DisplayContext.DIALECT_NAMES,
            if (short) DisplayContext.LENGTH_SHORT else DisplayContext.LENGTH_FULL, DisplayContext.NO_SUBSTITUTE)
        val names = LocaleDisplayNames.getInstance(loc, *ctx)
        fun bad() = NNJSONWriter.write(mapOf("error" to "invalid_argument"))
        fun out(name: String?, canonical: String) = NNJSONWriter.write(mapOf("name" to name?.takeIf { it.isNotEmpty() }, "code" to canonical))
        return when (o["type"]) {
            "region" -> if (!Regex("[A-Za-z]{2}|[0-9]{3}").matches(code)) bad() else out(names.regionDisplayName(code), code)
            "script" -> if (!Regex("[A-Za-z]{4}").matches(code)) bad() else out(names.scriptDisplayName(code), code)
            "language" -> {
                val l = try { ULocale.Builder().setLanguageTag(code).build() } catch (e: Exception) { null }
                if (l == null || l.language.isEmpty()) bad() else l.toLanguageTag().let { out(names.localeDisplayName(l), it) }
            }
            // the long name for every style (ICU's keyValueDisplayName("currency")), none for an unknown code
            "currency" -> if (!Regex("[A-Za-z]{3}").matches(code)) bad() else code.uppercase().let { c ->
                out(try { Currency.getInstance(c).getName(loc, Currency.LONG_NAME, null) } catch (e: Exception) { null }?.takeIf { it != c }, c)
            }
            // ICU's legacy value ("gregory" -> "gregorian"); Chrome finds no name for an upper-case code ("GREGORY")
            "calendar" -> if (!Regex("[A-Za-z0-9]{3,8}(-[A-Za-z0-9]{3,8})*").matches(code)) bad()
                else out(if (code != code.lowercase()) null else names.keyValueDisplayName("calendar", ULocale.toLegacyType("ca", code) ?: code), code)
            "dateTimeField" -> {
                val field = mapOf("era" to DateTimePatternGenerator.ERA, "year" to DateTimePatternGenerator.YEAR, "quarter" to DateTimePatternGenerator.QUARTER,
                    "month" to DateTimePatternGenerator.MONTH, "weekOfYear" to DateTimePatternGenerator.WEEK_OF_YEAR, "weekday" to DateTimePatternGenerator.WEEKDAY,
                    "day" to DateTimePatternGenerator.DAY, "dayPeriod" to DateTimePatternGenerator.DAYPERIOD, "hour" to DateTimePatternGenerator.HOUR,
                    "minute" to DateTimePatternGenerator.MINUTE, "second" to DateTimePatternGenerator.SECOND, "timeZoneName" to DateTimePatternGenerator.ZONE)[code]
                if (field == null) return bad()
                val generator = DateTimePatternGenerator.getInstance(loc)
                // Android 10 exposes only the localized wide name. Width selection became public in API 30.
                if (android.os.Build.VERSION.SDK_INT < 30) return out(generator.getAppendItemName(field), code)
                val width = if (o["style"] == "narrow") DateTimePatternGenerator.DisplayWidth.NARROW else if (short) DateTimePatternGenerator.DisplayWidth.ABBREVIATED else DateTimePatternGenerator.DisplayWidth.WIDE
                out(generator.getFieldDisplayName(field, width), code)
            }
            else -> bad()
        }
    }

    /** `Intl.Segmenter#segment`: the segments' start indexes and the text's length {"b"}, and for words whether each is
     *  word-like {"w"} (ICU's rule status: a letter, number, kana or ideograph word). */
    private fun segments(loc: ULocale, granularity: String, text: String): String {
        val it = when (granularity) { "word" -> BreakIterator.getWordInstance(loc); "sentence" -> BreakIterator.getSentenceInstance(loc); else -> BreakIterator.getCharacterInstance(loc) }
        it.setText(text)
        val b = ArrayList<Double>(); val w = ArrayList<Double>()
        var start = it.first()
        while (start != BreakIterator.DONE) {
            b.add(start.toDouble())
            val end = it.next()
            if (end == BreakIterator.DONE) break
            if (granularity == "word") w.add(if (it.ruleStatus >= BreakIterator.WORD_NONE_LIMIT) 1.0 else 0.0)
            start = end
        }
        if (b.isEmpty() || b.last() != text.length.toDouble()) b.add(text.length.toDouble())
        return NNJSONWriter.write(mapOf("b" to b, "w" to w))
    }

    private fun numberFormat(loc: ULocale, o: Map<String, Any?>): Pair<NumberFormat, Map<String, Any?>> {
        val style = o["style"] as? String ?: "decimal"
        val notation = o["notation"] as? String ?: "standard"
        val f: NumberFormat = when {
            notation == "compact" -> CompactDecimalFormat.getInstance(loc,
                if (o["compactDisplay"] == "long") CompactDecimalFormat.CompactStyle.LONG else CompactDecimalFormat.CompactStyle.SHORT)
            style == "currency" -> NumberFormat.getInstance(loc, when (o["currencyDisplay"]) {
                "name" -> NumberFormat.PLURALCURRENCYSTYLE; "code" -> NumberFormat.ISOCURRENCYSTYLE
                else -> if (o["currencySign"] == "accounting") NumberFormat.ACCOUNTINGCURRENCYSTYLE else NumberFormat.CURRENCYSTYLE
            })
            style == "percent" -> NumberFormat.getPercentInstance(loc)
            else -> NumberFormat.getNumberInstance(loc)
        }
        val currency = (o["currency"] as? String)?.uppercase()
        if (style == "currency") {
            if (currency == null) throw NNJSError("E_INTL", "TypeError: Currency code is required with currency style.")
            f.currency = Currency.getInstance(currency)
        }
        val minFrac = (o["minimumFractionDigits"] as? Double)?.toInt()
        val maxFrac = (o["maximumFractionDigits"] as? Double)?.toInt()
        val defMin = if (style == "currency") f.currency?.defaultFractionDigits ?: 2 else 0
        val defMax = when { style == "currency" -> maxOf(defMin, minFrac ?: 0); style == "percent" -> maxOf(0, minFrac ?: 0); notation == "compact" -> 0; else -> maxOf(3, minFrac ?: 0) }
        if (notation != "compact" || minFrac != null || maxFrac != null) {
            val min = minFrac ?: minOf(defMin, maxFrac ?: defMin)
            f.minimumFractionDigits = min
            f.maximumFractionDigits = maxOf(min, maxFrac ?: defMax)
        }
        (o["minimumIntegerDigits"] as? Double)?.let { f.minimumIntegerDigits = it.toInt() }
        (o["maximumSignificantDigits"] as? Double)?.let { (f as? DecimalFormat)?.apply { setSignificantDigitsUsed(true); maximumSignificantDigits = it.toInt() } }
        (o["minimumSignificantDigits"] as? Double)?.let { (f as? DecimalFormat)?.apply { setSignificantDigitsUsed(true); minimumSignificantDigits = it.toInt() } }
        when (o["useGrouping"]) { false, "false" -> f.isGroupingUsed = false }
        if (o["signDisplay"] == "always" || o["signDisplay"] == "exceptZero") (f as? DecimalFormat)?.let { it.positivePrefix = "+" + it.positivePrefix }
        f.roundingMode = android.icu.math.BigDecimal.ROUND_HALF_UP // ECMA-402's default "halfExpand"
        val resolved = linkedMapOf<String, Any?>("locale" to loc.toLanguageTag(), "numberingSystem" to "latn", "style" to style,
            "minimumIntegerDigits" to f.minimumIntegerDigits.toDouble(), "minimumFractionDigits" to f.minimumFractionDigits.toDouble(),
            "maximumFractionDigits" to f.maximumFractionDigits.toDouble(), "useGrouping" to if (f.isGroupingUsed) "auto" else false,
            "notation" to notation, "signDisplay" to (o["signDisplay"] ?: "auto"))
        if (currency != null) { resolved["currency"] = currency; resolved["currencyDisplay"] = o["currencyDisplay"] ?: "symbol" }
        return f to resolved
    }

    private fun dateFormat(loc: ULocale, o: Map<String, Any?>): Pair<DateFormat, Map<String, Any?>> {
        fun style(s: Any?) = when (s) { "full" -> DateFormat.FULL; "long" -> DateFormat.LONG; "medium" -> DateFormat.MEDIUM; "short" -> DateFormat.SHORT; else -> -1 }
        val ds = style(o["dateStyle"]); val ts = style(o["timeStyle"])
        val f: DateFormat = if (ds >= 0 || ts >= 0) {
            DateFormat.getDateTimeInstance(if (ds >= 0) ds else DateFormat.NONE, if (ts >= 0) ts else DateFormat.NONE, loc)
        } else {
            DateFormat.getInstanceForSkeleton(skeleton(o), loc)
        }
        val tz = timeZone(o)
        f.timeZone = tz
        return f to linkedMapOf("locale" to loc.toLanguageTag(), "calendar" to "gregory", "numberingSystem" to "latn", "timeZone" to tz.id)
    }

    private fun timeZone(o: Map<String, Any?>): TimeZone = (o["timeZone"] as? String)?.let { TimeZone.getTimeZone(it) } ?: TimeZone.getDefault()

    /** The ICU skeleton of ECMA-402 component options (year: "numeric" → y, …; none: the date's numeric fields). */
    private fun skeleton(o: Map<String, Any?>): String {
        val sb = StringBuilder()
        val any = listOf("weekday", "era", "year", "month", "day", "hour", "minute", "second", "timeZoneName", "dayPeriod", "fractionalSecondDigits").any { o[it] != null }
        val opts = if (any) o else o + mapOf("year" to "numeric", "month" to "numeric", "day" to "numeric")
        when (opts["era"]) { "long" -> sb.append("GGGG"); "short" -> sb.append("G"); "narrow" -> sb.append("GGGGG") }
        when (opts["year"]) { "numeric" -> sb.append("y"); "2-digit" -> sb.append("yy") }
        when (opts["month"]) { "numeric" -> sb.append("M"); "2-digit" -> sb.append("MM"); "short" -> sb.append("MMM"); "long" -> sb.append("MMMM"); "narrow" -> sb.append("MMMMM") }
        when (opts["weekday"]) { "short" -> sb.append("EEE"); "long" -> sb.append("EEEE"); "narrow" -> sb.append("EEEEE") }
        when (opts["day"]) { "numeric" -> sb.append("d"); "2-digit" -> sb.append("dd") }
        val h12 = opts["hour12"] as? Boolean ?: (opts["hourCycle"] as? String)?.let { it == "h12" || it == "h11" }
        when (opts["hour"]) { "numeric" -> sb.append(if (h12 == true) "h" else if (h12 == false) "H" else "j"); "2-digit" -> sb.append(if (h12 == true) "hh" else if (h12 == false) "HH" else "jj") }
        when (opts["minute"]) { "numeric", "2-digit" -> sb.append("mm") }
        when (opts["second"]) { "numeric", "2-digit" -> sb.append("ss") }
        when (opts["timeZoneName"]) { "short" -> sb.append("z"); "long" -> sb.append("zzzz") }
        return sb.toString()
    }

    /** formatRange's skeleton: the components, or a date/timeStyle's (ICU has no interval patterns by style). */
    private fun rangeSkeleton(o: Map<String, Any?>): String {
        if (o["dateStyle"] == null && o["timeStyle"] == null) return skeleton(o)
        val date = when (o["dateStyle"]) { "full" -> "yMMMMEEEEd"; "long" -> "yMMMMd"; "medium" -> "yMMMd"; "short" -> "yMd"; else -> "" }
        val h = when (o["hour12"] as? Boolean ?: (o["hourCycle"] as? String)?.let { it == "h12" || it == "h11" }) { true -> "h"; false -> "H"; null -> "j" }
        val time = when (o["timeStyle"]) { "full" -> "${h}mszzzz"; "long" -> "${h}msz"; "medium" -> "${h}ms"; "short" -> "${h}m"; else -> "" }
        return date + time
    }

    private val ranges = LinkedHashMap<String, DateIntervalFormat>()

    /** `new Intl.Locale(tag, options)`: the canonical tag and what the Locale getters and methods read; `error` for an
     *  ill-formed tag (a RangeError in JS). */
    private fun localeInfo(tag: String, o: Map<String, Any?>): String {
        val l = try {
            val b = android.icu.util.ULocale.Builder().setLanguageTag(tag)
            (o["language"] as? String)?.let { b.setLanguage(it) }
            (o["script"] as? String)?.let { b.setScript(it) }
            (o["region"] as? String)?.let { b.setRegion(it) }
            for ((k, u) in listOf("calendar" to "ca", "collation" to "co", "hourCycle" to "hc", "caseFirst" to "kf", "numberingSystem" to "nu"))
                (o[k] as? String)?.let { b.setUnicodeLocaleKeyword(u, it) }
            (o["numeric"] as? Boolean)?.let { b.setUnicodeLocaleKeyword("kn", if (it) "true" else "false") }
            b.build()
        } catch (e: Exception) {
            return NNJSONWriter.write(mapOf("error" to "Incorrect locale information provided"))
        }
        val max = ULocale.addLikelySubtags(l)
        val min = ULocale.minimizeSubtags(l)
        val week = Calendar.getWeekDataForRegion(max.country.ifEmpty { "001" })
        fun ecma(day: Int) = ((day + 5) % 7 + 1).toDouble() // ICU 1 = Sunday … 7 = Saturday → ECMA-402 1 = Monday … 7 = Sunday
        val weekend = ArrayList<Double>()
        var d = week.weekendOnset
        for (i in 0 until 7) { weekend.add(ecma(d)); if (d == week.weekendCease) break; d = d % 7 + 1 }
        val pattern = DateTimePatternGenerator.getInstance(l).getBestPattern("j")
        val cycle = when { pattern.contains('H') -> "h23"; pattern.contains('K') -> "h11"; pattern.contains('k') -> "h24"; else -> "h12" }
        val base = ULocale.Builder().setLanguage(l.language).setScript(l.script).setRegion(l.country).build().toLanguageTag()
        fun keyword(k: String) = l.getUnicodeLocaleType(k)
        return NNJSONWriter.write(mapOf(
            "tag" to l.toLanguageTag(), "baseName" to base, "language" to l.language.ifEmpty { "und" },
            "script" to l.script.ifEmpty { null }, "region" to l.country.ifEmpty { null },
            "calendar" to keyword("ca"), "collation" to keyword("co"), "hourCycle" to keyword("hc"), "caseFirst" to keyword("kf"),
            "numberingSystem" to keyword("nu"), "numeric" to (keyword("kn") == "true" || keyword("kn") == "yes"),
            "maximized" to max.toLanguageTag(), "minimized" to min.toLanguageTag(),
            "weekInfo" to mapOf("firstDay" to ecma(week.firstDayOfWeek), "weekend" to weekend.sorted(), "minimalDays" to week.minimalDaysInFirstWeek.toDouble()),
            "direction" to if (l.isRightToLeft) "rtl" else "ltr", "hourCycles" to listOf(keyword("hc") ?: cycle),
            "timeZones" to (l.country.ifEmpty { null }?.let { r ->
                TimeZone.getAvailableIDs(TimeZone.SystemTimeZoneType.CANONICAL_LOCATION, r, null).sorted() }),
        ))
    }

    /** `Intl.supportedValuesOf(key)` (ECMA-402 §8.3.2); an unknown key: null (a RangeError in JS). */
    private fun supportedValues(key: String): List<String>? = when (key) {
        "timeZone" -> TimeZone.getAvailableIDs(TimeZone.SystemTimeZoneType.CANONICAL_LOCATION, null, null).filter { it.contains('/') || it == "UTC" }.sorted()
        "currency" -> Currency.getAvailableCurrencies().map { it.currencyCode }.distinct().sorted()
        "calendar" -> listOf("buddhist", "chinese", "coptic", "dangi", "ethioaa", "ethiopic", "gregory", "hebrew", "indian", "islamic", "islamic-civil",
            "islamic-rgsa", "islamic-tbla", "islamic-umalqura", "iso8601", "japanese", "persian", "roc")
        "collation" -> listOf("compat", "emoji", "eor", "phonebk", "pinyin", "searchjl", "stroke", "trad", "unihan", "zhuyin")
        "numberingSystem" -> android.icu.text.NumberingSystem.getAvailableNames().filter { n ->
            try { !android.icu.text.NumberingSystem.getInstanceByName(n).isAlgorithmic } catch (e: Exception) { false } }.sorted()
        "unit" -> listOf("acre", "bit", "byte", "celsius", "centimeter", "day", "degree", "fahrenheit", "fluid-ounce", "foot", "gallon", "gigabit",
            "gigabyte", "gram", "hectare", "hour", "inch", "kilobit", "kilobyte", "kilogram", "kilometer", "liter", "megabit", "megabyte", "meter",
            "microsecond", "mile", "mile-scandinavian", "milliliter", "millimeter", "millisecond", "minute", "month", "nanosecond", "ounce", "percent",
            "petabyte", "pound", "second", "stone", "terabit", "terabyte", "week", "yard", "year")
        else -> null
    }

    private fun partType(f: DateFormat.Field?): String = when (f) {
        null -> "literal"
        DateFormat.Field.YEAR -> "year"; DateFormat.Field.MONTH -> "month"; DateFormat.Field.DAY_OF_MONTH -> "day"
        DateFormat.Field.DAY_OF_WEEK -> "weekday"; DateFormat.Field.HOUR0, DateFormat.Field.HOUR1, DateFormat.Field.HOUR_OF_DAY0, DateFormat.Field.HOUR_OF_DAY1 -> "hour"
        DateFormat.Field.MINUTE -> "minute"; DateFormat.Field.SECOND -> "second"; DateFormat.Field.AM_PM -> "dayPeriod"
        DateFormat.Field.TIME_ZONE -> "timeZoneName"; DateFormat.Field.ERA -> "era"; else -> "literal"
    }

    /** Before the islands bundle, on every engine: finds the Intl constructors the engine lacks (Hermes
     *  260318099: PluralRules, RelativeTimeFormat, ListFormat, Locale, DisplayNames, Segmenter) and puts lazy getters in their place, plus wrappers on
     *  the toLocale*String methods when there is no Intl at all; with the engine's own Intl (Hermes) those methods use
     *  its formatters, cached. The first use evaluates FACADE (from
     *  `__nnWeb.intl("facade")`), so a screen that never formats pays nothing. Its completion value says what it did. */
    const val BOOT = """(function (g) {
  "use strict";
  var I = typeof g.Intl === "object" && g.Intl ? g.Intl : null;
  var missing = ["NumberFormat", "DateTimeFormat", "PluralRules", "Collator", "RelativeTimeFormat", "ListFormat", "Locale", "DisplayNames", "Segmenter"]
    .filter(function (n) { return !I || typeof I[n] !== "function"; });
  // Number/Date toLocale*String and localeCompare on cached formatters (a few dozen at most) of `I`: Hermes's own build
  // a formatter per call (on the phone ~93x a reused one's cost); the facade (no Intl) installs them with its own.
  var locale = function (I) {
    var cache = Object.create(null), size = 0;
    var cached = function (C, l, o) {
      var k = C + JSON.stringify(l === undefined ? null : l) + JSON.stringify(o === undefined ? null : o);
      var f = cache[k];
      if (!f) { if (++size > 64) { cache = Object.create(null); size = 1; } f = cache[k] = new I[C](l, o); }
      return f;
    };
    var D = ["weekday", "year", "month", "day"], T = ["dayPeriod", "hour", "minute", "second", "fractionalSecondDigits"];
    var dto = function (o, req, defs) { // ECMA-402 ToDateTimeOptions
      o = Object.assign({}, o);
      var need = !o.dateStyle && !o.timeStyle;
      if (need && req !== "time") D.forEach(function (k) { if (o[k] !== undefined) need = false; });
      if (need && req !== "date") T.forEach(function (k) { if (o[k] !== undefined) need = false; });
      if (need && defs !== "time") { o.year = "numeric"; o.month = "numeric"; o.day = "numeric"; }
      if (need && defs !== "date") { o.hour = "numeric"; o.minute = "numeric"; o.second = "numeric"; }
      return o;
    };
    var def = function (p, n, f) { Object.defineProperty(p, n, { value: f, writable: true, configurable: true }); };
    var num = Number.prototype.valueOf, time = Date.prototype.getTime;
    var date = function (d, l, o, req, defs) { var t = time.call(d); return t !== t ? "Invalid Date" : cached("DateTimeFormat", l, dto(o, req, defs)).format(t); };
    def(Number.prototype, "toLocaleString", function toLocaleString(l, o) { return cached("NumberFormat", l, o).format(num.call(this)); });
    def(Date.prototype, "toLocaleDateString", function toLocaleDateString(l, o) { return date(this, l, o, "date", "date"); });
    def(Date.prototype, "toLocaleTimeString", function toLocaleTimeString(l, o) { return date(this, l, o, "time", "time"); });
    def(Date.prototype, "toLocaleString", function toLocaleString(l, o) { return date(this, l, o, "any", "all"); });
    def(String.prototype, "localeCompare", function localeCompare(that, l, o) {
      if (this == null) throw new TypeError("String.prototype.localeCompare called on null or undefined");
      return cached("Collator", l, o).compare(String(this), String(that));
    });
  };
  if (I && typeof I.NumberFormat === "function" && typeof I.DateTimeFormat === "function" && typeof I.Collator === "function") locale(I);
  // ES2021+ members Hermes 260318099 lacks on what it has, straight on the bridge (the facade adds them to its own):
  // DateTimeFormat#formatRange (DateIntervalFormat over the formatter's options; formatRangeToParts as one shared
  // literal) and Intl.supportedValuesOf
  var put = function (p, n, f) { if (typeof p[n] !== "function") Object.defineProperty(p, n, { value: f, writable: true, configurable: true }); };
  var range = function (P, opts) {
    var call = function (f, a, b) {
      if (a === undefined || b === undefined) throw new TypeError("startDate and endDate are required");
      var x = +a, y = +b;
      if (x !== x || y !== y) throw new RangeError("Invalid time value");
      var o = opts(f);
      return g.__nnWeb.intl("dtf.range", o.locale || "", JSON.stringify(o), x, y);
    };
    put(P, "formatRange", function formatRange(a, b) { return call(this, a, b); });
    put(P, "formatRangeToParts", function formatRangeToParts(a, b) { return [{ type: "literal", value: call(this, a, b), source: "shared" }]; });
  };
  var values = function (T) {
    put(T, "supportedValuesOf", function supportedValuesOf(key) {
      var r = JSON.parse(g.__nnWeb.intl("values", String(key)));
      if (!r) throw new RangeError("Invalid key : " + key);
      return r;
    });
  };
  if (I && typeof I.DateTimeFormat === "function") range(I.DateTimeFormat.prototype, function (f) { return f.resolvedOptions(); });
  // the engine's own date / time text with Chrome's plain spaces (Android's ICU: U+202F before AM / PM, U+2009 in
  // ranges), patched on the first use of Intl.DateTimeFormat (the toLocale* methods reach it through `cached`)
  if (I && typeof I.DateTimeFormat === "function") (function (DTF) {
    Object.defineProperty(I, "DateTimeFormat", { configurable: true, get: function () {
      Object.defineProperty(I, "DateTimeFormat", { value: DTF, writable: true, configurable: true });
      (function (P) {
        var sp = /[\u202f\u2009]/g, fix = function (s) { return typeof s === "string" ? s.replace(sp, " ") : s; };
        var d = Object.getOwnPropertyDescriptor(P, "format"), parts = P.formatToParts;
        if (d && d.get) {
          var get = d.get, bound = new WeakMap();
          Object.defineProperty(P, "format", { configurable: true, get: function () {
            var f = bound.get(this);
            if (!f) { var inner = get.call(this); f = function (x) { return fix(inner(x)); }; bound.set(this, f); }
            return f;
          } });
        } else if (d && typeof d.value === "function") {
          var fm = d.value;
          Object.defineProperty(P, "format", { value: function format(x) { return fix(fm.call(this, x)); }, writable: true, configurable: true });
        }
        if (typeof parts === "function") Object.defineProperty(P, "formatToParts", { writable: true, configurable: true, value: function formatToParts(x) {
          var r = parts.call(this, x);
          for (var i = 0; i < r.length; i++) r[i].value = fix(r[i].value);
          return r;
        } });
      })(DTF.prototype);
      return DTF;
    }, set: function (v) { Object.defineProperty(I, "DateTimeFormat", { value: v, writable: true, configurable: true }); } });
  })(I.DateTimeFormat);
  if (I) values(I);
  if (!missing.length) return "engine";
  var done = false;
  function install() {
    if (done) return;
    done = true;
    g.__nnIntlBase = { existing: I, missing: missing, locale: locale, range: range, values: values };
    (0, eval)(g.__nnWeb.intl("facade"));
  }
  if (!I) {
    Object.defineProperty(g, "Intl", { configurable: true,
      get: function () { install(); return g.Intl; },
      set: function (v) { Object.defineProperty(g, "Intl", { value: v, writable: true, configurable: true }); } });
    [[Number.prototype, "toLocaleString"], [Date.prototype, "toLocaleString"], [Date.prototype, "toLocaleDateString"],
     [Date.prototype, "toLocaleTimeString"], [String.prototype, "localeCompare"]].forEach(function (m) {
      Object.defineProperty(m[0], m[1], { configurable: true, writable: true,
        value: function () { install(); return m[0][m[1]].apply(this, arguments); } });
    });
  } else {
    missing.forEach(function (n) {
      Object.defineProperty(I, n, { configurable: true, get: function () { install(); return I[n]; } });
    });
  }
  return (I ? "engine+bridge:" : "bridge:") + missing.join(",");
})(globalThis)"""

    /** The ECMA-402 subset on android.icu, evaluated on the first use of something BOOT replaced. */
    const val FACADE = """(function (g) {
  var base = g.__nnIntlBase || { existing: null, missing: [], locale: function () {}, range: function () {}, values: function () {} };
  delete g.__nnIntlBase;
  var existing = base.existing;
  var web = g.__nnWeb;
  function L(l) { return l == null ? "" : Array.isArray(l) ? l.join(",") : String(l); }
  function O(o) { return JSON.stringify(o || {}); }
  function make(kind, l, o) { return JSON.parse(web.intl(kind + ".new", L(l), O(o))); }
  function NumberFormat(l, o) {
    if (!(this instanceof NumberFormat)) return new NumberFormat(l, o);
    var r = make("nf", l, o), id = r.id;
    this._r = r.resolved;
    this.format = function (n) { return web.intl("nf.format", id, Number(n)); };
  }
  NumberFormat.prototype.formatToParts = function (n) { return [{ type: "literal", value: this.format(n) }]; };
  NumberFormat.prototype.resolvedOptions = function () { return Object.assign({}, this._r); };
  function DateTimeFormat(l, o) {
    if (!(this instanceof DateTimeFormat)) return new DateTimeFormat(l, o);
    var r = make("dtf", l, o), id = r.id;
    this._id = id; this._r = r.resolved; this._o = Object.assign({}, o, { locale: r.resolved.locale, timeZone: r.resolved.timeZone });
    this.format = function (d) { return web.intl("dtf.format", id, d === undefined ? Date.now() : +d); };
  }
  DateTimeFormat.prototype.formatToParts = function (d) { return JSON.parse(web.intl("dtf.parts", this._id, d === undefined ? Date.now() : +d)); };
  DateTimeFormat.prototype.resolvedOptions = function () { return Object.assign({}, this._r); };
  base.range(DateTimeFormat.prototype, function (f) { return f._o; });
  function PluralRules(l, o) {
    if (!(this instanceof PluralRules)) throw new TypeError("Constructor Intl.PluralRules requires 'new'");
    this._id = web.intl("pr.new", L(l), O(o));
  }
  PluralRules.prototype.select = function (n) { return web.intl("pr.select", this._id, Number(n)); };
  PluralRules.prototype.resolvedOptions = function () { return { locale: "en-US", type: "cardinal" }; };
  function Collator(l, o) {
    if (!(this instanceof Collator)) return new Collator(l, o);
    var id = web.intl("coll.new", L(l), O(o));
    this.compare = function (a, b) { return web.intl("coll.compare", id, String(a), String(b)); };
  }
  Collator.prototype.resolvedOptions = function () { return { locale: "en-US", usage: "sort", sensitivity: "variant" }; };
  function RelativeTimeFormat(l, o) {
    if (!(this instanceof RelativeTimeFormat)) throw new TypeError("Constructor Intl.RelativeTimeFormat requires 'new'");
    this._id = web.intl("rtf.new", L(l), O(o)); this._l = L(l);
  }
  RelativeTimeFormat.prototype.format = function (v, unit) { return web.intl("rtf.format", this._id, Number(v), String(unit)); };
  // the number's parts (the locale's NumberFormat) where the formatted text has them, with their unit; literals around
  RelativeTimeFormat.prototype.formatToParts = function (v, unit) {
    var s = this.format(v, unit), NF = existing && existing.NumberFormat || NumberFormat;
    var parts = new NF(this._l, { maximumFractionDigits: 20 }).formatToParts(Math.abs(Number(v))), num = parts.map(function (p) { return p.value; }).join(""), i = s.indexOf(num);
    if (i < 0) return [{ type: "literal", value: s }];
    var u = String(unit).replace(/s$/, ""), out = i > 0 ? [{ type: "literal", value: s.slice(0, i) }] : [];
    parts.forEach(function (p) { out.push({ type: p.type, value: p.value, unit: u }); });
    if (i + num.length < s.length) out.push({ type: "literal", value: s.slice(i + num.length) });
    return out;
  };
  function ListFormat(l, o) {
    if (!(this instanceof ListFormat)) throw new TypeError("Constructor Intl.ListFormat requires 'new'");
    o = o === undefined ? {} : Object(o);
    var type = o.type === undefined ? "conjunction" : String(o.type), style = o.style === undefined ? "long" : String(o.style);
    if (["conjunction", "disjunction", "unit"].indexOf(type) < 0) throw new RangeError("Value " + type + " out of range for Intl.ListFormat options property type");
    if (["long", "short", "narrow"].indexOf(style) < 0) throw new RangeError("Value " + style + " out of range for Intl.ListFormat options property style");
    this._l = L(l); this._o = { type: type, style: style };
  }
  ListFormat.prototype.format = function (list) { return web.intl("lf.format", this._l, JSON.stringify(Array.from(list, String)), O(this._o)); };
  ListFormat.prototype.formatToParts = function (list) { return JSON.parse(web.intl("lf.parts", this._l, JSON.stringify(Array.from(list, String)), O(this._o))); };
  ListFormat.prototype.resolvedOptions = function () { return { locale: canon(this._l), type: this._o.type, style: this._o.style }; };
  function canon(l) { return web.intl("canon", l); }
  // Intl.DisplayNames: region, language, script, currency, calendar and dateTimeField names (android.icu)
  var DN_TYPES = ["language", "region", "script", "currency", "calendar", "dateTimeField"];
  function DisplayNames(l, o) {
    if (!(this instanceof DisplayNames)) throw new TypeError("Constructor Intl.DisplayNames requires 'new'");
    if (o === undefined) throw new TypeError("Required option type is missing");
    o = Object(o);
    var type = o.type, style = o.style === undefined ? "long" : String(o.style), fallback = o.fallback === undefined ? "code" : String(o.fallback);
    if (type === undefined) throw new TypeError("Required option type is missing");
    type = String(type);
    if (DN_TYPES.indexOf(type) < 0) throw new RangeError("Value " + type + " out of range for Intl.DisplayNames options property type");
    if (["long", "short", "narrow"].indexOf(style) < 0) throw new RangeError("Value " + style + " out of range for Intl.DisplayNames options property style");
    if (fallback !== "code" && fallback !== "none") throw new RangeError("Value " + fallback + " out of range for Intl.DisplayNames options property fallback");
    this._l = L(l); this._o = { locale: canon(this._l), style: style, type: type, fallback: fallback };
    if (type === "language") this._o.languageDisplay = o.languageDisplay === undefined ? "dialect" : String(o.languageDisplay);
  }
  DisplayNames.prototype.of = function of(code) {
    var r = JSON.parse(web.intl("dn.of", this._l, O(this._o), String(code)));
    if (r.error) throw new RangeError("invalid_argument");
    return r.name != null ? r.name : this._o.fallback === "none" ? undefined : r.code;
  };
  DisplayNames.prototype.resolvedOptions = function () { return Object.assign({}, this._o); };
  // Intl.Segmenter: grapheme, word and sentence segments (android.icu BreakIterator), computed once per segment() call
  var ITER = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
  function Segmenter(l, o) {
    if (!(this instanceof Segmenter)) throw new TypeError("Constructor Intl.Segmenter requires 'new'");
    o = o === undefined ? {} : Object(o);
    var gr = o.granularity === undefined ? "grapheme" : String(o.granularity);
    if (["grapheme", "word", "sentence"].indexOf(gr) < 0) throw new RangeError("Value " + gr + " out of range for Intl.Segmenter options property granularity");
    this._l = L(l); this._g = gr;
  }
  Segmenter.prototype.segment = function segment(input) {
    var s = String(input), l = this._l, gr = this._g, b = null;
    var bounds = function () { return b || (b = JSON.parse(web.intl("seg", l, gr, s))); };
    var data = function (i) {
      var r = bounds(), d = { segment: s.slice(r.b[i], r.b[i + 1]), index: r.b[i], input: s };
      if (gr === "word") d.isWordLike = r.w[i] === 1;
      return d;
    };
    var segments = {
      containing: function containing(n) {
        n = n === undefined ? 0 : Math.trunc(Number(n)) || 0;
        if (n < 0 || n >= s.length) return undefined;
        var r = bounds(), lo = 0, hi = r.b.length - 2;
        while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (r.b[mid] <= n) lo = mid; else hi = mid - 1; }
        return data(lo);
      },
    };
    segments[Symbol.iterator] = function () {
      var i = 0, it = Object.create(ITER);
      it.next = function () { return i < bounds().b.length - 1 ? { value: data(i++), done: false } : { value: undefined, done: true }; };
      Object.defineProperty(it, Symbol.toStringTag, { value: "Segmenter String Iterator", configurable: true });
      return it;
    };
    return segments;
  };
  Segmenter.prototype.resolvedOptions = function () { return { locale: canon(this._l), granularity: this._g }; };
  // Intl.Locale: the tag's parts, likely subtags, and the locale info methods (Chrome 130+) with their older getters
  function Locale(tag, o) {
    if (!(this instanceof Locale)) throw new TypeError("Constructor Intl.Locale requires 'new'");
    if (tag instanceof Locale) tag = tag.toString();
    else if (typeof tag !== "string" && (tag === null || typeof tag !== "object")) throw new TypeError("First argument to Intl.Locale constructor can't be empty or missing");
    var r = JSON.parse(web.intl("loc.new", String(tag), O(o)));
    if (r.error) throw new RangeError(r.error);
    Object.defineProperty(this, "_r", { value: r });
  }
  ["baseName", "language", "script", "region", "calendar", "caseFirst", "collation", "hourCycle", "numberingSystem", "numeric"].forEach(function (k) {
    Object.defineProperty(Locale.prototype, k, { configurable: true, get: function () { var v = this._r[k]; return v === null ? undefined : v; } });
  });
  Locale.prototype.toString = function toString() { return this._r.tag; };
  Locale.prototype.maximize = function maximize() { return new Locale(this._r.maximized); };
  Locale.prototype.minimize = function minimize() { return new Locale(this._r.minimized); };
  var info = {
    getWeekInfo: function (r) { return { firstDay: r.weekInfo.firstDay, weekend: r.weekInfo.weekend.slice(), minimalDays: r.weekInfo.minimalDays }; },
    getTextInfo: function (r) { return { direction: r.direction }; },
    getHourCycles: function (r) { return r.hourCycles.slice(); },
    getCalendars: function (r) { return [r.calendar || "gregory"]; },
    getNumberingSystems: function (r) { return [r.numberingSystem || "latn"]; },
    getTimeZones: function (r) { return r.timeZones ? r.timeZones.slice() : undefined; },
  };
  Object.keys(info).forEach(function (m) {
    var f = info[m];
    Object.defineProperty(Locale.prototype, m, { value: function () { return f(this._r); }, writable: true, configurable: true });
    Object.defineProperty(Locale.prototype, m.charAt(3).toLowerCase() + m.slice(4), { configurable: true, get: function () { return f(this._r); } });
  });
  Object.defineProperty(Locale.prototype, Symbol.toStringTag, { value: "Intl.Locale", configurable: true });
  var supported = function (l) { return l == null ? [] : [].concat(l); };
  [NumberFormat, DateTimeFormat, PluralRules, Collator, RelativeTimeFormat, ListFormat, DisplayNames, Segmenter].forEach(function (C) { C.supportedLocalesOf = supported; });
  var Intl = { NumberFormat: NumberFormat, DateTimeFormat: DateTimeFormat, PluralRules: PluralRules, Collator: Collator,
    RelativeTimeFormat: RelativeTimeFormat, ListFormat: ListFormat, Locale: Locale, DisplayNames: DisplayNames, Segmenter: Segmenter, getCanonicalLocales: supported };
  base.values(Intl);
  if (existing) {
    // an engine with a partial Intl (Hermes 260318099 has no PluralRules, RelativeTimeFormat, ListFormat, Locale,
    // DisplayNames, Segmenter): fill the gaps
    base.missing.forEach(function (n) { Object.defineProperty(existing, n, { value: Intl[n], writable: true, configurable: true }); });
    return "engine+bridge";
  }
  Object.defineProperty(g, "Intl", { value: Intl, writable: true, configurable: true });
  base.locale(Intl);
  return "bridge";
})(globalThis);"""
}

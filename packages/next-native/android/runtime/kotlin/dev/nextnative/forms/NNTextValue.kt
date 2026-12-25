// HTML's value sanitization of the single-line text inputs (HTML §4.10.5.1), as Chrome 156 applies it to a value set
// by props (`value`, `defaultValue`) or by script (`el.value = …`): the twin of NNTextControl.sanitize
// (ios/Runtime/Forms/NNTextControl.swift); and the autofill hint of an `autocomplete` (NNControl's spec). Pure, so the
// JVM suites run its vectors (android/tests/kotlin/DateValueTests.kt).

package dev.nextnative.forms

import dev.nextnative.style.clippedToSRGB

object NNTextValue {
    /** application/x-www-form-urlencoded, as browsers encode GET form queries: space → `+`, all but alphanumerics and
     *  `*-._` percent-encoded (`~` is `%7E`). iOS: NNForms.formEncode. */
    fun formEncode(s: String): String = java.net.URLEncoder.encode(s, "UTF-8").replace("%2A", "*")

    /** A GET form's URL (HTML's "mutate action URL"): the action with its query replaced by `query` and its #fragment
     *  kept (the page opens scrolled to it); no action path: the page's (`route`). An absolute URL keeps the `?` of an
     *  empty query as Chrome; an app route does not (Chrome asks for `/path?`, Next's router shows `/path`). iOS:
     *  NNForms.submit. An empty fragment (`action="#"`) on an app route is none (Next's router shows `/?k=v`): the
     *  navigation is the plain GET's (Next's scroll rule, no fragment hand-off). */
    fun getURL(action: String, route: String, query: String): String {
        val fragment = action.indexOf('#').let { if (it >= 0) action.substring(it) else "" }
        val base = action.substringBefore('#').substringBefore('?')
        if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:").containsMatchIn(action)) return "$base?$query$fragment"
        val path = if (base.isEmpty()) route.substringBefore('#').substringBefore('?') else base
        return path + (if (query.isEmpty()) "" else "?$query") + (if (fragment == "#") "" else fragment)
    }

    /** HTML's value sanitization of a colour input (Chrome 157 and Safari alike): a CSS colour, made opaque and serialized
     *  as sRGB `#rrggbb` (`red` → #ff0000, `#ABC` → #aabbcc), else #000000. iOS: NNColorControl.sanitize. */
    fun color(v: String?): String {
        val c = v?.let { dev.nextnative.style.NNColor.fromCss(it) } ?: return "#000000"
        val s = if (c.displayP3) c.clippedToSRGB else c
        fun byte(x: Double) = Math.round(x.coerceIn(0.0, 1.0) * 255).toInt()
        return String.format(java.util.Locale.ROOT, "#%02x%02x%02x", byte(s.r), byte(s.g), byte(s.b))
    }

    /** HTML's "strip and collapse ASCII whitespace" (an option's text, its value and label without those attributes:
     *  forms.js `option.text`, iOS NNSelectControl.readOptions). */
    fun collapse(s: String): String = s.replace(ASCII_SPACES, " ").trim(' ')
    private val ASCII_SPACES = Regex("[\\t\\n\\u000C\\r ]+")

    /** HTML `autocomplete` field names -> Android autofill hints: View.AUTOFILL_HINT_* and androidx HintConstants' values
     *  (javap of androidx.autofill 1.3.0; the address parts are "streetAddress", "addressLocality", … without a
     *  "postalAddress" prefix), plain strings the autofill services read, no AndroidX; iOS: NNKeyboardConfig.contentTypes. */
    private val AUTOFILL = mapOf(
        "name" to "name", "given-name" to "personGivenName", "additional-name" to "personMiddleName", "family-name" to "personFamilyName",
        "honorific-prefix" to "personNamePrefix", "honorific-suffix" to "personNameSuffix", "email" to "emailAddress",
        "username" to "username", "current-password" to "password", "new-password" to "newPassword", "one-time-code" to "smsOTPCode",
        "tel" to "phone", "tel-national" to "phoneNational", "tel-country-code" to "phoneCountryCode",
        "street-address" to "postalAddress", "address-line1" to "streetAddress", "address-line2" to "extendedAddress",
        "address-level1" to "addressRegion", "address-level2" to "addressLocality", "country" to "addressCountry",
        "country-name" to "addressCountry", "postal-code" to "postalCode", "cc-number" to "creditCardNumber",
        "cc-exp" to "creditCardExpirationDate", "cc-exp-month" to "creditCardExpirationMonth", "cc-exp-year" to "creditCardExpirationYear",
        "cc-csc" to "creditCardSecurityCode", "bday" to "birthDateFull", "bday-day" to "birthDateDay", "bday-month" to "birthDateMonth",
        "bday-year" to "birthDateYear", "sex" to "gender",
    )

    /** The autofill hint of a field: its `autocomplete`'s field name (the last token: "shipping postal-code", "username
     *  webauthn"), or for a password field without one, "password" (iOS too); "off" or an unknown name: none. */
    fun autofillHint(autoComplete: String?, type: String): String? {
        val tokens = autoComplete?.lowercase()?.split(' ', '\t', '\n')?.filter { it.isNotEmpty() && it != "webauthn" }
        if (tokens.isNullOrEmpty()) return if (type == "password") "password" else null
        return AUTOFILL[tokens.last()]
    }

    private val TYPES = setOf("text", "search", "tel", "password", "url", "email")
    private val ascii = { c: Char -> c == ' ' || c == '\t' || c == '\n' || c == '\u000C' || c == '\r' }

    /** text, search, tel and password strip line breaks (LF, CR); url also strips leading and trailing ASCII whitespace;
     *  email too, each comma-separated address of a `multiple` one; number keeps a valid floating-point number only (else
     *  ""). Other types keep the value as given. */
    fun sanitize(v: String, type: String, multiple: Boolean): String {
        if (type == "number") return if (v.isEmpty() || NNNumberValue.parse(v) != null) v else "" // not a valid float: ""
        if (type !in TYPES) return v
        val s = v.replace("\n", "").replace("\r", "")
        if (type != "url" && type != "email") return s
        return (if (type == "email" && multiple) s.split(",").joinToString(",") { it.trim(ascii) } else s).trim(ascii)
    }
}

/** A text field's input in arrival order, as Chrome's one renderer input queue keeps it: a soft-keyboard key whose keyDown
 *  is still on nn-core (JS busy) holds the IME edits after it (commit, composition, delete), so a key pressed while JS is
 *  busy never lands after later typing (NNEditText, render/NNControlView.kt). A hardware key holds none: the IME saw it
 *  first and its reaction (finishing the composition) can reach the field after the key. Main thread only. Pure, so the
 *  JVM suite runs it. */
class NNKeyQueue<K>(private val replay: (K) -> Unit) {
    private class Key<K>(val key: K, val holdsEdits: Boolean) { var decided = false; var apply = false }
    private val queue = ArrayDeque<Any>()
    private var holding = 0

    /** A key sent to the page: the handle `decided` takes when its keyDown returns. */
    fun hold(key: K, holdsEdits: Boolean = true): Any = Key(key, holdsEdits).also { queue.addLast(it); if (holdsEdits) holding++ }

    /** An IME edit: now when no soft key waits (its own result), else after the keys ahead (`held` stands for its result). */
    fun <T> edit(held: T, op: () -> T): T = if (holding == 0) op() else { queue.addLast({ op(); Unit }); held }

    /** The key's keyDown returned: applied (`replay`) unless prevented, then what waited behind it, up to the next pending key. */
    @Suppress("UNCHECKED_CAST")
    fun decided(handle: Any, apply: Boolean) {
        (handle as Key<K>).apply { decided = true; this.apply = apply }
        while (queue.isNotEmpty()) {
            val head = queue.first()
            if (head is Key<*> && !head.decided) return
            queue.removeFirst()
            if (head is Key<*>) { if (head.holdsEdits) holding--; if (head.apply) replay(head.key as K) } else (head as () -> Unit)()
        }
    }
}

/** `<input type=number>`'s numbers as Chrome 157 reads them (number_input_type.cc, step_range.cc): HTML's valid
 *  floating-point number (an optional "-", digits with an optional fraction or a fraction alone, an optional exponent; no
 *  "+", no trailing ".", finite), the step range (min, max, step, the step base: min, else the value attribute, else 0)
 *  and its step mismatch with the nearest valid values. The twin of NNNumberValue (ios/Runtime/Forms/NNTextControl.swift). */
object NNNumberValue {
    private val FLOAT = Regex("^-?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?$")

    fun parse(s: String): Double? {
        if (!FLOAT.matches(s)) return null
        return s.toDoubleOrNull()?.takeIf { it.isFinite() }
    }

    private fun number(v: String?): Double? = v?.let(::parse)

    class Range(val min: Double?, val max: Double?, val step: Double?, val base: Double)

    /** `step="any"` has no step; a missing, invalid or non-positive step is 1. Props read as strings (NNForms.string). */
    fun range(min: String?, max: String?, step: String?, valueAttribute: String?): Range {
        val lo = number(min)
        val s = if (step?.lowercase() == "any") null else number(step)?.takeIf { it > 0 } ?: 1.0
        return Range(lo, number(max), s, lo ?: number(valueAttribute) ?: 0.0)
    }

    /** null when `v` is on a step (Chrome's StepRange::StepMismatch, its float tolerance), else the nearest valid values
     *  (InputType::ValidationMessage's candidates: one when the other is past a limit). */
    fun stepMismatch(v: Double, r: Range): List<Double>? {
        val step = r.step ?: return null
        val d = Math.abs(v - r.base)
        if (!d.isFinite() || d / 9_007_199_254_740_992.0 > step) return null
        val rem = Math.abs(d - step * dev.nextnative.model.NNSwift.rounded(d / step)); val err = step / 16_777_216.0
        if (!(err < rem && rem < step - err)) return null
        val lo = r.min ?: -Double.MAX_VALUE; val hi = r.max ?: Double.MAX_VALUE
        val inRange = Math.max(lo, Math.min(v, hi))
        val rounded = tidy(r.base + dev.nextnative.model.NNSwift.rounded((inRange - r.base) / step) * step)
        var c1 = if (rounded > hi) tidy(rounded - step) else if (rounded < lo) tidy(rounded + step) else rounded
        if (c1 < lo || c1 > hi) c1 = inRange
        val c2 = tidy(if (c1 < v) c1 + step else c1 - step)
        return if (!c2.isFinite() || c2 < lo || c2 > hi) listOf(c1) else listOf(Math.min(c1, c2), Math.max(c1, c2))
    }

    /** Chrome steps in decimal arithmetic: 15 significant digits stand for it (0.1 × 3 is 0.3). */
    fun tidy(x: Double): Double = if (!x.isFinite()) x else java.math.BigDecimal(x).round(java.math.MathContext(15)).toDouble()

    /** A number in a validation message: the device locale's decimal separator, exponents as they are (LocalizeValue). */
    fun display(x: Double): String {
        val s = dev.nextnative.flight.FlightJSON.numberString(x)
        return if (s.contains("e")) s else s.replace('.', java.text.DecimalFormatSymbols.getInstance().decimalSeparator)
    }

    /** Chrome's messages for a number field's value: bad input, range, step. */
    fun error(value: String, r: Range): NNInvalid? {
        val n = parse(value) ?: return NNInvalid("badInput", "Please enter a number.")
        r.min?.let { if (n < it) return NNInvalid("rangeUnderflow", "Value must be greater than or equal to ${display(it)}.") }
        r.max?.let { if (n > it) return NNInvalid("rangeOverflow", "Value must be less than or equal to ${display(it)}.") }
        val near = stepMismatch(n, r) ?: return null
        return NNInvalid("stepMismatch", if (near.size == 1) "Please enter a valid value. The nearest valid value is ${display(near[0])}."
        else "Please enter a valid value. The two nearest valid values are ${display(near[0])} and ${display(near[1])}.")
    }
}

/** A failed constraint: its ValidityState flag (forms.js validity) and Chrome's message (exact-rules). iOS: NNInvalid. */
data class NNInvalid(val flag: String, val message: String)

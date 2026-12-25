// forms/NNDateValue.kt: the date and time inputs' value formats, the same vectors as ios/Tests/DOM/main.swift's
// native-inputs block (Chrome 156's valueAsNumber for the same strings). Run by tests/run.sh.

import dev.nextnative.forms.NNDateValue
import dev.nextnative.forms.NNDateValue.Kind
import java.util.Locale
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    fun check(ok: Boolean, message: String) { if (!ok) { failures++; println("FAIL $message") } }
    val numbers = listOf(NNDateValue.number(Kind.DATE, "2024-05-01"), NNDateValue.number(Kind.MONTH, "2024-03"), NNDateValue.number(Kind.WEEK, "2024-W05"),
        NNDateValue.number(Kind.TIME, "10:07"), NNDateValue.number(Kind.DATETIME_LOCAL, "2024-05-01T09:00"), NNDateValue.number(Kind.DATE, "2024-02-30"),
        NNDateValue.number(Kind.WEEK, "2025-W53"), NNDateValue.number(Kind.WEEK, "2020-W53"))
    check(numbers == listOf(1714521600000.0, 650.0, 1706486400000.0, 36420000.0, 1714554000000.0, null, null, 1609113600000.0), "numbers $numbers")
    val sanitized = listOf(NNDateValue.sanitize(Kind.DATETIME_LOCAL, "2024-05-07 08:30:00"), NNDateValue.sanitize(Kind.TIME, "08:30:00.500"),
        NNDateValue.sanitize(Kind.TIME, "8:30"), NNDateValue.sanitize(Kind.MONTH, "2024-13"), NNDateValue.sanitize(Kind.WEEK, "2024-W19"), NNDateValue.sanitize(Kind.DATE, "2024-02-29"))
    check(sanitized == listOf("2024-05-07T08:30", "08:30:00.500", "", "", "2024-W19", "2024-02-29"), "sanitized $sanitized")
    // Chrome 156 keeps a valid value as written (value and FormData); only datetime-local is normalized
    // ( s1-s8)
    val kept = listOf(NNDateValue.sanitize(Kind.TIME, "10:07:00"), NNDateValue.sanitize(Kind.TIME, "10:07:00.000"), NNDateValue.sanitize(Kind.TIME, "10:07:00.5"),
        NNDateValue.sanitize(Kind.DATE, "02024-05-07"), NNDateValue.sanitize(Kind.MONTH, "02024-05"), NNDateValue.sanitize(Kind.WEEK, "02024-W05"),
        NNDateValue.sanitize(Kind.DATETIME_LOCAL, "2024-05-07 08:00:00"), NNDateValue.sanitize(Kind.DATETIME_LOCAL, "02024-05-07T08:37:00.5"), NNDateValue.sanitize(Kind.TIME, "+1:00"))
    check(kept == listOf("10:07:00", "10:07:00.000", "10:07:00.5", "02024-05-07", "02024-05", "02024-W05", "2024-05-07T08:00", "2024-05-07T08:37:00.5", ""), "sanitized as Chrome $kept")
    // Chrome 156's stepMismatch nearest values, times too (validity.html t4-t8, l2, l3, d4); null on a step
    fun nearest(k: Kind, v: String, step: Double?, base: String) = NNDateValue.stepMismatch(k, v, step, NNDateValue.number(k, base)!!)?.toList()
    val steps = listOf(nearest(Kind.TIME, "10:07", 900.0, "09:00"), nearest(Kind.TIME, "10:07", 60.0, "09:00:30"), nearest(Kind.TIME, "10:07:30", null, "10:07"),
        nearest(Kind.TIME, "09:02", 90.0, "09:00"), nearest(Kind.TIME, "09:00:00.25", 0.5, "09:00"), nearest(Kind.DATETIME_LOCAL, "2024-05-07T08:37", 900.0, "2024-05-07T08:00"),
        nearest(Kind.DATETIME_LOCAL, "2024-05-07T08:37:30", null, "2024-05-07T08:37"), nearest(Kind.DATE, "2024-05-03", 7.0, "2024-05-01"), nearest(Kind.TIME, "10:15", 900.0, "09:00"))
    check(steps == listOf(listOf("10:00", "10:15"), listOf("10:06:30", "10:07:30"), listOf("10:07", "10:08"), listOf("09:01:30", "09:03:00"), listOf("09:00:00", "09:00:00.5"),
        listOf("2024-05-07T08:30", "2024-05-07T08:45"), listOf("2024-05-07T08:37", "2024-05-07T08:38"), listOf("2024-05-01", "2024-05-08"), null), "stepMismatch $steps")
    val strings = listOf(NNDateValue.string(Kind.WEEK, 1706486400000.0, false), NNDateValue.string(Kind.MONTH, 650.0, false),
        NNDateValue.snapped(Kind.DATE, "2024-05-06", "2024-05-01", null, 7.0, null), NNDateValue.snapped(Kind.TIME, "10:07", null, null, 900.0, null),
        NNDateValue.snapped(Kind.DATE, "2024-07-09", null, "2024-06-30", null, null))
    check(strings == listOf("2024-W05", "2024-03", "2024-05-08", "10:00", "2024-06-30"), "strings and snapping $strings")
    // the JVM has no getBestDateTimePattern: the skeleton is the pattern ("ddMMyyyy" has no literals)
    val us = Locale.US
    check(NNDateValue.placeholder(Kind.DATE, false, us) == "ddmmyyyy" && NNDateValue.display(Kind.WEEK, "2024-W05", false, us) == "Week 05, 2024",
        "faces: ${NNDateValue.placeholder(Kind.DATE, false, us)} ${NNDateValue.display(Kind.WEEK, "2024-W05", false, us)}")
    // Chrome's field widths in a font with 8 px digits and literals (monospace 13.33 px): 115 / 53
    val mono = { s: String -> s.length * 8f }
    check(NNDateValue.editWidth(Kind.WEEK, false, us, mono) == 133f, "week width ${NNDateValue.editWidth(Kind.WEEK, false, us, mono)} (Chrome 133)")
    // element-leftovers (d): single-line text inputs' value sanitization (forms/NNTextValue.kt), ios/Tests/DOM's vectors
    val text = listOf(Triple("text", "a\nb\r\nc", false), Triple("search", " q\n", false), Triple("tel", "+1\n 2", false), Triple("password", "p\na ss", false),
        Triple("url", "  https://x.y/\n  ", false), Triple("email", " a@b.c ", false), Triple("email", " a@b.c , d@e.f ", true), Triple("number", "1\n", false))
        .map { dev.nextnative.forms.NNTextValue.sanitize(it.second, it.first, it.third) }
    check(text == listOf("abc", " q", "+1 2", "pa ss", "https://x.y/", "a@b.c", "a@b.c,d@e.f", ""), "single-line value sanitization $text")
    // html-elements-4 (a): number's sanitization and step mismatch (NNNumberValue; Chrome 157's `input.value` after setting
    // each, and its validationMessage candidates:), ios/Tests/DOM's vectors
    val floats = listOf("1", ".5", "-.5", "5.", "+1", "1e3", "1E-2", "1e+3", "0x10", " 1", "1 ", "Infinity", "NaN", "1e309", "-0", "00012", "1,5", "-", "1e", ".", "")
        .map { dev.nextnative.forms.NNTextValue.sanitize(it, "number", false) }
    check(floats == listOf("1", ".5", "-.5", "", "", "1e3", "1E-2", "1e+3", "", "", "", "", "", "", "-0", "00012", "", "", "", "", ""), "number sanitization $floats")
    val N = dev.nextnative.forms.NNNumberValue
    val stepCases = listOf(Pair(N.range("1", "10", "0.5", null), 2.3), Pair(N.range("1", "10", "0.5", null), 1.25), Pair(N.range("1", "10", "0.5", null), 9.9),
        Pair(N.range("1", "10", "0.5", null), 10.0), Pair(N.range("1", "10", "3", null), 9.0), Pair(N.range("1", "10", "3", null), 2.0),
        Pair(N.range("0", null, "0.1", null), 0.15), Pair(N.range("1.5", "100000", "1.5", null), 2000.2), Pair(N.range(null, null, null, null), 1234567.5),
        Pair(N.range("1", "5", "2", null), 4.9), Pair(N.range(null, null, "0.1", null), 0.3), Pair(N.range("0.3", null, null, null), 1.3),
        Pair(N.range(null, null, null, "0.25"), 1.25), Pair(N.range("1", "9", "3", null), 8.5), Pair(N.range(null, null, "any", null), 0.5))
        .map { N.stepMismatch(it.second, it.first)?.joinToString(" ") { v -> dev.nextnative.flight.FlightJSON.numberString(v) } ?: "-" }
    check(stepCases == listOf("2 2.5", "1 1.5", "9.5 10", "-", "7 10", "1 4", "0.1 0.2", "1999.5 2001", "1234567 1234568", "3 5", "-", "-", "-", "7", "-"), "number steps $stepCases")
    // html-elements-4 (c): the WebVTT parser (render/NNWebVTT.kt), ios/Tests/DOM's vectors: header lines and a NOTE block
    // skipped, an identifier, tags (b/i/u styled, c/v/ruby kept, rt dropped), character references, hours, settings (the
    // last line: wins, invalid ones skipped), a block with a bad timestamp skipped
    val vtt = dev.nextnative.render.NNWebVTT.parse("WEBVTT - title\nX-header: ignored\n\nNOTE a comment\nwith two lines\n\nintro\n00:00.000 --> 00:01.500\nHello, <b>bold</b> <i>it</i> &amp; <u>u</u>&lt;3 <c.yellow>c</c> <v Ann>voice</v><ruby>漢<rt>kan</rt></ruby>\n\n01:02:03.004 --> 01:02:05.000 line:0 position:10%,line-left size:50% align:start\ntwo\nlines\n\n00:05.000 --> 00:06.000 line:80% line:-2 align:bogus size:120%\nx\n\nbad --> 00:07.000\nskipped\n")!!.map { c ->
        "${c.id}|${c.start}|${c.end}|${c.line ?: -999.0}|${c.snapToLines}|${c.position ?: -1.0}|${c.positionAlign}|${c.size}|${c.align}|" +
            c.runs.joinToString("/") { r -> r.text + (if (r.bold) "B" else "") + (if (r.italic) "I" else "") + (if (r.underline) "U" else "") }
    }
    check(vtt == listOf("intro|0.0|1.5|-999.0|true|-1.0|auto|100.0|center|Hello, /boldB/ /itI/ & /uU/<3 c voice漢", "|3723.004|3725.0|0.0|true|10.0|line-left|50.0|start|two\nlines", "|5.0|6.0|-2.0|true|-1.0|auto|100.0|center|x"), "WebVTT cues $vtt")
    check(dev.nextnative.render.NNWebVTT.parse("WEBVTTX\n\n00:00.000 --> 00:01.000\nno") == null && dev.nextnative.render.NNWebVTT.timestamp("1:00.000") == null
        && dev.nextnative.render.NNWebVTT.entities("&#x41;&#66;&bogus;&nbsp;") == "AB&bogus;\u00A0", "WebVTT header, timestamps, references")
    // html-elements-4 fix: ASCII digits only in timestamps and percentages (WebVTT §6.3), a hours field beyond 64 bits
    // rejected (toInt threw); ios/Tests/DOM's vectors
    val tsGot = listOf("00:+1.000", "+0:01.000", "-01:00:01.000", "00:01.+00", "0a:01.000", "\u0660\u0660:01.000", "123:00:00.000", "12345678901234567890:00:00.000", "00:59.999").joinToString(" ") { (dev.nextnative.render.NNWebVTT.timestamp(it) ?: "nil").toString() }
    check(tsGot == "nil nil nil nil nil nil 442800.0 nil 59.999", "WebVTT timestamps of ASCII digits only: $tsGot")
    val setGot = listOf("00:00.000 --> 00:01.000 position:0x10% size:+50% line:1e1%", "00:00.000 --> 00:01.000 size:5d% position:.5% line:+2", "00:00.000 --> 00:01.000 size:50.25% position:100.0% line:-1.5", "00:00.000 --> 00:01.000 position:1.% size:\u0661\u0660% line:\u0662", "00:00.000 --> 00:01.000 line:12.5%").joinToString(" ") { l ->
        val c = dev.nextnative.render.NNWebVTT.timing(l)!!; "${c.position ?: -1.0}|${c.size}|${c.line ?: -999.0}|${c.snapToLines}" }
    check(setGot == "-1.0|100.0|-999.0|true -1.0|100.0|-999.0|true 100.0|50.25|-1.5|true -1.0|100.0|-999.0|true -1.0|100.0|12.5|false", "WebVTT percentages and line numbers of ASCII digits only: $setGot")
    val signed = dev.nextnative.render.NNWebVTT.parse("WEBVTT\n\n-01:00:00.000 --> 00:03.000\nneg\n\n00:+1.000 --> 00:03.000\nplus\n\n00:01.000 --> 00:02.000\nok\n")?.map { it.start } ?: emptyList()
    check(signed == listOf(1.0), "WebVTT cues with signed timestamps skipped: $signed")
    // android-key-events FORM-7: autofill hints of the `autocomplete` field names iOS maps too (NNKeyboardConfig.contentTypes),
    // the last token naming the field ("shipping postal-code", "username webauthn"), type=password without one: password
    val hints = listOf("one-time-code" to "text", "given-name" to "text", "family-name" to "text", "cc-exp" to "text", "cc-csc" to "text",
        "bday" to "text", "new-password" to "password", "address-level2" to "text", "shipping postal-code" to "text", "username webauthn" to "text",
        null to "password", "off" to "password", "off" to "text", "nickname" to "text", null to "text").map { dev.nextnative.forms.NNTextValue.autofillHint(it.first, it.second) }
    check(hints == listOf("smsOTPCode", "personGivenName", "personFamilyName", "creditCardExpirationDate", "creditCardSecurityCode", "birthDateFull",
        "newPassword", "addressLocality", "postalCode", "username", "password", null, null, null, null), "autofill hints $hints")
    // the address parts as HintConstants spells them (javap of androidx.autofill 1.3.0), not "postalAddress…"
    val address = listOf("address-line1", "address-line2", "address-level1", "address-level2", "country", "country-name", "street-address")
        .map { dev.nextnative.forms.NNTextValue.autofillHint(it, "text") }
    check(address == listOf("streetAddress", "extendedAddress", "addressRegion", "addressLocality", "addressCountry", "addressCountry", "postalAddress"),
        "autofill address hints $address")
    // android-key-events skeptic: keys and IME edits in arrival order (NNKeyQueue). Busy JS: Gboard taps a, s,
    // Backspace, d while "a"'s keyDown is out: the field reads "ad" (Chrome), not "as" (the IME edits passing the keys).
    run {
        val field = StringBuilder()
        val q = dev.nextnative.forms.NNKeyQueue<String> { k -> if (k == "Backspace") { if (field.isNotEmpty()) field.setLength(field.length - 1) } else field.append(k) }
        val a = q.hold("a")
        check(q.edit(true) { field.append("s"); false }, "a held edit returns its stand-in")
        val bs = q.hold("Backspace")
        q.edit(true) { field.append("d"); true }
        check(field.toString() == "", "nothing applied while the first key is out: $field")
        q.decided(bs, true) // a later keyDown returning first applies nothing before the earlier key
        check(field.toString() == "", "a later key waits for the earlier one: $field")
        q.decided(a, true)
        check(field.toString() == "ad", "keys and IME edits in order: $field")
        check(!q.edit(true) { field.append("!"); false } && field.toString() == "ad!", "no key out: an edit runs now, its own result")
        val x = q.hold("x"); q.edit(true) { field.append("y") }
        q.decided(x, false)
        check(field.toString() == "ad!y", "a prevented key drops, the edit behind it runs: $field")
        // a hardware key holds no IME edit (the IME saw it first: its finishComposingText may arrive after it)
        val hw = q.hold("h", holdsEdits = false); q.edit(true) { field.append("z") }
        check(field.toString() == "ad!yz", "an edit after a hardware key runs now: $field")
        q.decided(hw, true)
        check(field.toString() == "ad!yzh", "the hardware key applied when its keyDown returns: $field")
    }
    // tpcr-android-forms: GET form queries (FORM-14), colour values (FORM-9), option text (FORM-26) as Chrome 157 gives them
    // (iOS: NNForms.formEncode / submit, NNColorControl.sanitize, NNSelectControl)
    run {
        val T = dev.nextnative.forms.NNTextValue
        val q = listOf("q" to "a~b c*d", "c1" to "#000000").joinToString("&") { T.formEncode(it.first) + "=" + T.formEncode(it.second) }
        check(q == "q=a%7Eb+c*d&c1=%23000000", "GET query encoding: $q")
        val urls = listOf(T.getURL("/res#results", "/", q), T.getURL("/res#results", "/", ""), T.getURL("", "/a?x=1#top", "k=v"),
            T.getURL("/s?old=1", "/", "k=v"), T.getURL("https://e.com/s?x#f", "/", ""),
            T.getURL("#", "/", "k=v%7Ew"), T.getURL("#selfanchor", "/", "")) // (fix round: `action="#"` is the plain GET's URL)
        check(urls == listOf("/res?$q#results", "/res#results", "/a?k=v", "/s?k=v", "https://e.com/s?#f", "/?k=v%7Ew", "/#selfanchor"), "GET form URLs: $urls")
        val colors = listOf(T.color(null), T.color("#FF00AA"), T.color("red"), T.color("#ABC"), T.color("transparent"), T.color("nope"), T.color("rgb(0 128 255 / 0.5)"))
        check(colors == listOf("#000000", "#ff00aa", "#ff0000", "#aabbcc", "#000000", "#000000", "#0080ff"), "colour sanitization: $colors")
        val texts = listOf(T.collapse("  ACME \n  Corp "), T.collapse("a\tb\u000Cc\r\nd"), T.collapse("a\u00A0 b"))
        check(texts == listOf("ACME Corp", "a b c d", "a\u00A0 b"), "option text: $texts")
    }
    println(if (failures == 0) "date values: all checks passed" else "date values: $failures failed")
    if (failures > 0) exitProcess(1)
}

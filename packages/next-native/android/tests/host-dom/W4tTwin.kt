import dev.nextnative.text.NNInlineContent

/** wpt-ext4-text's Kotlin twin, the text rules that need no device text (ios/Tests/DOM/main.swift `w4t:`): text-transform
 *  words (UAX #29) and Final_Sigma. */
fun main() {
    var failures = 0
    var n = 0
    fun check(ok: Boolean, what: String) { n++; if (!ok) { failures++; println("FAIL $what") } }
    for ((s, want) in listOf("cancel·lar un·e" to "Cancel·lar Un·e", "don't e.g. a:b node.js a．b a：b" to "Don't E.G. A:B Node.Js A．B A：B", "1·e 1.e f·2g" to "1·E 1.E F·2g",
        "ⅰⅰⅰ ⓐⓐ ↄↄ" to "Ⅰⅰⅰ Ⓐⓐ Ↄↄ", "ab_cd (_h __x" to "Ab_cd (_h __x", "ab\u200Ccd ab\u00ADcd ab\u200Bcd" to "Ab\u200Ccd Ab\u00ADcd Ab\u200BCd",
        "東a あb 한c" to "東A あB 한C", "ab-cd/ef,gh" to "Ab-Cd/Ef,Gh", "iPhone 1ab a1b" to "IPhone 1ab A1b", "ab﹕cd ab‧cd" to "Ab﹕Cd Ab‧cd")) {
        val got = NNInlineContent.transform(s, "capitalize", -1)
        check(got == want, "capitalize $s: $got (Chrome: $want)")
    }
    for ((s, want) in listOf("ΟΔΥΣΣΕΥΣ" to "οδυσσευς", "ΑΣ ΑΣ. Σ ΑΣ'Α" to "ας ας. σ ασ'α", "ABC Ä" to "abc ä")) {
        val got = NNInlineContent.transform(s, "lowercase", -1)
        check(got == want, "lowercase $s: $got (Chrome: $want)")
    }
    println("w4t twin: ${n - failures} / $n")
    if (failures > 0) System.exit(1)
}

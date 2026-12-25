// Real Android ICU calls on either side of the public field-name (30) and list-parts (33) APIs.
import android.os.Build
import dev.nextnative.js.NNIntl
import dev.nextnative.model.NNJSON

fun main() = checkIntlCompatibility(::println)

fun checkIntlCompatibility(log: (String) -> Unit) {
    fun plural(tag: String) = NNIntl.call("pr.new", listOf(tag, "{}"))
    val first = plural("en-US")
    repeat(100) { plural("fr-x-test$it") }
    val cache = NNIntl::class.java.getDeclaredField("objects").apply { isAccessible = true }.get(NNIntl) as Map<*, *>
    check(cache.size <= 64 && !cache.containsKey(first)) { "unbounded formatter cache or no eviction" }
    check(NNIntl.call("pr.select", listOf(first, 1.0)) == "one")
    check(NNIntl.call("pr.select", listOf(first, 0.0)) == "other")
    log("Intl formatter survives cache eviction")
    fun list(locale: String, raw: String) {
        val args = listOf(locale, raw, "{}")
        val formatted = NNIntl.call("lf.format", args) as String
        val parts = NNJSON.asList(NNJSON.parse(NNIntl.call("lf.parts", args) as String))!!.map { NNJSON.asObject(it)!! }
        check(parts.joinToString("") { it["value"].toString() } == formatted) { "$locale $raw $parts vs $formatted" }
        val values = NNJSON.asList(NNJSON.parse(raw))!!.filter { it != "" }
        check(parts.filter { it["type"] == "element" }.map { it["value"] } == values) { parts }
        check(parts.zipWithNext().none { (a, b) -> a["type"] == "literal" && b["type"] == "literal" }) { parts }
    }
    list("en-US", "[]")
    list("en-US", """["single"]""")
    list("en-US", """["and", "B", "and"]""")
    list("en-US", """["\uFFFC", "\uFFFD\uFFFC", "\uFFFC"]""")
    list("es-ES", """["a", "i"]""")
    list("es-ES", """["uno", "dos", "inviernos"]""")
    list("he-IL", """["שלום", "Paris"]""")
    list("en-US", """[""]""")
    list("he-IL", """["שלום", ""]""")
    list("es-ES", """["a", "", "i"]""")
    list("en-US", """["", "", ""]""")
    log("Intl list parts passed on API ${Build.VERSION.SDK_INT}")

    fun field(code: String, locale: String = "en-US"): Map<String, Any?> {
        val options = """{"type":"dateTimeField","style":"long"}"""
        return NNJSON.asObject(NNJSON.parse(NNIntl.call("dn.of", listOf(locale, options, code)) as String))!!
    }
    val year = field("year")
    check(year["code"] == "year" && year["name"] == "year") { year }
    val german = field("year", "de-DE")
    check(german["name"] == "Jahr") { german }
    check(field("notAField")["error"] == "invalid_argument")
    log("Intl display name validation and fallback passed on API ${Build.VERSION.SDK_INT}")
}

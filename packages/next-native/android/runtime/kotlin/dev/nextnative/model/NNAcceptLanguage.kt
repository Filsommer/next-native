// Accept-Language as Chrome sends it (nda-request-headers): net::HttpUtil::ExpandLanguageList, then
// GenerateAcceptLanguageHeader, over the device's language list (app/NNHttp.kt reads LocaleList) as Chrome on Android
// derives it (`languages`: language + country, nda-request-headers fix). Android only: iOS's
// requests carry CFNetwork's header, which is Mobile Safari's (the first language and its base: `de-DE,de;q=0.9`).
// Core (no android.*): the JVM harness checks it (tests/kotlin/AcceptLanguageTests.kt).

package dev.nextnative.model

object NNAcceptLanguage {
    /** The device's languages as Chrome on Android lists them (LocaleUtils.toLanguageTag, `navigator.languages`):
     *  language + country only, so `zh-Hant-TW` → `zh-TW`, `sr-Latn-RS` → `sr-RS`, `en-US-u-mu-celsius` → `en-US`;
     *  Chrome's legacy codes (`iw` → `he`, `in` → `id`, `ji` → `yi`, `tl` → `fil`); duplicates dropped. */
    fun languages(tags: List<String>): List<String> = LinkedHashSet<String>().apply {
        for (tag in tags) {
            val parts = tag.trim().split('-', '_')
            val lang = parts[0].lowercase().let { mapOf("iw" to "he", "in" to "id", "ji" to "yi", "tl" to "fil")[it] ?: it }
            if (lang.isEmpty()) continue
            // the region: the first 2-letter or 3-digit subtag before any singleton (extension / private use)
            val region = parts.drop(1).takeWhile { it.length > 1 }
                .firstOrNull { (it.length == 2 && it.all(Char::isLetter)) || (it.length == 3 && it.all(Char::isDigit)) }
            add(if (region == null) lang else "$lang-${region.uppercase()}")
        }
    }.toList()

    /** `[de-DE, en-US]` → `de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7`: each regional tag's base language after it (after the
     *  last of a run with the same base: `en-US, en-GB` → `en-US, en-GB, en`), duplicates dropped, q from 0.9 down by
     *  0.1 to 0.1 (Chrome 157 with `--accept-lang`). An empty list: Chrome's default, `en-US`. */
    fun header(tags: List<String>): String {
        val list = languages(tags).ifEmpty { listOf("en-US") }
        val out = LinkedHashSet<String>()
        for ((i, tag) in list.withIndex()) {
            out.add(tag)
            val base = tag.substringBefore('-')
            if (base != tag && list.getOrNull(i + 1)?.substringBefore('-') != base) out.add(base)
        }
        return out.withIndex().joinToString(",") { (i, l) -> if (i == 0) l else "$l;q=0.${maxOf(1, 10 - i)}" }
    }
}

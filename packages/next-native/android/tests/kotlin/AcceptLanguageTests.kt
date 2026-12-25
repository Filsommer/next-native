// Accept-Language as Chrome sends it (model/NNAcceptLanguage.kt, nda-request-headers): the first vector is Chrome 157's
// header with `--accept-lang=de-DE,en-US` on the probe, the
// others Chrome's ExpandLanguageList rules (data/chrome-lists.json: the same lists in Chrome 157).
import dev.nextnative.model.NNAcceptLanguage
import kotlin.system.exitProcess

fun main() {
    val vectors = listOf(
        listOf("de-DE", "en-US") to "de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7",
        listOf("en-US") to "en-US,en;q=0.9",
        listOf("en-US", "en-GB", "fr") to "en-US,en-GB;q=0.9,en;q=0.8,fr;q=0.7",
        listOf("de", "de-AT") to "de,de-AT;q=0.9",
        listOf("zh-Hant-TW", "ja-JP") to "zh-TW,zh;q=0.9,ja-JP;q=0.8,ja;q=0.7",
        // LocaleList's script subtags and -u- extensions: Chrome on Android keeps language + country (LocaleUtils), then
        // expands as above (Chrome 157 with --accept-lang=<the mapped list>: nda-request-headers-fix/data/chrome-lists.json)
        listOf("zh-Hant-TW", "en-US") to "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7",
        listOf("zh-Hans-CN") to "zh-CN,zh;q=0.9",
        listOf("sr-Latn-RS", "en-US") to "sr-RS,sr;q=0.9,en-US;q=0.8,en;q=0.7",
        listOf("en-US-u-mu-celsius", "en-US") to "en-US,en;q=0.9",
        listOf("ar-EG-u-nu-latn") to "ar-EG,ar;q=0.9",
        listOf("iw-IL", "in-ID", "tl-PH", "es-419") to "he-IL,he;q=0.9,id-ID;q=0.8,id;q=0.7,fil-PH;q=0.6,fil;q=0.5,es-419;q=0.4,es;q=0.3",
        listOf("pt-BR", "es", "fr-FR", "it-IT", "nl-NL", "sv-SE") to
            "pt-BR,pt;q=0.9,es;q=0.8,fr-FR;q=0.7,fr;q=0.6,it-IT;q=0.5,it;q=0.4,nl-NL;q=0.3,nl;q=0.2,sv-SE;q=0.1,sv;q=0.1",
        emptyList<String>() to "en-US,en;q=0.9",
    )
    var failed = 0
    // navigator.languages: the same list, before expansion (WebView: zh-TW,en-US on a zh-Hant-TW,en-US device)
    for ((tags, want) in listOf(
        listOf("zh-Hant-TW", "en-US") to listOf("zh-TW", "en-US"),
        listOf("en-US-u-mu-celsius", "en-US", "zh-Hant") to listOf("en-US", "zh"),
    )) {
        val got = NNAcceptLanguage.languages(tags)
        if (got != want) { failed++; println("FAIL languages $tags: $got (want $want)") }
    }
    for ((tags, want) in vectors) {
        val got = NNAcceptLanguage.header(tags)
        if (got != want) { failed++; println("FAIL $tags: $got (want $want)") }
    }
    println("accept-language: ${vectors.size + 2 - failed} / ${vectors.size + 2}")
    if (failed > 0) exitProcess(1)
}

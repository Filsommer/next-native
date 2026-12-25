// Font features: the OpenType feature settings of a computed style (font-kerning, the font-variant longhands,
// font-feature-settings), which text/NNFonts gives the paint. Pure, so the style harnesses check it on both runtimes.
// The twin of ios/Runtime/Style/NNFontFeatures.swift.

package dev.nextnative.style

object NNFontFeatures {
    /** The OpenType features a computed style asks for, as (tag, value) pairs, in
     *  CSS Fonts 4 §7.2's order (font-kerning, the font-variant longhands, then font-feature-settings; a later setting of
     *  a tag wins): empty when all are `normal`. The twin of ios/Runtime/Style/NNFontFeatures.swift. */
    /** `family`: the family the font is drawn in, whose @font-feature-values names font-variant-alternates takes.
     *  `face`: the face's `font-feature-settings` descriptor (CSS Fonts 4 §4.8), first: under every property (§7.2). */
    fun of(s: NNComputedStyle, family: String = "", face: String? = null): List<Pair<String, Int>> {
        if (face == null && s[NNProp.fontKerning].keyword == "auto" && s[NNProp.fontFeatureSettings].keyword == "normal" &&
            s[NNProp.fontVariantAlternates].keyword == "normal" &&
            VARIANT_PROPS.all { s[it].keyword == "normal" }) return emptyList() // the common case: nothing to look up
        val out = LinkedHashMap<String, Int>()
        fun settings(text: String) { // `"liga" 0, "ss01" 1` (the converter's form)
            for (item in text.split(',')) {
                val parts = item.split('"')
                if (parts.size < 2) continue
                val tag = parts[parts.size - 2]
                val rest = if (parts.size > 2) parts.last().trim() else ""
                if (tag.length == 4) out[tag] = rest.toIntOrNull() ?: 1
            }
        }
        if (face != null) settings(face)
        when (s[NNProp.fontKerning].keyword) {
            "normal" -> out["kern"] = 1
            "none" -> out["kern"] = 0
        }
        for (prop in VARIANT_PROPS) {
            val value = s[prop].keyword ?: continue
            if (value == "normal") continue
            for (word in value.split(' ')) for ((tag, on) in VARIANT_FEATURES[word] ?: emptyList()) out[tag] = on
        }
        // font-variant-alternates: the features of every family, then those of the family's @font-feature-values names
        val alt = s[NNProp.fontVariantAlternates].keyword
        if (alt != null && alt != "normal") {
            val segments = alt.split(';')
            val name = family.lowercase()
            settings(segments[0])
            for (seg in segments.drop(1)) {
                val eq = seg.indexOf('=')
                if (eq > 0 && seg.substring(0, eq) == name) settings(seg.substring(eq + 1))
            }
        }
        val text = s[NNProp.fontFeatureSettings].keyword
        if (text != null && text != "normal") settings(text)
        return out.entries.map { it.key to it.value }
    }

    /** The features as Paint.fontFeatureSettings text (`'smcp' 1, 'liga' 0`), empty for none. */
    fun css(s: NNComputedStyle, family: String = "", face: String? = null): String = of(s, family, face).joinToString(", ") { "'${it.first}' ${it.second}" }

    private val VARIANT_PROPS = arrayOf(NNProp.fontVariantLigatures, NNProp.fontVariantCaps, NNProp.fontVariantNumeric,
        NNProp.fontVariantEastAsian, NNProp.fontVariantPosition)
    /** The features of each font-variant keyword (CSS Fonts 4 §6). */
    private val VARIANT_FEATURES: Map<String, List<Pair<String, Int>>> = mapOf(
        "none" to listOf("liga" to 0, "clig" to 0, "dlig" to 0, "hlig" to 0, "calt" to 0),
        "common-ligatures" to listOf("liga" to 1, "clig" to 1), "no-common-ligatures" to listOf("liga" to 0, "clig" to 0),
        "discretionary-ligatures" to listOf("dlig" to 1), "no-discretionary-ligatures" to listOf("dlig" to 0),
        "historical-ligatures" to listOf("hlig" to 1), "no-historical-ligatures" to listOf("hlig" to 0),
        "contextual" to listOf("calt" to 1), "no-contextual" to listOf("calt" to 0),
        "small-caps" to listOf("smcp" to 1), "all-small-caps" to listOf("c2sc" to 1, "smcp" to 1), "petite-caps" to listOf("pcap" to 1),
        "all-petite-caps" to listOf("c2pc" to 1, "pcap" to 1), "unicase" to listOf("unic" to 1), "titling-caps" to listOf("titl" to 1),
        "lining-nums" to listOf("lnum" to 1), "oldstyle-nums" to listOf("onum" to 1), "proportional-nums" to listOf("pnum" to 1),
        "tabular-nums" to listOf("tnum" to 1), "diagonal-fractions" to listOf("frac" to 1), "stacked-fractions" to listOf("afrc" to 1),
        "ordinal" to listOf("ordn" to 1), "slashed-zero" to listOf("zero" to 1),
        "jis78" to listOf("jp78" to 1), "jis83" to listOf("jp83" to 1), "jis90" to listOf("jp90" to 1), "jis04" to listOf("jp04" to 1),
        "simplified" to listOf("smpl" to 1), "traditional" to listOf("trad" to 1), "full-width" to listOf("fwid" to 1),
        "proportional-width" to listOf("pwid" to 1), "ruby" to listOf("ruby" to 1),
        "sub" to listOf("subs" to 1), "super" to listOf("sups" to 1),
    )
}

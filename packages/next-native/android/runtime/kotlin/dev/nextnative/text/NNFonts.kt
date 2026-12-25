// Computed font properties → Typeface + TextPaint (the Android half of ios/Runtime/DOM/NNFonts.swift and of
// NNFontRegistry's loading; the face choice is the shared style/NNFontMatch.kt). Bundled next/font files are TTF (the
// compiler converts WOFF2, which Android rejects) and load with `Font.Builder` from the APK's assets, weight as the
// `wght` variation; unicode-range subsets follow as custom fallbacks, then the system `sans-serif` fallback chain
// (`Typeface.CustomFallbackBuilder`, API 29), so emoji and other scripts render as in Chrome on Android. Generic
// families map as Chrome on Android maps them: `system` (system-ui, sans-serif) is Roboto, as are Apple's ui-* generics and
// an unknown name, `monospace` monospace, `serif`, `standard` (the initial family) and `Times New Roman` serif; installed names resolve through the system font map's aliases (Arial and Helvetica are
// sans-serif). All sizes in device pixels: CSS px × density. Not thread-safe: nn-core only.

package dev.nextnative.text

import android.content.res.AssetManager
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import android.graphics.fonts.FontStyle
import android.text.TextPaint
import android.util.Log
import dev.nextnative.model.NNSwift
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNFontFace
import dev.nextnative.style.NNFontFeatures
import dev.nextnative.style.NNFontMatch
import dev.nextnative.style.NNFontUnits
import dev.nextnative.style.NNProp

class NNFonts(
    private val families: Map<String, List<NNFontFace>>,
    private val assets: AssetManager?,
    /** The bundle's directory in the assets (`nn`). */
    private val root: String,
    /** Device pixels per CSS px at creation (see [density]). */
    private val launchDensity: Float,
    /** Per bundled family, its unicode-range as (first, last) code point pairs; absent: every character. */
    private val ranges: Map<String, IntArray> = emptyMap(),
    /** Reads a font file by its path in the bundle (`fonts/x.ttf`) instead of the assets: a downloaded dev bundle. */
    private val reader: ((String) -> ByteArray)? = null,
    /** An app bundle's fonts (NNBundle): their density is the display's, which changes while the app runs ([display]). */
    private val followsDisplay: Boolean = false,
) {
    /** Device pixels per CSS px: an app bundle's follow the display's once its density changed while the app runs
     *  (Display size in Settings, a display of another density: MainActivity.onConfigurationChanged sets [display]). */
    val density: Float get() = if (followsDisplay && display > 0f) display else launchDensity

    /** These fonts and a document's own `@font-face` faces (an SVG file's: NNSVGFile.fonts), its faces first. */
    fun adding(faces: Map<String, List<NNFontFace>>): NNFonts = NNFonts(families + faces, assets, root, launchDensity, ranges, reader, followsDisplay)

    companion object {
        /** The display's density since it changed while the app runs (0: the launch's): set on nn-core before every
         *  document lays out again (NNNavigator.densityChanged). */
        @Volatile @JvmStatic var display = 0f
    }

    /** Whether `family`'s bundled faces cover a code point (their unicode-range); true for unbundled families. */
    fun covers(family: String, codePoint: Int): Boolean {
        val r = ranges[family] ?: return true
        var i = 0
        while (i < r.size) { if (codePoint >= r[i] && codePoint <= r[i + 1]) return true; i += 2 }
        return false
    }

    /** The families of a `font-family` list as the converter writes it (`A-no-space,B`: CSS Fonts 4 §5's fallback
     *  order, the system font implied after the last), less the installed families this device lacks ([onDevice]). */
    private fun families(keyword: String): List<String> {
        if (keyword.indexOf(',') < 0) return listOf(keyword)
        lists[keyword]?.let { return it }
        return keyword.split(',').filter { onDevice(it) }.ifEmpty { listOf("system") }.also { lists[keyword] = it }
    }
    private val lists = HashMap<String, List<String>>()

    /** Whether a family of a list is there to draw with: bundled, a generic, or a name of the system font map (fonts.xml's
     *  families and aliases, which Chrome on Android's font manager matches too). The installed families the converter
     *  keeps are iOS's (Hiragino, PingFang, Menlo, Avenir…): a list skips those Android lacks, as Chrome on Android does
     *  (`"Hiragino Mincho ProN", serif` is Noto Serif, `Menlo, monospace` monospace; CSS Fonts 4 §5). Typeface.create of
     *  a missing name returns the default typeface, as do sans-serif's own aliases (fonts.xml: arial, helvetica, tahoma,
     *  verdana). iOS has every installed family (the Swift twin needs no such check). */
    private fun onDevice(family: String): Boolean {
        if (families[family] != null || family == "system" || family == "sans-serif" || family == "monospace" || family == "serif" || family == "standard") return true
        if (family.startsWith("system")) return false // Apple's ui-serif / ui-monospace / ui-rounded: Chrome on Android skips them
        val name = family.lowercase()
        return name == "arial" || name == "helvetica" || name == "tahoma" || name == "verdana" ||
            available.getOrPut(name) { Typeface.create(name, Typeface.NORMAL) !== Typeface.DEFAULT }
    }
    private val available = HashMap<String, Boolean>()

    /** The first available font's family: the first of the list whose unicode-range covers U+0020 (CSS Fonts 4 §5), the
     *  system font when none does. The Swift twin is NNFonts.firstAvailable. */
    fun firstAvailable(keyword: String): String {
        if (keyword.indexOf(',') < 0 && !ranges.containsKey(keyword)) return keyword
        return families(keyword).firstOrNull { covers(it, 0x20) } ?: "system"
    }

    /** The face Chrome on macOS draws a CJK content language in where the page's fonts have no glyph (its per-script
     *  standard font, a Gothic one; for a stack whose generic is `serif`, its per-script serif font; CSS Fonts 4 §5.4
     *  language-sensitive fallback): sans-serif (serif), whose fallback with the run's locale (NNInlineContent's text
     *  locales) is the language's Noto Sans CJK (Noto Serif CJK). null for other languages. The Swift twin is
     *  NNFonts.languageFamily (Hiragino Kaku Gothic ProN, PingFang SC / TC, Apple SD Gothic Neo; Hiragino Mincho ProN). */
    fun languageFamily(lang: String, serif: Boolean = false): String? =
        when (lang.lowercase().substringBefore('-')) { "ja", "ko", "zh" -> if (serif) "serif" else "system"; else -> null }

    /** Whether a code point is CJK text (Han, kana, Hangul, Bopomofo, CJK punctuation and full-width forms): the
     *  characters Android's serif families leave to a serif CJK fallback. */
    private fun cjk(cp: Int): Boolean {
        val script = Character.UnicodeScript.of(cp)
        if (script == Character.UnicodeScript.HAN || script == Character.UnicodeScript.HIRAGANA || script == Character.UnicodeScript.KATAKANA ||
            script == Character.UnicodeScript.HANGUL || script == Character.UnicodeScript.BOPOMOFO) return true
        val block = Character.UnicodeBlock.of(cp)
        return block == Character.UnicodeBlock.CJK_SYMBOLS_AND_PUNCTUATION || block == Character.UnicodeBlock.HALFWIDTH_AND_FULLWIDTH_FORMS ||
            block == Character.UnicodeBlock.CJK_COMPATIBILITY || block == Character.UnicodeBlock.CJK_COMPATIBILITY_FORMS ||
            block == Character.UnicodeBlock.ENCLOSED_CJK_LETTERS_AND_MONTHS || block == Character.UnicodeBlock.VERTICAL_FORMS
    }

    /** A part of a text run and the family that draws it (null: the first available font). */
    class Segment(val start: Int, val end: Int, val family: String?)

    /** The parts of `text` and the family each is drawn in, by code point (CSS Fonts 4 §5.4): the first family of the
     *  list whose unicode-range covers it and, for a bundled family without one in a list, whose own files have a glyph
     *  for it (the generics and installed families cover everything: their typefaces carry the system fallback; a
     *  bundled family's subsets are cut to their ranges); the system font when none does. A space stays in the part it
     *  is in. null: all of it is in the first available font (a single family without a unicode-range, the common
     *  case). `lang` (the content language, CJK): the CJK characters of an installed family other than sans-serif and
     *  monospace (serif's fallback is a serif CJK face) are drawn in the language's face, sans-serif with the run's
     *  locale (languageFamily; serif for a stack ending in the generic `serif`), as Chrome falls back for them. The Swift twin is NNFonts.segments (it checks installed
     *  families' glyphs too). */
    fun segments(text: String, s: NNComputedStyle, lang: String? = null): List<Segment>? {
        val keyword = s[NNProp.fontFamily].keyword ?: "system"
        val list = families(keyword)
        val script = lang?.let { languageFamily(it, list.last() == "serif") }
        if (keyword.indexOf(',') < 0 && !ranges.containsKey(keyword) && script == null) return null
        val first = firstAvailable(keyword)
        fun serifLike(family: String) = !family.startsWith("system") && family != "sans-serif" && family != "monospace" && families[family] == null
        // a first family that covers everything (a generic, an installed family: `Arial, Helvetica, sans-serif`)
        if (list[0] == first && (first.startsWith("system") || families[first] == null) && !(script != null && serifLike(first))) return null
        if (script != null && list.size == 1 && !ranges.containsKey(first) && (!serifLike(first) || text.codePoints().noneMatch { cjk(it) })) return null
        fun coversChar(family: String, cp: Int, at: Int, n: Int): Boolean {
            if (script != null && serifLike(family) && cjk(cp)) return false
            if (family == script) return true
            if (family.startsWith("system") || families[family] == null) return true
            if (ranges.containsKey(family)) return covers(family, cp)
            if (list.size < 2 || android.os.Build.VERSION.SDK_INT < 31) return true
            // the glyph comes from the family's own files (buffers) and not from the system fallback (files)
            val g = android.graphics.text.TextRunShaper.shapeTextRun(text, at, n, at, n, 0f, 0f, false, paint(s, family))
            return g.glyphCount() > 0 && g.getGlyphId(0) != 0 && g.getFont(0).file == null
        }
        val out = ArrayList<Segment>()
        var i = 0
        var current = first
        while (i < text.length) {
            val cp = text.codePointAt(i)
            val n = Character.charCount(cp)
            // a joiner (ZWNJ, ZWJ) stays in its neighbour's part, the one before it or (first) the one after it, so its
            // joining context is shaped with it (CSS Text 3 §7.3; Chrome's HarfBuzz shapes across font runs; WPT
            // shaping-join-002: a ZWJ of a unicode-range face left the Arabic letters beside it isolated)
            var at = i
            if (i == 0) while (at < text.length && joiner(text[at].code)) at++
            val c = if (at < text.length) text.codePointAt(at) else cp
            // (a space stays too, unless its part's family has a unicode-range without U+0020: the Swift twin's segments)
            val family = if ((joiner(cp) || (cp == 0x20 && (!ranges.containsKey(current) || covers(current, 0x20)))) && i > 0) current
                else list.firstOrNull { coversChar(it, c, at, Character.charCount(c)) } ?: script ?: "system"
            val last = out.lastOrNull()
            if (last != null && (last.family ?: first) == family) out[out.size - 1] = Segment(last.start, i + n, last.family)
            else out.add(Segment(i, i + n, if (family == first) null else family))
            current = family
            i += n
        }
        return if (out.size == 1 && out[0].family == null) null else out
    }

    private fun joiner(cp: Int) = cp == 0x200C || cp == 0x200D

    /** The families with a face that has a `font-feature-settings` descriptor (NNFontFace.features). */
    private val featureFamilies: Set<String> by lazy { families.filterValues { f -> f.any { it.features != null } }.keys }

    /** A typeface, whether it needs a synthesized oblique (italic asked, the face is upright) and bold
     *  (NNFontMatch.synthesizesBold), and the `wght` its file is set to (variable faces). */
    class Face(val typeface: Typeface, val fakeItalic: Boolean, val fakeBold: Boolean = false, val wght: Double? = null, val sizeAdjust: Double = 1.0,
        /** The `wdth` its file is set to (font-stretch; NNFontMatch.variationWidth), null: the file's default. */
        val wdth: Double? = null,
        /** The face's `font-variation-settings` descriptor (the converter's `"tag" value, …`), over wght and wdth. */
        val variations: String? = null,
        /** The face's metrics override descriptors (ascent, descent, line gap as fractions of the font size; NaN: the
         *  font's own), null without any (NNFontFace.ascentOverride; the Swift twin's NNMetricOverrides). */
        val overrides: DoubleArray? = null,
        /** The face's `font-feature-settings` descriptor (NNFontFace.features). */
        val features: String? = null)

    /** Paint.fontVariationSettings text: the face's `wght`, then the style's axes (`"wght" 650, …`; a later tag wins). */
    private fun variationSettings(face: Face, axes: String): String {
        val m = LinkedHashMap<String, String>()
        face.wght?.let { m["wght"] = it.toFloat().toString() }
        face.wdth?.let { m["wdth"] = it.toFloat().toString() }
        for (item in ((face.variations?.let { "$it," } ?: "") + axes).split(',')) {
            val parts = item.split('"')
            if (parts.size == 3) m[parts[1]] = NNSwift.trimWhitespaces(parts[2])
        }
        return m.entries.joinToString(", ") { "'${it.key}' ${it.value}" }
    }

    private val faces = HashMap<String, Face>()
    private val paints = HashMap<String, TextPaint>()
    private val metrics = HashMap<TextPaint, Metrics>()
    /** The base paints of a face with metrics override descriptors (Face.overrides): metrics() reads them. */
    private val overrides = java.util.IdentityHashMap<TextPaint, DoubleArray>()
    /** Text runs' paints without shadows (base paint, color, language: NNInlineContent.runPaint), shared by every text
     *  built on nn-core: a TextPaint copy is the costliest part of a short text's build (a table row's cells), and
     *  these paints are never changed once made. By base paint, then color and language; cleared past 1024 (animated
     *  colors). */
    internal val runPaints = java.util.IdentityHashMap<TextPaint, HashMap<String, TextPaint>>()
    internal var runPaintCount = 0
    /** The density the paints and units above were made at: the display's changed while the app runs, they go. */
    private var cachedAt = density
    private fun densityChanged() {
        cachedAt = density
        paints.clear(); metrics.clear(); overrides.clear(); units.clear(); runPaints.clear(); runPaintCount = 0
    }
    private val loadedFonts = HashMap<String, Font?>()
    private val buffers = HashMap<String, java.nio.ByteBuffer>()

    /** Rounded font metrics in device px (ascent and descent positive), as the CSS line box uses them. */
    class Metrics(val ascent: Float, val descent: Float, val leading: Float, val rawAscent: Float, val rawDescent: Float)

    /** Loads each bundled family's regular face and lays out a sample, so the first frame does not pay Minikin's
     *  first-use setup. `preloaded`: the first page's font preload hints (`:HL[href, "font"]`, NNRouteResources.fonts):
     *  with hints only the families with a preloaded file, as a browser fetches only those before the first paint (the
     *  others load when text draws in them); without hints (plain `@font-face` CSS) every family. The Swift twin is
     *  NNFonts.warmUp. */
    fun warmUp(preloaded: List<String> = emptyList()) {
        for (family in preloadedFamilies(preloaded)) {
            val p = TextPaint(Paint.ANTI_ALIAS_FLAG)
            p.typeface = face(family, 400.0, false).typeface
            p.textSize = 16 * density
            p.measureText("Aa")
        }
    }

    /** The bundled families with a file among `hrefs` (Next public paths or table urls, matched by file name without its
     *  extension: the table names the `.ttf` converted from a hinted `.woff2`); every family when `hrefs` is empty. */
    fun preloadedFamilies(hrefs: List<String>): Collection<String> {
        if (hrefs.isEmpty()) return families.keys
        fun stem(url: String) = url.substringAfterLast('/').substringBeforeLast('.')
        val names = hrefs.mapTo(HashSet(), ::stem)
        return families.filterValues { faces -> faces.any { f -> f.files.any { stem(it) in names } } }.keys
    }

    fun face(family: String, weight: Double, italic: Boolean, stretch: Double = 100.0): Face {
        val key = "$family|$weight|$italic|$stretch"
        faces[key]?.let { return it }
        val face = bundled(family, weight, italic, stretch) ?: system(family, weight, italic)
        faces[key] = face
        return face
    }

    private val units = HashMap<String, NNFontUnits>()

    /** The font-relative units of a font in CSS px (NNStyleTable.fontUnits): the advance of "0" and of "水" (CSS's
     *  fallbacks, ½ em and 1 em, when the font has no glyph for it), the ink heights of "x" and "H" (Android has no
     *  x-height or cap-height metric; Blink reads them from the font's OS/2 table) and the normal line height (as the
     *  line box lays out `line-height: normal`). */
    fun units(family: String, size: Double, weight: Double, italic: Boolean): NNFontUnits = units(family, size, weight, italic, 100.0)

    /** `adjust`: the style's `font-size-adjust`: the units are the used font's (CSS Values 4 §6.1.1; the Swift twin's). */
    fun units(family: String, size: Double, weight: Double, italic: Boolean, adjust: String?): NNFontUnits =
        units(family, adjustedSize(adjust, firstAvailable(family), family, size, weight, italic, 100.0), weight, italic, 100.0)

    fun units(family: String, size: Double, weight: Double, italic: Boolean, stretch: Double): NNFontUnits {
        val key = "$family|$size|$weight|$italic|$stretch"
        if (cachedAt != density) densityChanged()
        units[key]?.let { return it }
        fun paintOf(f: String): TextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).also { p ->
            val face = face(f, weight, italic, stretch)
            p.typeface = face.typeface
            if (face.wdth != null || face.variations != null) p.fontVariationSettings = variationSettings(face, "normal")
            p.textSize = (size * density).toFloat()
            face.overrides?.let { overrides[p] = it }
        }
        val first = firstAvailable(family)
        val p = paintOf(first)
        // ic: 水 in the font that draws it (CSS Values 4 §6.1.1), the first family whose unicode-range covers it
        val icFamily = if (covers(first, 0x6C34)) first else families(family).firstOrNull { covers(it, 0x6C34) } ?: "system"
        val icPaint = if (icFamily == first) p else paintOf(icFamily)
        fun advance(text: String, paint: TextPaint): Double? = if (paint.hasGlyph(text)) paint.measureText(text) / density.toDouble() else null
        fun inkHeight(text: String): Double {
            val r = android.graphics.Rect()
            p.getTextBounds(text, 0, text.length, r)
            return r.height() / density.toDouble()
        }
        val m = metrics(p)
        val u = NNFontUnits(advance("0", p) ?: size / 2, inkHeight("x"), inkHeight("H"), advance("\u6C34", icPaint) ?: size,
            (m.ascent + m.descent + m.leading) / density.toDouble())
        units[key] = u
        return u
    }

    /** The base paint of a computed style: typeface, size, letter spacing, tabular figures, synthesized oblique. The
     *  caller copies it before setting a color (paints are shared). */
    fun paint(s: NNComputedStyle): TextPaint = paint(s, firstAvailable(s[NNProp.fontFamily].keyword ?: "system"))

    /** The used font size of the style in `family` under `font-size-adjust` (CSS Fonts 5 §2.6): the size at which that
     *  font's metric (x-height, cap height, the advance of "0" or of "水": [units]) is the aspect value × the font size,
     *  the aspect value given or (`from-font`) the first available font's own. Each family of the list is adjusted by its
     *  own metric; em units keep the computed size. The Swift twin is NNFonts.adjustedSize. */
    fun adjustedSize(s: NNComputedStyle, family: String): Double = adjustedSize(s[NNProp.fontSizeAdjust].keyword, family, s[NNProp.fontFamily].keyword ?: "system",
        s.fontSize, s.fontWeight, s[NNProp.fontStyle].keyword == "italic" || s[NNProp.fontStyle].keyword == "oblique", s[NNProp.fontStretch].number ?: 100.0)

    private fun adjustedSize(adjust: String?, family: String, list: String, size: Double, weight: Double, italic: Boolean, stretch: Double): Double {
        if (adjust == null || adjust == "none" || size <= 0) return size
        val parts = adjust.split(' ')
        val metric = parts[0]
        fun aspect(f: String): Double {
            val u = units(f, size, weight, italic, stretch)
            val m = when { metric == "cap-height" -> u.cap; metric == "ch-width" -> u.ch; metric.startsWith("ic-") -> u.ic; else -> u.ex }
            return m / size
        }
        val target = if (parts.size > 1) parts[1].toDoubleOrNull() ?: aspect(firstAvailable(list)) else 1.0
        val own = aspect(family)
        return if (own > 0) maxOf(size * target / own, 0.01) else size // as the Swift twin (CoreText takes 0 as 12)
    }

    /** The base paint of the style in `family` (one family of its list). */
    /** `standard` (the initial family) under a CJK content language (NNProp.contentLanguage): the language's face as the
     *  first available font, as Chrome on Android draws it (sans-serif, the language's Noto Sans CJK by locale: Latin
     *  letters in it too); the generic serif keeps Noto Serif there. The Swift twin is NNFonts.scriptFamily (Chrome on
     *  macOS's per-script faces, its serif one too). */
    fun scriptFamily(family: String, s: NNComputedStyle): String {
        if (family != "standard") return family
        val lang = s[NNProp.contentLanguage].keyword
        return if (lang.isNullOrEmpty()) family else languageFamily(lang) ?: family
    }

    fun paint(s: NNComputedStyle, given: String): TextPaint {
        val family = scriptFamily(given, s)
        val italic = s[NNProp.fontStyle].keyword == "italic" || s[NNProp.fontStyle].keyword == "oblique"
        val size = adjustedSize(s, family)
        val stretch = s[NNProp.fontStretch].number ?: 100.0
        val weight = s.fontWeight
        val spacing = s.letterSpacing
        // a face's font-feature-settings descriptor: looked up only for a family that has one (paint is a hot path)
        val features = NNFontFeatures.css(s, family, if (family in featureFamilies) face(family, weight, italic, stretch).features else null)
        val wordSpacing = s[NNProp.wordSpacing].number ?: 0.0
        val oblique = s[NNProp.fontSynthesisStyle].keyword != "none"
        val bold = s[NNProp.fontSynthesisWeight].keyword != "none"
        val axes = s[NNProp.fontVariationSettings].keyword ?: "normal"
        val key = "$family|$size|$weight|$italic|$spacing|$features|$wordSpacing|$oblique|$bold|$axes|$stretch"
        if (cachedAt != density) densityChanged()
        paints[key]?.let { return it }
        val face = face(family, weight, italic, stretch)
        // unhinted (linear) advances at sub-pixel positions, as Chrome's Skia lays text out: hinted advances round each
        // glyph to device px (Geist Mono 9 px at DPR 2.625: 5.33 px instead of 5.4; R5 'subpixel-text')
        val p = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG)
        p.typeface = face.typeface
        p.textSize = (size * face.sizeAdjust * density).toFloat() // size-adjust: glyphs and metrics
        // hinting off: what HWUI's Canvas::drawText sets on a linear-metrics paint before it shapes, so the run measured
        // here and the one drawn share Minikin's layout-cache key (with hinting on, every first draw shaped its text again
        // on the main thread: the Shop's launch +13 ms on the Redmi, perf-drift-2); advances are linear either way
        p.hinting = Paint.HINTING_OFF
        if (spacing != 0.0 && size > 0) p.letterSpacing = (spacing / (size * face.sizeAdjust)).toFloat()
        if (features.isNotEmpty()) p.fontFeatureSettings = features
        // word-spacing: Minikin adds it after each word space (U+0020, U+00A0), as the Swift twin's kerning does
        if (wordSpacing != 0.0) p.wordSpacing = (wordSpacing * density).toFloat()
        // synthesized faces (CSS Fonts 4 §5.3) unless font-synthesis forbids them: Blink's oblique (Skia's fake italic)
        // and bold (Skia's emboldening, as NNFonts.swift's syntheticBold strokes the glyphs)
        if (face.fakeItalic && oblique) p.textSkewX = -0.25f
        if (face.fakeBold && bold) p.isFakeBoldText = true
        // font-variation-settings over the face's axes (the wght of font-weight; CSS Fonts 4 §7.2: the later setting wins)
        if (axes != "normal" || face.wdth != null || face.variations != null) p.fontVariationSettings = variationSettings(face, axes)
        face.overrides?.let { overrides[p] = it }
        paints[key] = p
        return p
    }

    fun metrics(p: TextPaint): Metrics {
        metrics[p]?.let { return it }
        val fm = p.fontMetrics
        var ascent = Math.round(-fm.ascent).toFloat()
        var descent = Math.round(fm.descent).toFloat()
        var leading = Math.round(fm.leading).toFloat()
        val o = overrides[p]
        // Blink on Android (FontMetrics::AscentDescentWithHacks, subpixel positioning): a descent rounded down borrows
        // a pixel from the ascent, so glyph descenders are not cut by `overflow: hidden`. Checked against the
        // emulator's WebView: Geist 16px at 3× is ascent 47 + descent 15, not 48 + 14 (line boxes 1 px apart otherwise).
        if (o == null && descent < fm.descent && ascent >= 1) { descent += 1; ascent -= 1 }
        // a face's metrics override descriptors (CSS Fonts 4 §4.10): fractions of the used font size
        if (o != null) {
            if (!o[0].isNaN()) ascent = Math.round(o[0] * p.textSize).toFloat()
            if (!o[1].isNaN()) descent = Math.round(o[1] * p.textSize).toFloat()
            if (!o[2].isNaN()) leading = Math.round(o[2] * p.textSize).toFloat()
        }
        val m = Metrics(ascent, descent, leading, -fm.ascent, fm.descent)
        metrics[p] = m
        return m
    }

    private val resolvedFaces = HashMap<String, List<NNFontFace>>()

    /** A family's faces with their `auto` descriptors resolved: the ranges of the face's `wght` / `wdth` axes (its first
     *  file's `fvar` table), normal for a face without the axis. The Swift twin is in NNFontRegistry.faces. */
    private fun resolved(family: String): List<NNFontFace>? {
        resolvedFaces[family]?.let { return it }
        val list = families[family] ?: return null
        val out = list.map { f ->
            if (!f.autoWeight && !f.autoStretch) return@map f
            val axes = bytes(f.files.first())?.let { fvarAxes(it) } ?: emptyMap()
            f.copy(weight = if (f.autoWeight) axes["wght"] ?: 400.0..400.0 else f.weight,
                stretch = if (f.autoStretch) axes["wdth"] ?: 100.0..100.0 else f.stretch)
        }
        resolvedFaces[family] = out
        return out
    }

    /** An OpenType file's own weight (its OS/2 table's usWeightClass), null without one. */
    private fun os2Weight(b: java.nio.ByteBuffer): Int? = try {
        val tables = b.getShort(4).toInt() and 0xFFFF
        (0 until tables).map { 12 + it * 16 }.firstOrNull { rec -> (0 until 4).map { (b.get(rec + it).toInt() and 0xFF).toChar() }.joinToString("") == "OS/2" }
            ?.let { rec -> b.getShort(b.getInt(rec + 8) + 4).toInt() and 0xFFFF }
    } catch (e: IndexOutOfBoundsException) { null }

    /** The variation axes of an OpenType file (its `fvar` table: tag → min..max), empty without one. */
    private fun fvarAxes(b: java.nio.ByteBuffer): Map<String, ClosedFloatingPointRange<Double>> {
        val out = HashMap<String, ClosedFloatingPointRange<Double>>()
        try {
            fun tag(at: Int) = String(CharArray(4) { (b.get(at + it).toInt() and 0xFF).toChar() })
            val tables = b.getShort(4).toInt() and 0xFFFF
            for (i in 0 until tables) {
                val rec = 12 + i * 16
                if (tag(rec) != "fvar") continue
                val t = b.getInt(rec + 8)
                val axesAt = t + (b.getShort(t + 4).toInt() and 0xFFFF)
                val count = b.getShort(t + 8).toInt() and 0xFFFF
                val size = b.getShort(t + 10).toInt() and 0xFFFF
                for (a in 0 until count) {
                    val at = axesAt + a * size
                    val lo = b.getInt(at + 4) / 65536.0
                    val hi = b.getInt(at + 12) / 65536.0
                    if (lo <= hi) out[tag(at)] = lo..hi
                }
            }
        } catch (e: IndexOutOfBoundsException) { out.clear() }
        return out
    }

    private fun bundled(family: String, weight: Double, italic: Boolean, stretch: Double): Face? {
        val list = resolved(family) ?: return null
        val face = NNFontMatch.select(list, weight, italic, stretch) ?: return null
        val w = NNFontMatch.variationWeight(face, weight)
        val wdth = NNFontMatch.variationWidth(face, stretch)
        val fonts = face.files.mapNotNull { load(it, w, face.italic, wdth, face.variations) }
        if (fonts.isEmpty()) return null
        return try {
            val builder = Typeface.CustomFallbackBuilder(FontFamily.Builder(fonts[0]).build())
            for (f in fonts.drop(1)) builder.addCustomFallback(FontFamily.Builder(f).build())
            builder.setSystemFallback("sans-serif")
            builder.setStyle(FontStyle(w.toInt().coerceIn(1, 1000), if (face.italic) FontStyle.FONT_SLANT_ITALIC else FontStyle.FONT_SLANT_UPRIGHT))
            // a face declared lighter whose file is bold (`@font-face { src: url(Lato-Bold.ttf) }`) is not emboldened twice
            // (CSS Fonts 4 §7.2; Blink checks the typeface's own weight; the Swift twin's LoadedFace.fileBold), nor a
            // variable one without a font-weight descriptor: its `wght` axis at the heaviest weight it has (csswg #7999,
            // Chrome; a descriptor's weight is emboldened: WPT variations/font-weight-3)
            val fakeBold = NNFontMatch.synthesizesBold(face, weight) && bytes(face.files.first()).let { b ->
                b == null || ((os2Weight(b) ?: 400) < 600 && !(face.autoWeight && "wght" in fvarAxes(b))) }
            val o = if (face.ascentOverride == null && face.descentOverride == null && face.lineGapOverride == null) null
                else doubleArrayOf(face.ascentOverride ?: Double.NaN, face.descentOverride ?: Double.NaN, face.lineGapOverride ?: Double.NaN)
            Face(builder.build(), NNFontMatch.synthesizesOblique(face, italic), fakeBold, w, face.sizeAdjust, wdth,
                face.variations, o, face.features)
        } catch (e: Throwable) {
            Log.w("next-native", "font $family: ${e.message}")
            null
        }
    }

    private fun load(url: String, weight: Double, italic: Boolean, wdth: Double? = null, variations: String? = null): Font? {
        val path = if (url.startsWith("/")) "$root/fonts/" + url.substringAfterLast('/') else "$root/$url"
        val key = "$path|$weight|$italic|$wdth|$variations"
        if (loadedFonts.containsKey(key)) return loadedFonts[key]
        val font = try {
            if (assets == null && reader == null && !url.startsWith("data:")) return null
            // TTF assets are deflated in the APK: Font.Builder(AssetManager, path) needs a mappable (stored) asset
            val buffer = bytes(url) ?: return null
            Font.Builder(buffer.duplicate())
                .setFontVariationSettings(variationSettings(Face(Typeface.DEFAULT, false, wght = weight, wdth = wdth, variations = variations), "normal"))
                .setWeight(weight.toInt().coerceIn(1, 1000))
                .setSlant(if (italic) FontStyle.FONT_SLANT_ITALIC else FontStyle.FONT_SLANT_UPRIGHT)
                .build()
        } catch (e: Throwable) {
            Log.w("next-native", "font file $path: ${e.message}")
            null
        }
        loadedFonts[key] = font
        return font
    }

    /** A bundled font file's bytes (cached), null when it cannot be read. */
    private fun bytes(url: String): java.nio.ByteBuffer? {
        val path = if (url.startsWith("/")) "$root/fonts/" + url.substringAfterLast('/') else "$root/$url"
        buffers[path]?.let { return it }
        if (url.startsWith("data:")) return dataUrl(url)?.let { java.nio.ByteBuffer.allocateDirect(it.size).put(it).also { b -> b.flip(); buffers[path] = b } }
        val a = assets
        if (a == null && reader == null) return null
        return try {
            val bytes = reader?.invoke(path.removePrefix("$root/")) ?: a!!.open(path).use { it.readBytes() }
            java.nio.ByteBuffer.allocateDirect(bytes.size).put(bytes).also { it.flip(); buffers[path] = it }
        } catch (e: Throwable) {
            Log.w("next-native", "font file $path: ${e.message}")
            null
        }
    }

    /** A `data:` URL's bytes when it is base64 (`data:font/ttf;base64,…`, the form font files are embedded in); null
     *  otherwise. The Swift twin is NNFontRegistry.data. */
    private fun dataUrl(url: String): ByteArray? {
        val comma = url.indexOf(',')
        if (comma < 0 || !url.substring(0, comma).lowercase().endsWith(";base64")) return null
        return try { java.util.Base64.getMimeDecoder().decode(url.substring(comma + 1)) } catch (e: IllegalArgumentException) { null }
    }

    /** System families: generics as Chrome on Android maps them, other names through the system font map. */
    private fun system(family: String, weight: Double, italic: Boolean): Face {
        val base: Typeface = when (family) {
            // system-ui and the generic sans-serif: Roboto in Chrome on Android; so are Apple's ui-serif, ui-monospace and
            // ui-rounded alone (Chrome on Android lacks them: its fallback font, as for an unknown name)
            "system", "sans-serif", "system-mono", "system-serif", "system-rounded" -> Typeface.SANS_SERIF
            "monospace" -> Typeface.MONOSPACE // Chrome on Android's monospace
            "serif" -> Typeface.SERIF // the generic serif (Chrome on Android's, Noto Serif)
            "standard" -> Typeface.SERIF // the initial family: Chrome on Android's default font (Times New Roman: serif)
            else -> Typeface.create(family.lowercase(), Typeface.NORMAL) // fonts.xml aliases: arial → sans-serif, …
        }
        return Face(Typeface.create(base, weight.toInt().coerceIn(1, 1000), italic), false)
    }
}

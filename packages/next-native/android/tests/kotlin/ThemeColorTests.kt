// The route's `theme-color` metas as Android paints the status bar's strip (style/NNThemeColor, SPEC §10.5): one color
// per color scheme from Next's viewport export (Flight keeps one key per media query), and the icons Chrome for
// Android draws on it (light when white has a contrast of at least 3: ColorUtils.shouldUseLightForegroundOnBackground).

import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNThemeColor
import kotlin.system.exitProcess

private var checked = 0
private val failures = ArrayList<String>()
private fun check(ok: Boolean, message: () -> String) { checked++; if (!ok) failures.add(message()) }

private fun meta(vararg kv: Pair<String, String>) = NNRouteMetadata(viewport = "width=device-width, initial-scale=1", other = linkedMapOf(*kv))
private fun hex(c: NNColor?): String? = c?.let { String.format("#%02x%02x%02x", Math.round(it.r * 255), Math.round(it.g * 255), Math.round(it.b * 255)) + if (it.a < 1) "/${it.a}" else "" }

fun main() {
    // the demo's /safe-area: one per scheme
    NNThemeColor.of(meta("theme-color (prefers-color-scheme: light)" to "#4f46e5", "theme-color (prefers-color-scheme: dark)" to "#1e1b4b")).let { (l, d) ->
        check(hex(l) == "#4f46e5" && hex(d) == "#1e1b4b") { "per scheme: ${hex(l)} ${hex(d)}" }
    }
    // no media: both schemes; a media-specific one wins whatever the order
    NNThemeColor.of(meta("theme-color (prefers-color-scheme: dark)" to "black", "theme-color" to "rgb(255 0 0)")).let { (l, d) ->
        check(hex(l) == "#ff0000" && hex(d) == "#000000") { "a meta without media counts for the other scheme: ${hex(l)} ${hex(d)}" }
    }
    NNThemeColor.of(meta("theme-color" to "hsl(120 100% 25%)")).let { (l, d) -> check(hex(l) == "#008000" && hex(d) == "#008000") { "both: ${hex(l)} ${hex(d)}" } }
    // translucent: opaque, as Chrome draws it; invalid or absent: none
    NNThemeColor.of(meta("theme-color" to "rgba(0, 0, 255, 0.5)")).let { (l, _) -> check(hex(l) == "#0000ff") { "alpha dropped: ${hex(l)}" } }
    NNThemeColor.of(meta("theme-color" to "not a color", "description" to "x")).let { (l, d) -> check(l == null && d == null) { "invalid: ${hex(l)} ${hex(d)}" } }
    NNThemeColor.of(meta("theme-color (prefers-color-scheme: light)" to "white")).let { (l, d) -> check(hex(l) == "#ffffff" && d == null) { "light only: ${hex(l)} ${hex(d)}" } }
    // icons: light on dark and saturated colors (white's contrast ≥ 3), dark on light ones
    fun argb(h: String) = (0xFF shl 24) or h.removePrefix("#").toInt(16)
    for ((c, light) in listOf("#4f46e5" to true, "#1e1b4b" to true, "#000000" to true, "#0a0a0a" to true, "#ffffff" to false,
        "#f4f4f5" to false, "#ffcc00" to false, "#959595" to false, "#757575" to true, "#ff0000" to true)) {
        check(NNThemeColor.lightIcons(argb(c)) == light) { "icons on $c: light ${NNThemeColor.lightIcons(argb(c))}, expected $light" }
    }
    // update-ui-redesign-2: the update UIs' accent, the app's theme_color unless it nearly vanishes on the card (then the
    // card's text colour), Material's primary without one; white text where it reaches 3:1, else black (iOS NNAppAccent)
    for ((c, dark, want) in listOf(Triple("#e8590c", false, "#e8590c"), Triple("#e8590c", true, "#e8590c"),
        Triple("#ffffff", false, "#1d1b20"), Triple("#ffffff", true, "#ffffff"), Triple("#000000", true, "#e6e0e9"),
        Triple("#000000", false, "#000000"), Triple(null, false, "#6750a4"), Triple(null, true, "#d0bcff"))) {
        val got = String.format("#%06x", NNThemeColor.accent(c?.let(::argb), dark) and 0xFFFFFF)
        check(got == want) { "accent $c dark=$dark: $got, expected $want" }
    }
    for ((c, white) in listOf("#007aff" to true, "#e8590c" to true, "#6750a4" to true, "#ffd60a" to false, "#d0bcff" to false)) {
        check((NNThemeColor.onAccent(argb(c)) == -1) == white) { "text on $c: white expected $white" }
    }
    // update-ui-redesign-2 fix: the accent as TEXT ("Not now", 15sp) reaches 4.5:1 on the card (WCAG AA, body size): the
    // skeptic's theme colours fall back to the card's text colour; Material's purple and dark-enough ones stay
    for ((c, dark, want) in listOf(Triple("#e8590c", false, "#1d1b20"), Triple("#f59e0b", false, "#1d1b20"),
        Triple("#34c759", false, "#1d1b20"), Triple("#10b981", false, "#1d1b20"), Triple("#0ea5e9", false, "#1d1b20"),
        Triple("#7c3aed", true, "#e6e0e9"), Triple("#f59e0b", true, "#f59e0b"), Triple("#4f46e5", false, "#4f46e5"),
        Triple(null, false, "#6750a4"), Triple(null, true, "#d0bcff"), Triple("#ffffff", false, "#1d1b20"))) {
        val text = NNThemeColor.accentText(c?.let(::argb), dark)
        val card = if (dark) 0xFF2B2930.toInt() else 0xFFECE6F0.toInt()
        val got = String.format("#%06x", text and 0xFFFFFF)
        check(got == want && NNThemeColor.contrast(text, card) >= 4.5) {
            "accent text $c dark=$dark: $got (%.2f:1 on the card), expected $want".format(java.util.Locale.ROOT, NNThemeColor.contrast(text, card)) }
    }
    // nda-color-scheme-icons: `<meta name="color-scheme">` (Next's viewport colorScheme) as the page's supported schemes,
    // typed as the converter types color-scheme; `normal`, invalid content or no meta: none (iOS: NNViewport.colorScheme)
    for ((content, scheme) in listOf("light dark" to "light dark", "dark light" to "light dark", "only dark" to "dark", "dark" to "dark",
        "light" to "light", "normal" to "", "only" to "", "dark 1" to "", "" to "")) {
        val got = NNThemeColor.pageScheme(meta("color-scheme" to content))
        check(got == scheme) { "color-scheme meta \"$content\": \"$got\", expected \"$scheme\"" }
    }
    check(NNThemeColor.pageScheme(meta()) == "") { "no color-scheme meta" }
    if (failures.isEmpty()) println("theme-color: $checked checks passed") else { failures.forEach { println("FAIL $it") }; exitProcess(1) }
}

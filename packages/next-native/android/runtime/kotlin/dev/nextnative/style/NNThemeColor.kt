// The route's `theme-color` metas (Next's viewport export `themeColor`; SPEC §10.5), the twin of iOS NNViewport.theme:
// one color per color scheme (a meta with `(prefers-color-scheme: dark|light)` wins over one without `media`, which
// counts for both). Chrome for Android paints the status bar in it, opaque, with light icons when white text has a
// contrast of at least 3 against it (ColorUtils.shouldUseLightForegroundOnBackground); next-native paints the strip
// behind the status bar the same way (app/NNScreenView).

package dev.nextnative.style

import dev.nextnative.model.NNRouteMetadata

object NNThemeColor {
    /** (light, dark), alpha dropped (Chrome makes a translucent theme color opaque); null where the route sets none
     *  for that scheme. */
    fun of(metadata: NNRouteMetadata): Pair<NNColor?, NNColor?> {
        var any: NNColor? = null
        var light: NNColor? = null
        var dark: NNColor? = null
        for ((key, value) in metadata.other) {
            if (key != "theme-color" && !key.startsWith("theme-color ")) continue
            val c = (NNCSSText.colorValue(NNProp.color, value.trim(), NNColor.black) as? NNStyleValue.Color)?.value ?: continue
            val opaque = c.copy(a = 1.0)
            val media = key.substring("theme-color".length).replace(" ", "").lowercase()
            when {
                media.isEmpty() -> any = opaque
                media.contains("prefers-color-scheme:dark") -> dark = opaque
                media.contains("prefers-color-scheme:light") -> light = opaque
            }
        }
        return Pair(light ?: any, dark ?: any)
    }

    /** The route's `<meta name="color-scheme">` (Next's viewport `colorScheme`) as NNStyleEnv.pageScheme: typed as the
     *  converter types `color-scheme` (`light dark`, `dark`, `light`); "" when there is none, or it is invalid or
     *  `normal` (HTML §4.2.5.4). The twin of iOS NNViewport.colorScheme. */
    fun pageScheme(metadata: NNRouteMetadata): String =
        metadata.other["color-scheme"]?.let { NNInlineStyle.colorScheme(it) }?.takeIf { it != "normal" } ?: ""

    /** Light status bar icons on `argb` (Chrome for Android: white's contrast ratio against it ≥ 3). */
    fun lightIcons(argb: Int): Boolean = 1.05 / (luminance(argb) + 0.05) >= 3.0

    /** WCAG 2 relative luminance of an ARGB colour (sRGB). */
    fun luminance(argb: Int): Double {
        fun lin(byte: Int): Double { val v = byte / 255.0; return if (v <= 0.03928) v / 12.92 else Math.pow((v + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin((argb shr 16) and 0xFF) + 0.7152 * lin((argb shr 8) and 0xFF) + 0.0722 * lin(argb and 0xFF)
    }

    /** WCAG 2 contrast ratio of two opaque ARGB colours (1…21). */
    fun contrast(a: Int, b: Int): Double { val x = luminance(a); val y = luminance(b); return (maxOf(x, y) + 0.05) / (minOf(x, y) + 0.05) }

    private fun card(dark: Boolean) = if (dark) 0xFF2B2930.toInt() else 0xFFECE6F0.toInt() // Material 3's surface container high
    private fun onCard(dark: Boolean) = if (dark) 0xFFE6E0E9.toInt() else 0xFF1D1B20.toInt()

    /** The built-in update UIs' accent in one appearance (app/NNAppAccent; iOS NNAppAccent): the app's own colour (its
     *  manifest's `theme_color`), else Material 3's baseline primary; where the app's would nearly vanish on the card
     *  (under 1.5:1, a white theme colour in light mode, a black one in dark) the card's text colour instead. Fills and
     *  icons; text in it: accentText. */
    fun accent(app: Int?, dark: Boolean): Int {
        if (app == null) return if (dark) 0xFFD0BCFF.toInt() else 0xFF6750A4.toInt()
        val c = app or (0xFF shl 24)
        return if (contrast(c, card(dark)) < 1.5) onCard(dark) else c
    }

    /** The accent as text on the card ("Not now", 15sp: body size): where it is under WCAG AA's 4.5:1 there (an orange,
     *  green or sky blue theme colour in light mode, a deep violet in dark) the card's text colour instead. */
    fun accentText(app: Int?, dark: Boolean): Int = accent(app, dark).let { if (contrast(it, card(dark)) < 4.5) onCard(dark) else it }

    /** Effective color scheme for status bar theming: an explicit `color-scheme: dark` or `light` on `<html>`
     *  (e.g. an in-app theme toggle) overrides the system scheme; `normal` or `light dark` follows `systemDark`.
     *  iOS twin: NNViewport.effectiveDark. */
    fun effectiveDark(rootColorScheme: String?, systemDark: Boolean): Boolean = when (rootColorScheme) {
        "dark" -> true
        "light" -> false
        else -> systemDark
    }

    /** The text on an accent button: white where it reaches 3:1 (WCAG's large-text bar: the title is bold), else black. */
    fun onAccent(accent: Int): Int = if (lightIcons(accent)) 0xFFFFFFFF.toInt() else 0xFF000000.toInt()
}

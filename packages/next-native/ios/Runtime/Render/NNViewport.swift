// The route's viewport export (Next's `viewport` / `generateViewport`; SPEC §10.5), read from the metas Next puts in
// every payload: `viewport-fit=cover` in the viewport meta makes the page edge to edge, with env(safe-area-inset-*) the
// live safe area, as in Safari; without it the page is inset by the safe area and env() is 0. `theme-color` metas (one
// per color scheme, by their `media`) paint the status bar's strip, as Safari paints its bar. `interactive-widget=
// resizes-content` (Next's `interactiveWidget`) makes the keyboard shrink the layout viewport, as Chrome for Android
// does with it (and native chat apps do), instead of panning the visual viewport (the default, `resizes-visual`).

import UIKit

struct NNViewport: Equatable {
    var cover = false
    /// `interactive-widget=resizes-content`: the keyboard takes its height off the layout viewport (the page, its fixed
    /// layer, `100dvh` end at the keyboard; NNScreenController.keyboardCut), not off the visual viewport only.
    var resizesContent = false
    /// `theme-color` for light and dark mode (a meta without `media` counts for both; one with a media query wins).
    var theme: (light: NNColor?, dark: NNColor?) = (nil, nil)
    /// `<meta name="color-scheme">` (Next's `colorScheme`): the page's supported schemes (NNStyleEnv.pageScheme), "" none.
    var colorScheme = ""

    init() {}

    /// nil when the payload has no viewport meta (a prefetched part of a page): the screen keeps the route's.
    init?(_ metadata: NNRouteMetadata) {
        guard let content = metadata.viewport else { return nil }
        let items = content.split(separator: ",").map { $0.filter { $0 != " " }.lowercased() }
        cover = items.contains("viewport-fit=cover")
        resizesContent = items.contains("interactive-widget=resizes-content")
        var any: NNColor?
        for (key, value) in metadata.other where key == "theme-color" || key.hasPrefix("theme-color ") {
            guard case .color(let color) = NNCSSText.value(.color, value, currentColor: .black) else { continue }
            let media = key.dropFirst("theme-color".count).filter { $0 != " " }.lowercased()
            if media.isEmpty { any = color }
            else if media.contains("prefers-color-scheme:dark") { theme.dark = color }
            else if media.contains("prefers-color-scheme:light") { theme.light = color }
        }
        theme = (theme.light ?? any, theme.dark ?? any)
        // HTML §4.2.5.4: an invalid or `normal` content is no meta
        if let scheme = metadata.other["color-scheme"].flatMap(NNInlineStyle.colorScheme), scheme != "normal" { colorScheme = scheme }
    }

    func themeColor(dark: Bool) -> NNColor? { dark ? theme.dark : theme.light }

    /// Effective color scheme for status bar theming: an explicit `color-scheme: dark` or `light` on `<html>`
    /// (e.g. an in-app theme toggle) overrides the system scheme; `normal` or `light dark` follows `systemDark`.
    /// Android twin: NNThemeColor.effectiveDark.
    static func effectiveDark(rootColorScheme: String?, systemDark: Bool) -> Bool {
        switch rootColorScheme {
        case "dark": return true
        case "light": return false
        default: return systemDark
        }
    }

    static func == (a: NNViewport, b: NNViewport) -> Bool {
        a.cover == b.cover && a.resizesContent == b.resizesContent && a.theme.light == b.theme.light && a.theme.dark == b.theme.dark
            && a.colorScheme == b.colorScheme
    }
}

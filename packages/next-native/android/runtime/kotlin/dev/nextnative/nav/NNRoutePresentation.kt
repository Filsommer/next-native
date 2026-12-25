// Route presentation styles (SPEC §10.6a; iOS Navigation/NNRoutePresentation.swift): next-native.config.json `routes`
// (the manifest's `routePresentations`, most specific pattern first) and a link's `data-native-presentation` /
// `data-native-detents` decide, at the tap, how a soft navigation shows its route: `fullScreenModal` (over everything, in
// from the bottom, no drag down), `formSheet` (a sheet with detents: fractions of its largest height, "fit" = the
// content's height, "large"; the first is the initial one), `transparentModal` (the page over the screen below on a
// clear background, its CSS drawing card and backdrop). The navigator opens such a route as a screen of its own showing
// only its segment where it leaves the page below (what a push would bring), as the route sheet (dom/NNSheets
// `presented`), over that page; Next's @modal keeps its sheet unless the config or the link names the route.

package dev.nextnative.nav

import dev.nextnative.model.NNValue
import java.util.concurrent.ConcurrentHashMap

data class NNRoutePresentation(
    val style: Style,
    /** "0.5" (a fraction of the sheet's largest height), "fit", "large"; empty: the content's height. */
    val detents: List<String> = emptyList(),
    val grabber: Boolean? = null,
    val cornerRadius: Double? = null,
    val overInitial: Boolean = false,
) {
    enum class Style(val raw: String) { FULL_SCREEN_MODAL("fullScreenModal"), FORM_SHEET("formSheet"), TRANSPARENT_MODAL("transparentModal"), BROWSER("browser") }

    val isSheet: Boolean get() = style == Style.FORM_SHEET

    /** Ordinary HTTP page, outside the shell and its JS bridge. iOS NNRoutePresentation.browserURL. */
    fun browserURL(route: String, origin: String?): String? {
        if (style != Style.BROWSER || origin == null || !route.startsWith("/") || route.startsWith("//") || route.startsWith("/\\")) return null
        val url = try { java.net.URL(java.net.URL(origin), NNBasePath.server(route)) } catch (_: Exception) { return null }
        return url.toString().takeIf { url.protocol in setOf("https", "http") && dev.nextnative.model.NNOrigin.pathOn(it, origin) != null }
    }

    companion object {
        /** A presentation name: the style, or null for `push` / `card` (an explicit normal navigation); NONE: unknown. */
        private val NONE = Any()
        private fun style(raw: String): Any? = when (raw.trim()) {
            "fullScreenModal", "full-screen-modal", "fullscreen" -> Style.FULL_SCREEN_MODAL
            "formSheet", "form-sheet", "sheet" -> Style.FORM_SHEET
            "transparentModal", "transparent-modal" -> Style.TRANSPARENT_MODAL
            "browser" -> Style.BROWSER
            "push", "card", "none" -> null
            else -> NONE
        }

        /** One detent as the compiler normalizes it (config.ts routeDetent). */
        fun detent(raw: String): String? {
            val s = raw.trim()
            if (s == "large" || s == "fit") return s
            if (s == "medium") return "0.5"
            val v = (if (s.endsWith("%")) s.dropLast(1).toDoubleOrNull()?.div(100) else s.toDoubleOrNull()) ?: return null
            if (v <= 0 || v > 1) return null
            return if (v == 1.0) "1" else v.toString()
        }

        /** A link's own presentation: `Pair(true, null)` for `push`, `Pair(true, p)`; `Pair(false, null)` without one. */
        fun ofLink(props: Map<String, NNValue>?): Pair<Boolean, NNRoutePresentation?> {
            val raw = (props?.get("data-native-presentation") as? NNValue.Str)?.value ?: return false to null
            val st = style(raw)
            if (st === NONE) return false to null
            val s = st as? Style ?: return true to null
            val detents = if (s == Style.FORM_SHEET) ((props["data-native-detents"] as? NNValue.Str)?.value ?: "").split(',').mapNotNull { detent(it) } else emptyList()
            return true to NNRoutePresentation(s, detents)
        }

        /** A fragment or pushState on the entry below would restore a different URL and scroll position. */
        fun linkReturns(route: String, below: String, url: String): Boolean = below == route && url == route

        /** A link's presentation is its own navigation's only: `route` goes where the link points (`linkRoute`: its href
         *  resolved), the query, the fragment and a trailing slash aside. A router.push from a handler inside the link (a
         *  card's button) to another path is a bare push: the config's (iOS NNRoutePresentation.leads). */
        fun leads(linkRoute: String?, route: String): Boolean {
            fun path(r: String) = r.substringBefore('#').substringBefore('?').let { if (it.length > 1) it.removeSuffix("/") else it }
            return linkRoute != null && path(linkRoute) == path(route)
        }

        private val regexes = ConcurrentHashMap<String, Regex>()

        /** The config's presentation of `route` (its path), null when no pattern matches or it says `push`. */
        fun configured(manifest: Map<*, *>, route: String): NNRoutePresentation? {
            val rules = manifest["routePresentations"] as? List<*> ?: return null
            val path = NNTabMatch.pathOf(route)
            for (r in rules) {
                val m = r as? Map<*, *> ?: continue
                val regex = m["regex"] as? String ?: continue
                val re = regexes.getOrPut(regex) { try { Regex(regex) } catch (e: Exception) { Regex("(?!)") } }
                if (!re.containsMatchIn(path)) continue
                val s = style(m["presentation"] as? String ?: "") as? Style ?: return null
                return NNRoutePresentation(s, (m["detents"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList(), m["grabber"] as? Boolean,
                    (m["cornerRadius"] as? Number)?.toDouble(), m["overInitial"] == true)
            }
            return null
        }
    }
}

// Port of ios/Runtime/Style/NNNativeStyle.swift (lockstep:).
// `--native-*` custom properties (SPEC §10): platform defaults that plain CSS controls. The converter passes every
// `--native-*` declaration through per rule and condition, so variants apply (`md:`, `dark:`, `data-[…]:`); here they
// cascade and inherit like CSS custom properties and become decisions that carry their reason (agent tree, dev log):
//   --native-material       the surface behind an element (§10.2): none (default: the CSS, a backdrop-filter drawn as
//                           on the web) | glass | glass-clear | blur. Nothing turns into glass by itself.
//   --native-presentation   how an overlay is presented (§10.1): auto | sheet | popover | modal | menu | callout |
//                           inline | none
//   --native-glass-spacing  distance (px) at which the element's glass children merge; default 0
//   --native-haptic         the haptic an activation (a click) plays (§10.8): auto (default: a native control's own,
//                           none on plain taps) | light | medium | heavy | soft | rigid | selection | success | warning |
//                           error | none (also turns a control's own off)
// The decisions are the shared ones (the reasons mention iOS where the iOS port decides by an iOS fact); how Android
// draws a material is the renderer's business.

package dev.nextnative.style

import dev.nextnative.model.NNSwift

internal object NNNativeStyle {
    fun isNative(name: String): Boolean = name.startsWith("--native-")

    /** Pull-to-refresh on the page (SPEC §10.10): none (default) | auto; not inherited (NNDocument.refreshOwner). */
    const val REFRESH = "--native-refresh"
    /** The pull-to-refresh spinner's colour (a CSS colour, light-dark(); transparent hides it). */
    const val REFRESH_TINT = "--native-refresh-tint"
    /** On the list or its rows (docs/REFERENCE.md "Long lists"): auto (default: 64+ rows) | on (a native
     *  virtual list) | off (every row built); not inherited (dom/NNVirtualList.choice). */
    const val VIRTUAL_LIST = "--native-virtual-list"

    /** The element's `--native-*` values: the parent's (all but the material, which belongs to the surface declaring
     *  it, like a background, and the refresh and the virtual list, which belong to their element), then the matching entries', then the
     *  inline style's. */
    fun cascade(inherited: Map<String, String>, declared: Map<String, String>, inline: Map<String, String>): Map<String, String> {
        // nothing declared: the parent's map itself (most elements; a copy each was heap per box, android-heap-per-box)
        if (declared.isEmpty() && inline.isEmpty() && !inherited.containsKey(NNMaterial.property) && !inherited.containsKey(REFRESH) && !inherited.containsKey(VIRTUAL_LIST)) return inherited
        val out = LinkedHashMap(inherited)
        out.remove(NNMaterial.property)
        out.remove(REFRESH)
        out.remove(VIRTUAL_LIST)
        out.putAll(declared)
        out.putAll(inline)
        return out
    }
}

/** The surface behind an element (SPEC §10.0, §10.2): CSS `backdrop-filter` drawn as the web draws it, or a native
 *  material the app asked for. Nothing becomes Liquid Glass or a system material unless `--native-material` says so. */
class NNMaterial internal constructor(
    val kind: Kind,
    /** glass: the tint (the element's background color; null without one). solid: the opaque fill. */
    val color: NNColor? = null,
    /** blur, backdrop: the CSS backdrop blur radius (px; 0 without one). */
    val blurRadius: Double = 0.0,
    /** backdrop: `brightness()` of the backdrop filter (1 = unchanged, at most 1), drawn as black over the blur. */
    val brightness: Double = 1.0,
    /** Why the element got this material, e.g. "backdrop-filter: blur(12px)" or "--native-material: glass". */
    val reason: String,
) {
    enum class Kind(val rawValue: String) {
        NONE("none"),
        /** Liquid Glass tinted by `color`; the CSS background is not painted. Only from `--native-material: glass |
         *  glass-clear` (`native-glass`, `native-glass-clear`). */
        GLASS("glass"), GLASS_CLEAR("glass-clear"),
        /** A system blur material below the CSS background. Only from `--native-material: blur`. */
        BLUR("blur"),
        /** CSS `backdrop-filter`, as close to the browser's as the platform allows: a blur of `blurRadius` and
         *  `brightness`, below the CSS background. */
        BACKDROP("backdrop"),
        /** Reduce Transparency instead of glass or the system blur: `color` is an opaque fill painted instead of the
         *  material and the background. */
        SOLID("solid"),
    }

    /** "backdrop (backdrop-filter: blur(12px))": what the agent tree shows. */
    val summary: String get() = if (reason.isEmpty()) kind.rawValue else "${kind.rawValue} ($reason)"

    override fun equals(other: Any?): Boolean =
        other is NNMaterial && other.kind == kind && other.color == color && other.blurRadius == blurRadius &&
            other.brightness == brightness && other.reason == reason

    override fun hashCode(): Int = kind.hashCode() * 31 + reason.hashCode()
    override fun toString(): String = "NNMaterial($summary, color: $color, blurRadius: $blurRadius)"

    companion object {
        val none = NNMaterial(Kind.NONE, reason = "")
        internal const val property = "--native-material"

        /** `s` is the element's computed style without the material. `--native-material` defaults to `none`: the
         *  element keeps its CSS, and a `backdrop-filter` is drawn as the web draws it (SPEC §10.0: web-faithful by
         *  default). */
        internal fun decide(s: NNComputedStyle, env: NNStyleEnv): NNMaterial {
            val declared = s.native[property]
            val filters = s[NNProp.backdropFilter].list ?: emptyList()
            if (declared == null && filters.isEmpty()) return none
            val background = s[NNProp.backgroundColor].color?.let { if (it.a > 0) it else null }
            val material: NNMaterial = when (val d = declared ?: "none") {
                // without Liquid Glass (iOS < 26; Android) glass is the element's CSS: its background and
                // backdrop-filter, as the web draws them (`bg-black/60 backdrop-blur-md native-glass`)
                "glass", "glass-clear" -> if (!env.liquidGlass) return backdrop(filters, "--native-material: $d; Liquid Glass needs iOS 26")
                    else NNMaterial(if (d == "glass") Kind.GLASS else Kind.GLASS_CLEAR, color = background, reason = "--native-material: $d")
                "blur" -> NNMaterial(Kind.BLUR, blurRadius = s.blurRadius(NNProp.backdropFilter), reason = "--native-material: blur")
                "none" -> return backdrop(filters, if (declared == null) null else "--native-material: none")
                else -> return backdrop(filters, "unknown --native-material: $d")
            }
            if (!env.reduceTransparency) return material
            return NNMaterial(Kind.SOLID, color = solidFill(background, env.dark), reason = "Reduce Transparency, instead of ${material.summary}")
        }

        /** CSS `backdrop-filter` (Tailwind `backdrop-blur-*`, `backdrop-brightness-*`, `backdrop-grayscale`…): the first
         *  blur and the color functions are drawn (iOS: brightness ≤ 1 over the material, the other color functions on a
         *  snapshot of the backdrop, NNBackdropView; Android: a RenderEffect); the others (drop-shadow, url()) are named
         *  in the reason. Reduce Transparency changes nothing, as in Safari; CSS can react to it with
         *  `prefers-reduced-transparency`. */
        private fun backdrop(filters: List<NNStyleValue>, prefix: String?): NNMaterial {
            var radius = 0.0
            var brightness = 1.0
            var colors = false
            val drawn = ArrayList<String>()
            val skipped = ArrayList<String>()
            for (f in filters) {
                val args = f.list ?: continue
                val name = args.firstOrNull()?.keyword ?: continue
                if (args.size <= 1) continue
                val v = args[1].number ?: continue
                val text = "$name(${format(v)}${if (name == "blur") "px" else ""})"
                if (name == "blur" && radius == 0.0) { radius = v; drawn.add(text) }
                else if (name == "brightness" && v <= 1) { brightness *= v; drawn.add(text) }
                else if (name != "blur" && NNColorMatrix.function(name, v) != null) {
                    colors = colors || NNColorMatrix.function(name, v)?.isIdentity == false
                    drawn.add(text)
                }
                else skipped.add(text)
            }
            var reason = "backdrop-filter: " + (if (drawn.isEmpty()) "nothing drawn" else drawn.joinToString(" "))
            if (skipped.isNotEmpty()) reason += "; not drawn natively: " + skipped.joinToString(" ")
            if (prefix != null) reason = "$prefix; $reason"
            if (!(radius > 0) && !(brightness < 1) && !colors) return NNMaterial(Kind.NONE, reason = reason)
            return NNMaterial(Kind.BACKDROP, blurRadius = radius, brightness = brightness, reason = reason)
        }

        /** Swift: `v == v.rounded() ? String(Int(v)) : String(format: "%g", v)`. */
        private fun format(v: Double): String = if (v == NNSwift.rounded(v)) v.toLong().toString() else NNSwift.formatG(v)

        /** The background over the opaque color iOS gives materials under Reduce Transparency (secondary system background). */
        private fun solidFill(background: NNColor?, dark: Boolean): NNColor {
            val base = if (dark) NNColor(28 / 255.0, 28 / 255.0, 30 / 255.0) else NNColor(242 / 255.0, 242 / 255.0, 247 / 255.0)
            val c = background ?: return base
            fun over(v: Double, b: Double) = v * c.a + b * (1 - c.a)
            return NNColor(over(c.r, base.r), over(c.g, base.g), over(c.b, base.b), displayP3 = c.displayP3)
        }
    }
}

/** How an overlay primitive is presented natively (SPEC §10.1). */
enum class NNPresentation(val rawValue: String) {
    AUTO("auto"), SYSTEM("system"), SHEET("sheet"), POPOVER("popover"), MODAL("modal"), CALLOUT("callout"), INLINE("inline"), NONE("none");

    /** The overlay primitives of SPEC §10.1's table (Base UI / shadcn components): `SHEET` is shadcn's Sheet (a Dialog
     *  whose popup has a side). */
    enum class Overlay(val rawValue: String) {
        POPOVER("popover"), DIALOG("dialog"), SHEET("sheet"), DRAWER("drawer"), MENU("menu"), SELECT("select"), TOOLTIP("tooltip");

        /** Its next-native.config.json `presentation` key: a Sheet is a Dialog's (Base UI's Dialog draws both). */
        val configKey: String get() = if (this == SHEET) "dialog" else rawValue
    }

    data class Decision(val presentation: NNPresentation, val reason: String)

    companion object {
        internal const val property = "--native-presentation"

        fun fromRaw(raw: String): NNPresentation? = entries.firstOrNull { it.rawValue == raw }

        /** The presentation of `overlay` for an element whose resolved `--native-presentation` is `declared`, with the
         *  reason. Precedence: the element's CSS, then the app's default for the overlay (`configured`,
         *  next-native.config.json `presentation`), then the default. `auto` (the default) is web-faithful: the app's
         *  markup and CSS as mobile Chrome and Safari show them (`inline`; a Dialog or Sheet over the whole screen: `modal`,
         *  which Android draws inline too); a Drawer, a bottom sheet on the web too, is the
         *  platform's sheet; a tooltip shows on pointer hover only (a touch never opens one on the web). `system` is the
         *  platform's presentation by size class (a dialog is a sheet on compact width and a centered modal on regular
         *  width, a tooltip a callout; iOS NNPresentation.decide). */
        fun decide(declared: String?, overlay: Overlay, regularWidth: Boolean, configured: String? = null): Decision {
            // Ignore legacy menus even in cached manifests. UI SDK can still put its parts in a sheet.
            val styled = overlay == Overlay.MENU || overlay == Overlay.SELECT
            if (styled && (declared == "menu" || declared == "system")) return Decision(INLINE, "the app's markup")
            val key = overlay.configKey
            var prefix = ""
            if (declared != null && declared != "auto") {
                if (declared == "system") return system(overlay, regularWidth, "$property: system")
                fromRaw(declared)?.let { return Decision(it, "$property: $declared") }
                prefix = "unknown $property: $declared; "
            }
            if (!styled && configured != null && configured != "auto") {
                val source = "config presentation.$key: $configured"
                if (configured == "system") return system(overlay, regularWidth, prefix + source)
                fromRaw(configured)?.let { return Decision(it, prefix + source) }
                prefix += "unknown config presentation.$key: $configured; "
            }
            return when (overlay) {
                Overlay.DRAWER -> Decision(SHEET, prefix + "auto: drawer")
                Overlay.DIALOG, Overlay.SHEET -> Decision(MODAL, prefix + "auto: ${overlay.rawValue}, the app's markup over the screen")
                Overlay.TOOLTIP -> if (regularWidth) Decision(CALLOUT, prefix + "auto: tooltip on pointer hover") else Decision(NONE, prefix + "auto: tooltip, no touch opens it")
                else -> Decision(INLINE, prefix + "auto: ${overlay.rawValue}, the app's markup")
            }
        }

        /** The platform's presentation of `overlay` (`system`). */
        internal fun system(overlay: Overlay, regularWidth: Boolean, source: String): Decision {
            val width = if (regularWidth) "regular width" else "compact width"
            return when (overlay) {
                Overlay.POPOVER -> Decision(if (regularWidth) POPOVER else SHEET, "$source, $width")
                Overlay.DIALOG -> Decision(if (regularWidth) MODAL else SHEET, "$source, dialog, $width")
                Overlay.SHEET, Overlay.DRAWER -> Decision(SHEET, "$source, ${overlay.rawValue}")
                Overlay.MENU, Overlay.SELECT -> Decision(INLINE, "the app's markup")
                Overlay.TOOLTIP -> Decision(CALLOUT, source + if (regularWidth) ", tooltip on pointer hover" else ", tooltip on long-press")
            }
        }
    }
}

/** The radius of the first `blur()` of a filter list (`filter`, `backdrop-filter`), 0 without one. */
internal fun NNComputedStyle.blurRadius(p: NNProp): Double {
    for (f in this[p].list ?: emptyList()) {
        val args = f.list ?: continue
        if (args.firstOrNull()?.keyword != "blur" || args.size <= 1) continue
        val n = args[1].number ?: continue
        return n
    }
    return 0.0
}

/** A haptic (SPEC §10.8). The CSS kinds are `--native-haptic`'s values; TOGGLE_ON / TOGGLE_OFF / LONG_PRESS are native
 *  controls' own (a switch toggling, a long-press opening a context menu or callout). Played through
 *  View.performHapticFeedback only, which follows the user's Touch feedback setting (app/NNHaptics.kt). */
enum class NNHaptic(val rawValue: String) {
    LIGHT("light"), MEDIUM("medium"), HEAVY("heavy"), SOFT("soft"), RIGID("rigid"), SELECTION("selection"),
    SUCCESS("success"), WARNING("warning"), ERROR("error"),
    TOGGLE_ON("toggle-on"), TOGGLE_OFF("toggle-off"), LONG_PRESS("long-press");

    companion object {
        const val property = "--native-haptic"
        private val css = entries.take(9).associateBy { it.rawValue }

        /** The haptic of an activation of an element whose resolved `--native-haptic` is `declared`, with the reason:
         *  the declared kind, nothing for `none`, else (`auto`, unset, an unknown value) the control's own (`automatic`). */
        fun decide(declared: String?, automatic: NNHaptic?): Pair<NNHaptic?, String> {
            val v = declared?.trim()
            if (v == "none") return null to "$property: none"
            v?.let { css[it] }?.let { return it to "$property: $v" }
            val unknown = v?.let { if (it == "auto") "" else "unknown $property: $it; " } ?: ""
            return automatic to (automatic?.let { unknown + "automatic: " + it.rawValue } ?: unknown)
        }
    }
}

// Port of ios/Runtime/Style/NNCondition.swift (lockstep:).
// Condition atoms of style entries ("dark", "w>=640", "dark+hover", …; styles.md §3.6) and what they test.

package dev.nextnative.style

import dev.nextnative.model.NNSwift

/** The environment conditions are evaluated against. Width/height are the viewport in dp (== CSS px). */
data class NNStyleEnv(
    /** The color scheme (`dark` / `light` atoms, a table's dark vars): the system's appearance, or <html>'s theme where
     *  the table themes dark mode there (StyleTable.darkRoot: NNDocument.env). */
    var dark: Boolean,
    var width: Double,
    var height: Double,
    var canHover: Boolean = false,
    var reduceMotion: Boolean = false,
    var contrastMore: Boolean = false,
    /** Accessibility "Reduce Transparency": materials become opaque (`reduce-transparency` atom). */
    var reduceTransparency: Boolean = false,
    /** The platform renders Liquid Glass (iOS 26+); materials fall back to blurs without it. Always false on Android. */
    var liquidGlass: Boolean = false,
    /** `env(safe-area-inset-*)`: top, right, bottom, left. Zero unless the route's viewport export has
     *  `viewportFit: 'cover'` (SPEC §10.5): the page is inset by the safe area then, as in Safari. */
    var safeArea: List<Double> = listOf(0.0, 0.0, 0.0, 0.0),
    /** `env(keyboard-inset-height)`: how much of the viewport the software keyboard covers (0 while hidden). */
    var keyboard: Double = 0.0,
    /** How much of an edge-to-edge viewport the keyboard covers or took off it (`resizes-content`): it covers the
     *  navigation bar too, so `env(safe-area-inset-bottom)` is `safeArea`'s less this (NNEnvLength.variable; Chrome's
     *  rule, crbug.com/407420295). `safeArea` itself stays: what the sheets decide by. */
    var covered: Double = 0.0,
    /** The shell's platform for the `ios`, `android` and `native` atoms (`"ios"`, `"android"`); empty, the web, matches none. */
    var platform: String = "",
    /** Set only while an element's starting style is resolved (CSS Transitions 2 §3.3, the `starting` atom of
     *  `@starting-style` entries): its before-change style when it had none (NNDocument.startingStyle). */
    var starting: Boolean = false,
    /** The page's supported color schemes (HTML §4.2.5.4 `<meta name="color-scheme">`, Next's viewport `colorScheme`):
     *  what an element whose `color-scheme` is `normal` is rendered in (NNStyleResolver.usesDark), typed as the
     *  converter types the property (`light dark`, `dark`, `light`); "" without the meta. The route's (NNScreen). */
    var pageScheme: String = "",
    /** The system's appearance (`os-dark` / `os-light` atoms: a real `prefers-color-scheme` condition in a table whose
     *  `dark` follows <html>'s theme, e.g. an appearance setting's "system" tokens; media of `<picture>` sources). */
    var osDark: Boolean = false,
    /** Device pixels per CSS px (the display's density, Yoga's pixel grid): border and outline widths snap to them
     *  (NNStyleResolver.snapWidth). 1 where no screen is known (tests, golden dumps, SVG files). */
    var scale: Double = 1.0,
    var deviceKind: String = "",
) {
    /** native-glass draws Liquid Glass: iOS 26+ and not under Reduce Transparency, where it is a solid fill
     *  (NNMaterial.decide). The `glass` atom and `<html data-nn-glass>` (the `glass:` variant) test this. */
    val glassDrawn: Boolean get() = liquidGlass && !reduceTransparency
}

/** Element states that condition atoms can test. `hover` is also set while an element is pressed (styles.md §3.6). */
@JvmInline
value class NNElementState(val rawValue: Int) {
    fun contains(other: NNElementState) = rawValue and other.rawValue == other.rawValue
    fun isSuperset(of: NNElementState) = contains(of)
    fun union(other: NNElementState) = NNElementState(rawValue or other.rawValue)
    operator fun plus(other: NNElementState) = union(other)
    val isEmpty: Boolean get() = rawValue == 0

    companion object {
        val none = NNElementState(0)
        val hover = NNElementState(1 shl 0)
        val active = NNElementState(1 shl 1)
        val focus = NNElementState(1 shl 2)
        val focusVisible = NNElementState(1 shl 3)
        val disabled = NNElementState(1 shl 4)
        val checked = NNElementState(1 shl 5)
        val focusWithin = NNElementState(1 shl 6)
        /** Set only while resolving the `::placeholder` style of a form control. */
        val placeholder = NNElementState(1 shl 7)
        /** Set only while resolving the `::marker` style of a list item. */
        val marker = NNElementState(1 shl 8)
        /** Set only while resolving the element's `::before` / `::after` box (generated content, dom/NNGeneratedContent):
         *  only entries with that atom apply to it. */
        val before = NNElementState(1 shl 9)
        val after = NNElementState(1 shl 10)
        /** Set only while resolving the element's `::first-letter` style (NNInlineContent applies it to the first letter). */
        val firstLetter = NNElementState(1 shl 11)
        /** Set only while resolving the element's `::first-line` style (NNInlineContent applies it to the first line). */
        val firstLine = NNElementState(1 shl 12)
        /** Set only while resolving a top-layer element's `::backdrop` box (dom/NNTopLayer). */
        val backdrop = NNElementState(1 shl 13)
        /** Set only while a drawn control resolves its parts (forms/NNControl, render/NNControlView): a range's track or a
         *  progress/meter bar (`::-webkit-slider-runnable-track`, `::-webkit-progress-bar`…), and its thumb or value. */
        val controlTrack = NNElementState(1 shl 14)
        val controlThumb = NNElementState(1 shl 15)
        // Form states (Selectors 4 §14). `enabled` and `readOnly` come from the element's props (NNElement.styleState), the
        // others from its control's live value, set by forms/NNFormStates when they change.
        val enabled = NNElementState(1 shl 16)
        /** `:read-only`: every element that is not a mutable text field (`:read-write` is its negation). */
        val readOnly = NNElementState(1 shl 17)
        val placeholderShown = NNElementState(1 shl 18)
        /** A checkbox's `indeterminate` (a JS property), a `<progress>` without a value. */
        val indeterminate = NNElementState(1 shl 19)
        /** Candidates for constraint validation that satisfy their constraints, or not (forms and fieldsets: none of their
         *  fields is invalid); `user-*` once the user changed the value and left the field, or tried to submit its form. */
        val valid = NNElementState(1 shl 20)
        val invalid = NNElementState(1 shl 21)
        val userValid = NNElementState(1 shl 22)
        val userInvalid = NNElementState(1 shl 23)
        /** Set only while resolving a video's `::cue` style (the WebVTT cues it draws: render/NNCaptions). */
        val cue = NNElementState(1 shl 24)
        /** `:default` (Selectors 4 §14.3.3): a checkbox / radio checked by default (`defaultChecked`, React's first
         *  `checked`), an option selected by default (`selected`, its select's `defaultValue`), a form's default button
         *  (its first submit button). Set by forms/NNFormStates. */
        val isDefault = NNElementState(1 shl 25)
        /** `:in-range` / `:out-of-range` (Selectors 4 §14.6): a candidate for constraint validation with range limitations
         *  (`min` / `max` of a number, date or time input; a range input's own), its value inside or outside them. */
        val inRange = NNElementState(1 shl 26)
        val outOfRange = NNElementState(1 shl 27)
        /** Set only while resolving a details' `::details-content` box (the box its body is laid out in: dom/NNDetails). */
        val detailsContent = NNElementState(1 shl 28)
        /** The states forms/NNFormStates sets as values change (it does nothing when the table tests none of them). */
        val formValues = NNElementState(placeholderShown.rawValue or indeterminate.rawValue or valid.rawValue or invalid.rawValue or
            userValid.rawValue or userInvalid.rawValue or inRange.rawValue or outOfRange.rawValue)

        val byName: Map<String, NNElementState> = mapOf(
            "hover" to hover, "active" to active, "focus" to focus, "focus-visible" to focusVisible,
            "disabled" to disabled, "checked" to checked, "focus-within" to focusWithin, "placeholder" to placeholder,
            "marker" to marker, "enabled" to enabled, "read-only" to readOnly, "placeholder-shown" to placeholderShown,
            "indeterminate" to indeterminate, "valid" to valid, "invalid" to invalid, "user-valid" to userValid, "user-invalid" to userInvalid,
            "default" to isDefault, "in-range" to inRange, "out-of-range" to outOfRange,
        )
    }
}

/** Which parts of the environment an element's styles depend on (decides what to re-resolve on a change). */
@JvmInline
value class NNStyleDependency(val rawValue: Int) {
    fun contains(other: NNStyleDependency) = rawValue and other.rawValue == other.rawValue
    fun union(other: NNStyleDependency) = NNStyleDependency(rawValue or other.rawValue)
    operator fun plus(other: NNStyleDependency) = union(other)

    companion object {
        val none = NNStyleDependency(0)
        val scheme = NNStyleDependency(1 shl 0)
        val viewport = NNStyleDependency(1 shl 1)
        val state = NNStyleDependency(1 shl 2)
        val accessibility = NNStyleDependency(1 shl 3)
        /** Structural pseudo-classes: the element's position among its siblings. */
        val siblings = NNStyleDependency(1 shl 4)
        /** A relation to an ancestor or earlier sibling (group-*, peer-*, `.x > *` with conditions on the parent). */
        val relatives = NNStyleDependency(1 shl 5)
        /** `:has()`: the element's descendants. */
        val descendants = NNStyleDependency(1 shl 6)
        /** `@container` conditions or cq* units: the size of a query container around the element. */
        val container = NNStyleDependency(1 shl 7)
    }
}

/** The query containers around an element, nearest first (`container-type` other than `normal`): what its `@container`
 *  conditions and cq* units read. Sizes are content boxes in CSS px, null until the container was laid out. */
data class NNContainers(val list: List<Container> = emptyList()) {
    data class Container(
        val names: List<String>,
        /** `container-type: size` (both axes); else `inline-size` (width only). */
        val size: Boolean,
        val width: Double?,
        val height: Double?,
        /** An anchored query container (`container-type: anchored`, CSS Anchor Positioning 1 §6): the position option its
         *  anchor pass chose (`none`: its own style; the option's words joined by `/`), null for a size container only. */
        val anchored: String? = null,
        /** Answers size queries (`container-type` inline-size or size). */
        val sized: Boolean = true,
    )

    /** The container a query of this axis asks: the nearest with that name, else the nearest that can answer it. */
    internal fun container(name: String?, height: Boolean): Container? {
        if (name != null) {
            val c = list.firstOrNull { it.sized && name in it.names } ?: return null
            return if (!height || c.size) c else null
        }
        return list.firstOrNull { it.sized && (!height || it.size) }
    }

    /** The anchored query container an `anchored(fallback: …)` query asks: the nearest (with that name). */
    internal fun anchoredContainer(name: String?): Container? = list.firstOrNull { it.anchored != null && (name == null || name in it.names) }

    /** cq* units: the nearest eligible container's size, else the (small) viewport's. */
    internal fun unit(unit: String, env: NNStyleEnv): Double? {
        val wc = container(null, false)
        val hc = container(null, true)
        val w = if (wc != null) wc.width ?: return null else env.width // a container not laid out yet
        val h = if (hc != null) hc.height ?: return null else env.height
        return when (unit) {
            "cqw", "cqi" -> w
            "cqh", "cqb" -> h
            "cqmin" -> minOf(w, h)
            "cqmax" -> maxOf(w, h)
            else -> null
        }
    }
}

internal sealed class NNCondAtom {
    enum class Op { GE, GT, LE, LT, EQ }
    data class Scheme(val dark: Boolean) : NNCondAtom()
    /** `os-dark` / `os-light`: the system's appearance (NNStyleEnv.osDark). */
    data class OsScheme(val dark: Boolean) : NNCondAtom()
    class Width(val op: Op, val n: Double) : NNCondAtom()
    class Height(val op: Op, val n: Double) : NNCondAtom()
    data class Landscape(val landscape: Boolean) : NNCondAtom()
    data class CanHover(val canHover: Boolean) : NNCondAtom()
    data class ReduceMotion(val reduce: Boolean) : NNCondAtom()
    /** `contrast-more` (`prefers-contrast: more`: high contrast text) or `contrast-normal` (its negation: Chrome on a
     *  phone matches `no-preference` whenever it does not match `more`). */
    data class ContrastMore(val more: Boolean) : NNCondAtom()
    data class ReduceTransparency(val reduce: Boolean) : NNCondAtom()
    data class State(val state: NNElementState) : NNCondAtom()
    /** `!hover` (`:not(:hover)`): the element is not in the state. */
    data class NotState(val state: NNElementState) : NNCondAtom()
    /** `before` / `after`: the entry styles the element's pseudo-element (no dependency: it is resolved with the element). */
    data class Pseudo(val state: NNElementState) : NNCondAtom()
    /** `ios`, `android` (the platform), or `native` (null: any app). */
    data class Platform(val platform: String?) : NNCondAtom()
    data class Device(val kind: String, val negate: Boolean) : NNCondAtom()
    /** `glass` / `no-glass`: native-glass renders as Liquid Glass (NNStyleEnv.glassDrawn: iOS 26+, not under Reduce
     *  Transparency, never on Android), the `glass:` variant. */
    data class Glass(val glass: Boolean) : NNCondAtom()
    /** `@container [name] (width|height op N)`: the query container's content box. */
    class Container(val name: String?, val height: Boolean, val op: Op, val n: Double) : NNCondAtom()
    /** `@container [name] anchored(fallback: <option>)` (`@anchored=…`, `@anchored!=…` for `not`): the option the nearest
     *  anchored query container's anchor pass chose (dom/NNAnchors). */
    class Anchored(val name: String?, val option: String, val negate: Boolean) : NNCondAtom()
    /** `starting`: an `@starting-style` entry, applied only to an element's starting style (`NNStyleEnv.starting`). */
    object Starting : NNCondAtom()
    object Never : NNCondAtom()

    val dependency: NNStyleDependency
        get() = when (this) {
            is Scheme, is OsScheme -> NNStyleDependency.scheme
            is Width, is Height, is Landscape, is Device -> NNStyleDependency.viewport
            is State, is NotState -> NNStyleDependency.state
            is CanHover, is ReduceMotion, is ContrastMore, is ReduceTransparency, is Glass -> NNStyleDependency.accessibility
            is Container, is Anchored -> NNStyleDependency.container
            is Platform, is Pseudo, Starting, Never -> NNStyleDependency.none // the platform never changes; pseudo-elements restyle with their element
        }

    fun matches(env: NNStyleEnv, state: NNElementState, containers: NNContainers? = null): Boolean = when (this) {
        // no such container, or not laid out yet: the query is unknown, which is false
        is Container -> containers?.container(name, height)?.let { c -> (if (height) c.height else c.width)?.let { compare(it, op, n) } } ?: false
        // no anchored container around: unknown, which is false (`not` of it too)
        is Anchored -> containers?.anchoredContainer(name)?.anchored?.let { (it == option) != negate } ?: false
        is Scheme -> env.dark == dark
        is OsScheme -> env.osDark == dark
        is Width -> compare(env.width, op, n)
        is Height -> compare(env.height, op, n)
        is Landscape -> (env.width > env.height) == landscape
        is CanHover -> env.canHover == canHover
        is ReduceMotion -> env.reduceMotion == reduce
        is ContrastMore -> env.contrastMore == more
        is ReduceTransparency -> env.reduceTransparency == reduce
        is State -> state.contains(this.state)
        is NotState -> !state.contains(this.state)
        is Pseudo -> state.contains(this.state)
        is Device -> (env.deviceKind == kind) != negate
        is Platform -> if (platform == null) env.platform.isNotEmpty() else env.platform == platform
        is Glass -> env.glassDrawn == glass
        Starting -> env.starting
        Never -> false
    }

    companion object {
        private val ops = listOf(">=" to Op.GE, "<=" to Op.LE, ">" to Op.GT, "<" to Op.LT, "=" to Op.EQ)

        fun parse(atom: String): NNCondAtom {
            when (atom) {
                "dark" -> return Scheme(true)
                "light" -> return Scheme(false)
                "os-dark" -> return OsScheme(true)
                "os-light" -> return OsScheme(false)
                "portrait" -> return Landscape(false)
                "landscape" -> return Landscape(true)
                "can-hover" -> return CanHover(true)
                "no-hover" -> return CanHover(false)
                "reduce-motion" -> return ReduceMotion(true)
                "motion-ok" -> return ReduceMotion(false)
                "contrast-more" -> return ContrastMore(true)
                "contrast-normal" -> return ContrastMore(false)
                "reduce-transparency" -> return ReduceTransparency(true)
                "transparency-ok" -> return ReduceTransparency(false)
                "ios", "android" -> return Platform(atom)
                "native" -> return Platform(null)
                "glass" -> return Glass(true)
                "no-glass" -> return Glass(false)
                "starting" -> return Starting
                "before" -> return Pseudo(NNElementState.before)
                "after" -> return Pseudo(NNElementState.after)
                "first-letter" -> return Pseudo(NNElementState.firstLetter)
                "first-line" -> return Pseudo(NNElementState.firstLine)
                "backdrop" -> return Pseudo(NNElementState.backdrop)
                "cue" -> return Pseudo(NNElementState.cue)
                "details-content" -> return Pseudo(NNElementState.detailsContent)
                "control-track" -> return Pseudo(NNElementState.controlTrack)
                "control-thumb" -> return Pseudo(NNElementState.controlThumb)
                // ::marker: a pseudo-element of its own (its entries only, inheriting from the list item; dom/NNListMarker)
                "marker" -> return Pseudo(NNElementState.marker)
            }
            if (atom.startsWith("device-")) return Device(atom.removePrefix("device-"), false)
            if (atom.startsWith("no-device-")) return Device(atom.removePrefix("no-device-"), true)
            if (atom.startsWith("@")) { // `@w>=384`, `@card:h<480`
                var rest = atom.substring(1)
                var name: String? = null
                val colon = rest.indexOf(':')
                if (colon >= 0) { name = rest.substring(0, colon); rest = rest.substring(colon + 1) }
                if (rest.startsWith("anchored!=")) return Anchored(name, rest.substring(10), true)
                if (rest.startsWith("anchored=")) return Anchored(name, rest.substring(9), false)
                val dim = rest.firstOrNull()
                if (dim != 'w' && dim != 'h') return Never
                rest = rest.substring(1)
                for ((sym, op) in ops) {
                    if (!rest.startsWith(sym)) continue
                    val n = NNSwift.double(rest.substring(sym.length)) ?: return Never
                    return Container(name, dim == 'h', op, n)
                }
                return Never
            }
            val first = atom.firstOrNull()
            if (first == 'w' || first == 'h') {
                val rest = atom.substring(1)
                for ((sym, op) in ops) {
                    if (!rest.startsWith(sym)) continue
                    val n = NNSwift.double(rest.substring(sym.length)) ?: return Never
                    return if (first == 'w') Width(op, n) else Height(op, n)
                }
            }
            NNElementState.byName[atom]?.let { return State(it) }
            if (atom.startsWith("!")) NNElementState.byName[atom.substring(1)]?.let { return NotState(it) }
            return Never // unknown atoms never match
        }

        private fun compare(v: Double, op: Op, n: Double): Boolean = when (op) {
            Op.GE -> v >= n
            Op.GT -> v > n
            Op.LE -> v <= n
            Op.LT -> v < n
            Op.EQ -> v == n
        }
    }
}

/** A parsed condition key: all atoms must match ("" = always). */
internal class NNCondition(
    /** As written in the table (`dark+hover`); the dev inspector shows it. */
    val key: String,
) {
    val atoms: List<NNCondAtom> = if (key.isEmpty()) emptyList() else NNSwift.split(key, '+').map { NNCondAtom.parse(it) }
    val dependency: NNStyleDependency = atoms.fold(NNStyleDependency.none) { acc, a -> acc.union(a.dependency) }
    /** The pseudo-element the entry styles (`before`, `after`), empty for the element itself. */
    val pseudo: NNElementState = atoms.fold(NNElementState.none) { acc, a -> if (a is NNCondAtom.Pseudo) acc.union(a.state) else acc }
    /** An `@starting-style` entry (the `starting` atom). */
    val starting: Boolean = atoms.any { it === NNCondAtom.Starting }

    fun matches(env: NNStyleEnv, state: NNElementState, containers: NNContainers? = null): Boolean =
        atoms.all { it.matches(env, state, containers) }
}

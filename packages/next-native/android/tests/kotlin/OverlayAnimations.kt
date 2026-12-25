// Port of ios/Tests/Style/OverlayAnimations.swift (lockstep:).
// shadcn's overlay animations on the runtime: the converter's table for
// src/compiler/test-fixtures/styles/overlay-animations.css (fixtures/overlay-animations.json) resolved like the app does:
// tw-animate-css's `animation` shorthand with vars, its keyframes' element vars, Base UI's vars from inline styles and
// native positioning (inherited custom properties), declarations invalid at computed-value time, box shorthands.

import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleNode
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNColor
import java.io.File

/** An element for selectors with data attributes. */
private class Part(val attributes: Map<String, String>) : NNStyleNode {
    override val styleTag = "div"
    override fun hasClass(name: String) = false
    override fun styleAttribute(name: String): String? = attributes[name]
    override val styleState: NNElementState get() = NNElementState.none
    override val styleParent: NNStyleNode? get() = null
    override val styleChildren: List<NNStyleNode> get() = emptyList()
}

/** Returns (checks, failures). */
internal fun overlayAnimationChecks(fixtures: File): Pair<Int, List<String>> {
    var checked = 0
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: () -> String) {
        checked += 1
        if (!ok) failures.add("overlay animations: " + what())
    }
    val table = NNStyleTable(File(fixtures, "overlay-animations.json").readBytes())
    var env = NNStyleEnv(false, 402.0, 874.0)
    fun style(cls: String, attrs: Map<String, String> = emptyMap(), vars: Map<String, String> = emptyMap(),
              parent: NNComputedStyle? = NNComputedStyle.initial): NNComputedStyle =
        NNStyleResolver.compute(table.rules("div", cls), inlineVars = vars, table = table, env = env, node = Part(attrs), parent = parent)
    fun list(v: NNStyleValue): List<NNStyleValue> = v.list ?: emptyList()
    fun kw(s: String) = NNStyleValue.Keyword(s)
    fun num(d: Double) = NNStyleValue.Num(d)
    fun pc(d: Double) = NNStyleValue.Percent(d)
    fun lst(vararg v: NNStyleValue) = NNStyleValue.Lst(v.toList())

    // `animate-in` + `duration-100`: the shorthand's vars come from the element's other classes
    val open = style("data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 duration-100", mapOf("data-open" to ""))
    check(list(open[NNProp.animationName]) == listOf(kw("enter")) && list(open[NNProp.animationDuration]) == listOf(num(0.1)) &&
        list(open[NNProp.animationTimingFunction]) == listOf(kw("ease")) && list(open[NNProp.animationDelay]) == listOf(num(0.0)) &&
        list(open[NNProp.animationIterationCount]) == listOf(num(1.0)) && list(open[NNProp.animationDirection]) == listOf(kw("normal")) &&
        list(open[NNProp.animationFillMode]) == listOf(kw("none"))) {
        "animate-in duration-100: ${open[NNProp.animationName]} ${open[NNProp.animationDuration]} ${open[NNProp.animationTimingFunction]}"
    }
    check(open.animationVars["--tw-enter-opacity"] == "0" && open.animationVars["--tw-enter-scale"] == "0.95") { "keyframe vars kept: ${open.animationVars}" }
    // the keyframes read them (the renderer substitutes the same way)
    val frame = table.keyframes["enter"]?.firstOrNull()
    val lookup: (String) -> String? = { open.animationVars[it] ?: open.inheritedVars[it] }
    val opacity = frame?.decls?.firstOrNull { it.prop == NNProp.opacity }?.let { d ->
        (d.value as? NNStyleValue.Template)?.let { NNCSSText.substitute(it.text, lookup, table.initialVars) }
    }
    check(opacity == "0") { "keyframe opacity var(--tw-enter-opacity,1) → ${opacity ?: "nil"}" }
    val transform = frame?.decls?.firstOrNull { it.prop == NNProp.transform }?.let { d ->
        (d.value as? NNStyleValue.Template)?.let { t -> NNCSSText.substitute(t.text, lookup, table.initialVars)?.let { NNCSSText.value(NNProp.transform, it, NNColor.black) } }
    }
    check(transform == lst(lst(kw("translate"), num(0.0), num(0.0)), lst(kw("scale3d"), num(0.95), num(0.95), num(0.95)))) {
        "keyframe transform with --tw-enter-scale: $transform"
    }
    // a later longhand overrides its part of the shorthand; the others keep theirs
    val forwards = style("data-open:animate-in fill-mode-forwards", mapOf("data-open" to ""))
    check(list(forwards[NNProp.animationFillMode]) == listOf(kw("forwards")) && list(forwards[NNProp.animationDuration]) == listOf(num(0.15))) {
        "fill-mode-forwards after animate-in: ${forwards[NNProp.animationFillMode]} ${forwards[NNProp.animationDuration]}"
    }
    val closed = style("data-open:animate-in data-closed:animate-out data-closed:fade-out-0 duration-200", mapOf("data-closed" to ""))
    check(list(closed[NNProp.animationName]) == listOf(kw("exit")) && list(closed[NNProp.animationDuration]) == listOf(num(0.2))) {
        "animate-out: ${closed[NNProp.animationName]}"
    }
    check(style("data-open:animate-in", mapOf("data-open" to "false"))[NNProp.animationName] == NNComputedStyle.initial[NNProp.animationName]) { "data-open=false" }
    env = env.copy(reduceMotion = true)
    check(list(style("data-open:animate-in motion-reduce:animate-none", mapOf("data-open" to ""))[NNProp.animationName]) == listOf(kw("none"))) {
        "motion-reduce:animate-none"
    }
    env = env.copy(reduceMotion = false)
    check(style("data-open:animate-in").animationVars.isEmpty()) { "no animation: no vars kept" }

    // custom properties inherit unless element-local: Base UI's positioner vars reach the popup
    val positioner = style("", vars = mapOf("--transform-origin" to "100% -4px", "--available-height" to "639px", "--anchor-width" to "112px"))
    val popup = style("origin-(--transform-origin) max-h-(--available-height) w-(--anchor-width)", parent = positioner)
    check(popup[NNProp.transformOrigin] == lst(pc(100.0), num(-4.0)) && popup[NNProp.maxHeight] == num(639.0) && popup[NNProp.width] == num(112.0)) {
        "positioner vars on the popup: ${popup[NNProp.transformOrigin]} ${popup[NNProp.maxHeight]} ${popup[NNProp.width]}"
    }
    val topSide = style("origin-(--transform-origin)", parent = style("", vars = mapOf("--transform-origin" to "78.84375px calc(100% + 4px)")))
    check(topSide[NNProp.transformOrigin] == lst(num(78.84375), lst(pc(100.0), num(4.0)))) { "calc(100% + 4px) origin: ${topSide[NNProp.transformOrigin]}" }
    val fading = style("data-open:fade-in-0", mapOf("data-open" to ""))
    check(fading.inheritedVars["--tw-enter-opacity"] == null && style("", parent = fading).animationVars.isEmpty()) { "element-local vars do not inherit" }
    // invalid at computed-value time: unset (initial for these)
    val bare = style("origin-(--transform-origin) max-h-(--available-height)")
    check(bare[NNProp.transformOrigin] == NNComputedStyle.initial[NNProp.transformOrigin] && bare[NNProp.maxHeight] == kw("none")) {
        "missing vars: ${bare[NNProp.transformOrigin]} ${bare[NNProp.maxHeight]}"
    }

    // the Drawer: vars Base UI sets inline, read through class vars and calc/clamp/max
    val ending = style("transition data-ending-style:duration-[calc(var(--drawer-swipe-strength)*400ms)]", mapOf("data-ending-style" to ""),
        vars = mapOf("--drawer-swipe-strength" to "0.5"))
    check(ending[NNProp.transitionDuration] == num(0.2)) { "swipe strength 0.5 × 400ms: ${ending[NNProp.transitionDuration]}" }
    val backdrop = style("opacity-[max(var(--drawer-overlay-min-opacity,0),calc(1-var(--drawer-swipe-progress)))]",
        vars = mapOf("--drawer-swipe-progress" to "0.8", "--drawer-overlay-min-opacity" to "0.5"))
    check(backdrop[NNProp.opacity] == num(0.5)) { "max(0.5, 1 - 0.8): ${backdrop[NNProp.opacity]}" }
    check(style("opacity-[max(var(--drawer-overlay-min-opacity,0),calc(1-var(--drawer-swipe-progress)))]",
        vars = mapOf("--drawer-swipe-progress" to "0"))[NNProp.opacity] == num(1.0)) { "max(0, 1 - 0)" }
    val stack = style("[--stack-progress:clamp(0,var(--drawer-swipe-progress),1)] [--stack-scale:clamp(0,calc(1-(var(--nested-drawers)*0.05)+(0.05*var(--stack-progress))),1)] transform-[scale(var(--stack-scale))]",
        vars = mapOf("--nested-drawers" to "1", "--drawer-swipe-progress" to "0"))
    check(stack[NNProp.transform] == lst(lst(kw("scale"), num(0.95), num(0.95)))) { "stack scale with one nested drawer: ${stack[NNProp.transform]}" }
    val sheet = style("h-(--drawer-content-height) [--drawer-content-height:var(--drawer-height,auto)] data-snap-points:[--drawer-content-height:100dvh]")
    check(sheet[NNProp.height] == kw("auto")) { "drawer height without --drawer-height: ${sheet[NNProp.height]}" }
    val snapping = style("h-(--drawer-content-height) [--drawer-content-height:var(--drawer-height,auto)] data-snap-points:[--drawer-content-height:100dvh]",
        mapOf("data-snap-points" to ""))
    check(snapping[NNProp.height] == num(874.0)) { "data-snap-points: 100dvh: ${snapping[NNProp.height]}" }
    val closedTransform = style("data-[swipe-direction=down]:[--closed-transform:translate3d(0,calc(100%+var(--drawer-inset,0px)+2px),0)] data-starting-style:transform-(--closed-transform)",
        mapOf("data-swipe-direction" to "down", "data-starting-style" to ""))
    check(closedTransform[NNProp.transform] == lst(lst(kw("translate"), num(0.0), lst(pc(100.0), num(2.0))))) {
        "--closed-transform keeps calc(100% + 2px) for the box size: ${closedTransform[NNProp.transform]}"
    }

    // the cart's content keeps its totals above the snap point: env() and Base UI's var, inherited from the popup
    env = env.copy(safeArea = listOf(62.0, 0.0, 34.0, 0.0))
    val content = "pb-[max(env(safe-area-inset-bottom),var(--drawer-snap-point-offset,0px))]"
    val snapped = style(content, parent = style("", vars = mapOf("--drawer-snap-point-offset" to "253.6px")))
    check(snapped[NNProp.paddingBottom] == num(253.6) && style(content)[NNProp.paddingBottom] == num(34.0)) {
        "max(env(safe-area-inset-bottom), snap offset): ${snapped[NNProp.paddingBottom]} ${style(content)[NNProp.paddingBottom]}"
    }
    env = env.copy(safeArea = listOf(0.0, 0.0, 0.0, 0.0))

    // box shorthands with a var keep one value per side
    val padded = style("p-(--gap)_auto", vars = mapOf("--gap" to "8px"))
    check(padded[NNProp.paddingTop] == num(8.0) && padded[NNProp.paddingBottom] == num(8.0) && padded[NNProp.paddingRight] == num(0.0) &&
        padded[NNProp.paddingLeft] == num(0.0)) { "padding: var(--gap) 0: ${padded[NNProp.paddingTop]} ${padded[NNProp.paddingRight]}" }
    // shorthand parsing: keywords go to the first longhand they fit, times are duration then delay
    val parsed = NNCSSText.animation("spin 1s linear infinite, pulse 2s cubic-bezier(0.4,0,0.6,1) 0.5s 3 alternate both")
    check(parsed?.get(NNProp.animationName) == lst(kw("spin"), kw("pulse")) && parsed?.get(NNProp.animationDelay) == lst(num(0.0), num(0.5)) &&
        parsed?.get(NNProp.animationIterationCount) == lst(kw("infinite"), num(3.0)) &&
        parsed?.get(NNProp.animationTimingFunction) == lst(kw("linear"), lst(num(0.4), num(0.0), num(0.6), num(1.0))) &&
        parsed?.get(NNProp.animationFillMode) == lst(kw("none"), kw("both"))) { "animation shorthand list: $parsed" }
    check(NNCSSText.animation("enter 0.1s ease 0s 1 normal none")?.get(NNProp.animationName) == lst(kw("enter"))) { "normal → direction, none → fill" }
    val maxHeight = NNCSSText.plain(NNProp.maxHeight, NNCSSText.viewportUnits("calc(100dvh - 96px)", 402.0, 874.0))
    check(maxHeight == num(778.0)) { "calc(100dvh - 6rem) on an 874 pt viewport: $maxHeight" }
    check(NNCSSText.substitute("var(--a)var(--b)", { mapOf("--a" to "0.15s", "--b" to "ease")[it] }, emptyMap()) == "0.15s ease") { "substituted tokens do not merge" }
    check(NNCSSText.substitute("scale(var(--x))", { null }, emptyMap()) == null) { "missing var without fallback: invalid" }
    check(NNCSSText.substitute("var(--a, 3px)", { mapOf("--a" to "var(--missing)")[it] }, emptyMap()) == "3px") { "a var whose value is invalid takes the fallback" }
    // shadcn's Dialog `max-w-[calc(100%-2rem)]`: box lengths keep the %/px sum for NNYoga (the containing block), from
    // the table's string and from a runtime template; other properties take the px part, plain values stay typed
    val sum = lst(pc(100.0), num(-32.0))
    check(NNStyleValue.parse("calc(100% + -32px)", NNProp.maxWidth) == sum) { "table calc(100% + -32px) on max-width" }
    // with rem (a table with runtime rem, an inline style): a runtime length, of the root's font size (NNEnvLength)
    check(NNStyleValue.parse("calc(100% - 2rem)", NNProp.marginLeft) == kw("calc(100% - 2rem)")) { "table calc(100% - 2rem) on margin-left" }
    check(NNEnvLength.evaluateLength("calc(100% - 2rem)", NNStyleEnv(dark = false, width = 402.0, height = 874.0), null, null, true)?.value == sum) { "calc(100% - 2rem) at rem 16" }
    check(NNStyleValue.parse("calc(50% + 0px)", NNProp.width) == pc(50.0)) { "a sum without px is a percentage" }
    check(NNStyleValue.parse("calc(100% + -32px)", NNProp.letterSpacing) == kw("calc(100% + -32px)")) { "not a box length: kept as text" }
    check(NNCSSText.plain(NNProp.maxWidth, "calc(100% - 32px)") == sum) { "template sum on max-width: ${NNCSSText.plain(NNProp.maxWidth, "calc(100% - 32px)")}" }
    check(NNCSSText.plain(NNProp.columnGap, "calc(100% - 32px)") == num(-32.0)) { "template sum elsewhere: its px part" }
    // :root vars for inline styles (materials: `--normal-bg: var(--popover)`); keepUnknown leaves other vars to the resolver
    check(NNCSSText.substituteKnown("var(--a) var(--b, var(--a))", mapOf("--a" to "1px")) == "1px var(--b, 1px)") { "substituteKnown" }

    // animation-play-state (longhand, shorthand, runtime shorthand) and the easings beyond cubic-bezier (android-animations)
    check(style("paused")[NNProp.animationPlayState] == lst(kw("paused"))) { "animation-play-state: ${style("paused")[NNProp.animationPlayState]}" }
    check(style("animate-spin-paused")[NNProp.animationPlayState] == lst(kw("paused")) && style("")[NNProp.animationPlayState] == lst(kw("running"))) {
        "the shorthand's play state: ${style("animate-spin-paused")[NNProp.animationPlayState]}"
    }
    check(NNCSSText.animation("spin 1s paused, pulse 2s")?.get(NNProp.animationPlayState) == lst(kw("paused"), kw("running"))) {
        "runtime shorthand play state: ${NNCSSText.animation("spin 1s paused, pulse 2s")}"
    }
    val spring = dev.nextnative.style.NNTimingFunction.from(style("ease-spring")[NNProp.transitionTimingFunction])
    check(style("ease-spring")[NNProp.transitionTimingFunction] == lst(kw("linear"), num(0.0), num(0.0), num(1.2), num(0.6), num(1.0), num(1.0)) &&
        Math.abs(spring(0.3) - 0.6) < 1e-9 && Math.abs(spring(0.8) - 1.1) < 1e-9 && spring(1.0) == 1.0) {
        "linear(0, 1.2 60%, 1): ${style("ease-spring")[NNProp.transitionTimingFunction]} ${spring(0.3)} ${spring(0.8)}"
    }
    check(style("transition-spring")[NNProp.transitionTimingFunction] == lst(kw("linear"), num(0.0), num(0.0), num(0.25), num(0.5), num(1.0), num(1.0))) {
        "transition shorthand with linear(): ${style("transition-spring")[NNProp.transitionTimingFunction]}"
    }
    check(NNCSSText.plain(NNProp.transitionTimingFunction, "linear(0, .5 30% 40%, 1)") ==
        lst(kw("linear"), num(0.0), num(0.0), num(0.5), num(0.3), num(0.5), num(0.4), num(1.0), num(1.0))) {
        "runtime linear() canonical: ${NNCSSText.plain(NNProp.transitionTimingFunction, "linear(0, .5 30% 40%, 1)")}"
    }
    val none = dev.nextnative.style.NNTimingFunction.from(style("steps-none")[NNProp.transitionTimingFunction])
    val both = dev.nextnative.style.NNTimingFunction.from(lst(kw("steps"), num(3.0), kw("jump-both")))
    val start = dev.nextnative.style.NNTimingFunction.from(lst(kw("steps"), num(4.0), kw("start")))
    check(none(0.0) == 0.0 && Math.abs(none(0.5) - 2.0 / 3) < 1e-9 && none(0.99) == 1.0 && both(0.0) == 0.25 && both(0.99) == 0.75 &&
        start(0.0) == 0.25 && start(1.0) == 1.0) { "steps positions: ${none(0.5)} ${both(0.0)} ${both(0.99)} ${start(0.0)}" }
    return checked to failures
}

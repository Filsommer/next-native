// shadcn's overlay animations on the runtime: the converter's table for
// src/compiler/test-fixtures/styles/overlay-animations.css (fixtures/overlay-animations.json) resolved like the app does:
// tw-animate-css's `animation` shorthand with vars, its keyframes' element vars, Base UI's vars from inline styles and
// native positioning (inherited custom properties), declarations invalid at computed-value time, box shorthands.

import Foundation

/// An element for selectors with data attributes.
private final class Part: NNStyleNode {
    let attributes: [String: String]
    init(_ attributes: [String: String]) { self.attributes = attributes }
    let styleTag = "div"
    func hasClass(_ name: String) -> Bool { false }
    func styleAttribute(_ name: String) -> String? { attributes[name] }
    var styleState: NNElementState { [] }
    var styleParent: NNStyleNode? { nil }
    var styleChildren: [NNStyleNode] { [] }
    var styleSiblingPosition: (index: Int, count: Int)? { nil }
}

/// Returns (checks, failures).
func overlayAnimationChecks(_ fixtures: URL) throws -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    func check(_ ok: Bool, _ what: @autoclosure () -> String) {
        checked += 1
        if !ok { failures.append("overlay animations: " + what()) }
    }
    let table = try NNStyleTable(json: Data(contentsOf: fixtures.appendingPathComponent("overlay-animations.json")))
    var env = NNStyleEnv(dark: false, width: 402, height: 874)
    func style(_ cls: String, attrs: [String: String] = [:], vars: [String: String] = [:], parent: NNComputedStyle? = .initial) -> NNComputedStyle {
        NNStyleResolver.compute(table.rules(tag: "div", className: cls), inlineVars: vars, table: table, env: env, node: Part(attrs), parent: parent)
    }
    func list(_ v: NNStyleValue) -> [NNStyleValue] { v.list ?? [] }

    // `animate-in` + `duration-100`: the shorthand's vars come from the element's other classes
    let open = style("data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 duration-100", attrs: ["data-open": ""])
    check(list(open[.animationName]) == [.keyword("enter")] && list(open[.animationDuration]) == [.number(0.1)]
          && list(open[.animationTimingFunction]) == [.keyword("ease")] && list(open[.animationDelay]) == [.number(0)]
          && list(open[.animationIterationCount]) == [.number(1)] && list(open[.animationDirection]) == [.keyword("normal")]
          && list(open[.animationFillMode]) == [.keyword("none")], "animate-in duration-100: \(open[.animationName]) \(open[.animationDuration]) \(open[.animationTimingFunction])")
    check(open.animationVars["--tw-enter-opacity"] == "0" && open.animationVars["--tw-enter-scale"] == "0.95", "keyframe vars kept: \(open.animationVars)")
    // the keyframes read them (NNBoxAnimations substitutes the same way)
    let frame = table.keyframes["enter"]?.first
    let lookup: (String) -> String? = { open.animationVars[$0] ?? open.inheritedVars[$0] }
    let opacity = frame?.decls.first { $0.prop == .opacity }.flatMap { d -> String? in
        if case .template(let t) = d.value { return NNCSSText.substitute(t, lookup: lookup, initial: table.initialVars) }
        return nil
    }
    check(opacity == "0", "keyframe opacity var(--tw-enter-opacity,1) → \(opacity ?? "nil")")
    let transform = frame?.decls.first { $0.prop == .transform }.flatMap { d -> NNStyleValue? in
        if case .template(let t) = d.value { return NNCSSText.substitute(t, lookup: lookup, initial: table.initialVars).map { NNCSSText.value(.transform, $0, currentColor: .black) } }
        return nil
    }
    check(transform == .list([.list([.keyword("translate"), .number(0), .number(0)]), .list([.keyword("scale3d"), .number(0.95), .number(0.95), .number(0.95)])]),
          "keyframe transform with --tw-enter-scale: \(String(describing: transform))")
    // a later longhand overrides its part of the shorthand; the others keep theirs
    let forwards = style("data-open:animate-in fill-mode-forwards", attrs: ["data-open": ""])
    check(list(forwards[.animationFillMode]) == [.keyword("forwards")] && list(forwards[.animationDuration]) == [.number(0.15)],
          "fill-mode-forwards after animate-in: \(forwards[.animationFillMode]) \(forwards[.animationDuration])")
    let closed = style("data-open:animate-in data-closed:animate-out data-closed:fade-out-0 duration-200", attrs: ["data-closed": ""])
    check(list(closed[.animationName]) == [.keyword("exit")] && list(closed[.animationDuration]) == [.number(0.2)], "animate-out: \(closed[.animationName])")
    check(style("data-open:animate-in", attrs: ["data-open": "false"])[.animationName] == NNComputedStyle.initial[.animationName], "data-open=false")
    env.reduceMotion = true
    check(list(style("data-open:animate-in motion-reduce:animate-none", attrs: ["data-open": ""])[.animationName]) == [.keyword("none")], "motion-reduce:animate-none")
    env.reduceMotion = false
    check(style("data-open:animate-in").animationVars.isEmpty, "no animation: no vars kept")

    // custom properties inherit unless element-local: Base UI's positioner vars reach the popup
    let positioner = style("", vars: ["--transform-origin": "100% -4px", "--available-height": "639px", "--anchor-width": "112px"])
    let popup = style("origin-(--transform-origin) max-h-(--available-height) w-(--anchor-width)", parent: positioner)
    check(popup[.transformOrigin] == .list([.percent(100), .number(-4)]) && popup[.maxHeight] == .number(639) && popup[.width] == .number(112),
          "positioner vars on the popup: \(popup[.transformOrigin]) \(popup[.maxHeight]) \(popup[.width])")
    let topSide = style("origin-(--transform-origin)", parent: style("", vars: ["--transform-origin": "78.84375px calc(100% + 4px)"]))
    check(topSide[.transformOrigin] == .list([.number(78.84375), .list([.percent(100), .number(4)])]), "calc(100% + 4px) origin: \(topSide[.transformOrigin])")
    let fading = style("data-open:fade-in-0", attrs: ["data-open": ""])
    check(fading.inheritedVars["--tw-enter-opacity"] == nil && style("", parent: fading).animationVars.isEmpty, "element-local vars do not inherit")
    // invalid at computed-value time: unset (initial for these)
    let bare = style("origin-(--transform-origin) max-h-(--available-height)")
    check(bare[.transformOrigin] == NNComputedStyle.initial[.transformOrigin] && bare[.maxHeight] == .keyword("none"), "missing vars: \(bare[.transformOrigin]) \(bare[.maxHeight])")

    // the Drawer: vars Base UI sets inline, read through class vars and calc/clamp/max
    let ending = style("transition data-ending-style:duration-[calc(var(--drawer-swipe-strength)*400ms)]", attrs: ["data-ending-style": ""],
                       vars: ["--drawer-swipe-strength": "0.5"])
    check(ending[.transitionDuration] == .number(0.2), "swipe strength 0.5 × 400ms: \(ending[.transitionDuration])")
    let backdrop = style("opacity-[max(var(--drawer-overlay-min-opacity,0),calc(1-var(--drawer-swipe-progress)))]",
                         vars: ["--drawer-swipe-progress": "0.8", "--drawer-overlay-min-opacity": "0.5"])
    check(backdrop[.opacity] == .number(0.5), "max(0.5, 1 - 0.8): \(backdrop[.opacity])")
    check(style("opacity-[max(var(--drawer-overlay-min-opacity,0),calc(1-var(--drawer-swipe-progress)))]", vars: ["--drawer-swipe-progress": "0"])[.opacity] == .number(1),
          "max(0, 1 - 0)")
    let stack = style("[--stack-progress:clamp(0,var(--drawer-swipe-progress),1)] [--stack-scale:clamp(0,calc(1-(var(--nested-drawers)*0.05)+(0.05*var(--stack-progress))),1)] transform-[scale(var(--stack-scale))]",
                      vars: ["--nested-drawers": "1", "--drawer-swipe-progress": "0"])
    check(stack[.transform] == .list([.list([.keyword("scale"), .number(0.95), .number(0.95)])]), "stack scale with one nested drawer: \(stack[.transform])")
    let sheet = style("h-(--drawer-content-height) [--drawer-content-height:var(--drawer-height,auto)] data-snap-points:[--drawer-content-height:100dvh]")
    check(sheet[.height] == .keyword("auto"), "drawer height without --drawer-height: \(sheet[.height])")
    let snapping = style("h-(--drawer-content-height) [--drawer-content-height:var(--drawer-height,auto)] data-snap-points:[--drawer-content-height:100dvh]",
                         attrs: ["data-snap-points": ""])
    check(snapping[.height] == .number(874), "data-snap-points: 100dvh: \(snapping[.height])")
    let closedTransform = style("data-[swipe-direction=down]:[--closed-transform:translate3d(0,calc(100%+var(--drawer-inset,0px)+2px),0)] data-starting-style:transform-(--closed-transform)",
                                attrs: ["data-swipe-direction": "down", "data-starting-style": ""])
    check(closedTransform[.transform] == .list([.list([.keyword("translate"), .number(0), .list([.percent(100), .number(2)])])]),
          "--closed-transform keeps calc(100% + 2px) for the box size: \(closedTransform[.transform])")

    // the cart's content keeps its totals above the snap point: env() and Base UI's var, inherited from the popup
    env.safeArea = [62, 0, 34, 0]
    let content = "pb-[max(env(safe-area-inset-bottom),var(--drawer-snap-point-offset,0px))]"
    let snapped = style(content, parent: style("", vars: ["--drawer-snap-point-offset": "253.6px"]))
    check(snapped[.paddingBottom] == .number(253.6) && style(content)[.paddingBottom] == .number(34),
          "max(env(safe-area-inset-bottom), snap offset): \(snapped[.paddingBottom]) \(style(content)[.paddingBottom])")
    env.safeArea = [0, 0, 0, 0]

    // box shorthands with a var keep one value per side
    let padded = style("p-(--gap)_auto", vars: ["--gap": "8px"])
    check(padded[.paddingTop] == .number(8) && padded[.paddingBottom] == .number(8) && padded[.paddingRight] == .number(0) && padded[.paddingLeft] == .number(0),
          "padding: var(--gap) 0: \(padded[.paddingTop]) \(padded[.paddingRight])")
    // shorthand parsing: keywords go to the first longhand they fit, times are duration then delay
    let parsed = NNCSSText.animation("spin 1s linear infinite, pulse 2s cubic-bezier(0.4,0,0.6,1) 0.5s 3 alternate both")
    check(parsed?[.animationName] == .list([.keyword("spin"), .keyword("pulse")]) && parsed?[.animationDelay] == .list([.number(0), .number(0.5)])
          && parsed?[.animationIterationCount] == .list([.keyword("infinite"), .number(3)])
          && parsed?[.animationTimingFunction] == .list([.keyword("linear"), .list([.number(0.4), .number(0), .number(0.6), .number(1)])])
          && parsed?[.animationFillMode] == .list([.keyword("none"), .keyword("both")]), "animation shorthand list: \(String(describing: parsed))")
    check(NNCSSText.animation("enter 0.1s ease 0s 1 normal none")?[.animationName] == .list([.keyword("enter")]), "normal → direction, none → fill")
    let maxHeight = NNCSSText.plain(.maxHeight, NNCSSText.viewportUnits("calc(100dvh - 96px)", width: 402, height: 874))
    check(maxHeight == .number(778), "calc(100dvh - 6rem) on an 874 pt viewport: \(String(describing: maxHeight))")
    check(NNCSSText.substitute("var(--a)var(--b)", lookup: { ["--a": "0.15s", "--b": "ease"][$0] }, initial: [:]) == "0.15s ease", "substituted tokens do not merge")
    check(NNCSSText.substitute("scale(var(--x))", lookup: { _ in nil }, initial: [:]) == nil, "missing var without fallback: invalid")
    check(NNCSSText.substitute("var(--a, 3px)", lookup: { ["--a": "var(--missing)"][$0] }, initial: [:]) == "3px", "a var whose value is invalid takes the fallback")
    // shadcn's Dialog `max-w-[calc(100%-2rem)]`: box lengths keep the %/px sum for NNYoga (the containing block), from
    // the table's string and from a runtime template; other properties take the px part, plain values stay typed
    let sum = NNStyleValue.list([.percent(100), .number(-32)])
    check(NNStyleValue.parse("calc(100% + -32px)", for: .maxWidth) == sum, "table calc(100% + -32px) on max-width")
    // with rem (a table with runtime rem, an inline style): a runtime length, of the root's font size (NNEnvLength)
    check(NNStyleValue.parse("calc(100% - 2rem)", for: .marginLeft) == .keyword("calc(100% - 2rem)"), "table calc(100% - 2rem) on margin-left")
    check(NNEnvLength.evaluate("calc(100% - 2rem)", env: NNStyleEnv(dark: false, width: 402, height: 874), containers: nil, font: nil, percent: true)?.value == sum, "calc(100% - 2rem) at rem 16")
    check(NNStyleValue.parse("calc(50% + 0px)", for: .width) == .percent(50), "a sum without px is a percentage")
    check(NNStyleValue.parse("calc(100% + -32px)", for: .letterSpacing) == .keyword("calc(100% + -32px)"), "not a box length: kept as text")
    check(NNCSSText.plain(.maxWidth, "calc(100% - 32px)") == sum, "template sum on max-width: \(String(describing: NNCSSText.plain(.maxWidth, "calc(100% - 32px)")))")
    check(NNCSSText.plain(.columnGap, "calc(100% - 32px)") == .number(-32), "template sum elsewhere: its px part")
    // :root vars for inline styles (materials: `--normal-bg: var(--popover)`); keepUnknown leaves other vars to the resolver
    check(NNCSSText.substituteKnown("var(--a) var(--b, var(--a))", vars: ["--a": "1px"]) == "1px var(--b, 1px)", "substituteKnown")

    // animation-play-state (longhand, shorthand, runtime shorthand) and the easings beyond cubic-bezier (android-animations)
    check(style("paused")[.animationPlayState] == .list([.keyword("paused")]), "animation-play-state: \(style("paused")[.animationPlayState])")
    check(style("animate-spin-paused")[.animationPlayState] == .list([.keyword("paused")]) && style("")[.animationPlayState] == .list([.keyword("running")]),
          "the shorthand's play state: \(style("animate-spin-paused")[.animationPlayState])")
    check(NNCSSText.animation("spin 1s paused, pulse 2s")?[.animationPlayState] == .list([.keyword("paused"), .keyword("running")]),
          "runtime shorthand play state: \(String(describing: NNCSSText.animation("spin 1s paused, pulse 2s")))")
    let spring = NNTimingFunction(style("ease-spring")[.transitionTimingFunction])
    check(style("ease-spring")[.transitionTimingFunction] == .list([.keyword("linear"), .number(0), .number(0), .number(1.2), .number(0.6), .number(1), .number(1)])
          && abs(spring(0.3) - 0.6) < 1e-9 && abs(spring(0.8) - 1.1) < 1e-9 && spring(1) == 1,
          "linear(0, 1.2 60%, 1): \(style("ease-spring")[.transitionTimingFunction]) \(spring(0.3)) \(spring(0.8))")
    check(style("transition-spring")[.transitionTimingFunction] == .list([.keyword("linear"), .number(0), .number(0), .number(0.25), .number(0.5), .number(1), .number(1)]),
          "transition shorthand with linear(): \(style("transition-spring")[.transitionTimingFunction])")
    check(NNCSSText.plain(.transitionTimingFunction, "linear(0, .5 30% 40%, 1)")
          == .list([.keyword("linear"), .number(0), .number(0), .number(0.5), .number(0.3), .number(0.5), .number(0.4), .number(1), .number(1)]),
          "runtime linear() canonical: \(String(describing: NNCSSText.plain(.transitionTimingFunction, "linear(0, .5 30% 40%, 1)")))")
    let none = NNTimingFunction(style("steps-none")[.transitionTimingFunction])
    let both = NNTimingFunction(.list([.keyword("steps"), .number(3), .keyword("jump-both")]))
    let start = NNTimingFunction(.list([.keyword("steps"), .number(4), .keyword("start")]))
    check(none(0) == 0 && abs(none(0.5) - 2.0 / 3) < 1e-9 && none(0.99) == 1 && both(0) == 0.25 && both(0.99) == 0.75 && start(0) == 0.25 && start(1) == 1,
          "steps positions: \(none(0.5)) \(both(0)) \(both(0.99)) \(start(0))")
    return (checked, failures)
}

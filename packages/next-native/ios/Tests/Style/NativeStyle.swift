// `--native-*` custom properties (SPEC §10, Runtime/Style/NNNativeStyle.swift): cascade and inheritance, variants,
// inline values, and the material and presentation decisions with their reasons.

import Foundation

/// Returns (checks, failures).
func nativeStyleChecks() throws -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    func check(_ ok: Bool, _ what: @autoclosure () -> String) {
        checked += 1
        if !ok { failures.append("native: " + what()) }
    }
    let blur12: [String: Any] = ["$css": "blur(12px)"]
    let table = try NNStyleTable(json: JSONSerialization.data(withJSONObject: [
        "v": 1, "rem": 16, "inherited": ["color"], "vars": ["light": [:], "dark": [:]], "initial": [:], "fonts": [:],
        "tags": [:], "children": [:], "keyframes": [:], "unsupported": [:],
        "classes": [
            "sheet": [[1, "", ["--native-presentation": "sheet"]]],
            "md:popover": [[2, "w>=768", ["--native-presentation": "popover"]]],
            "glass": [[3, "", ["--native-material": "glass"]]],
            "clear": [[4, "", ["--native-material": "glass-clear"]]],
            "blur": [[5, "", ["--native-material": "blur"]]],
            "dark:none": [[6, "dark", ["--native-material": "none"]]],
            "backdrop": [[7, "", ["backdropFilter": blur12]]],
            "backdrop-mix": [[7, "", ["backdropFilter": ["$css": "blur(8px) brightness(0.5) saturate(1.5)"]]]],
            "backdrop-dim": [[7, "", ["backdropFilter": ["$css": "brightness(0.75)"]]]],
            "backdrop-sat": [[7, "", ["backdropFilter": ["$css": "saturate(2)"]]]],
            "bg-white/60": [[8, "", ["backgroundColor": "#ffffff99"]]],
            "bg-white": [[9, "", ["backgroundColor": "#ffffff"]]],
            "bg-white/90": [[9, "", ["backgroundColor": "#ffffffe6"]]],
            "scrim": [[10, "", ["position": "fixed", "top": 0, "right": 0, "bottom": 0, "left": 0]]],
            "rt:bg-black": [[11, "reduce-transparency", ["backgroundColor": "#000000"]]],
            "native-look-platform": [[12, "", ["--native-look": "platform"]]],
            "native-look-web": [[13, "", ["--native-look": "web"]]],
            "native-picker-wheels": [[14, "", ["--native-picker-style": "wheels"]]],
            "p-4": [[15, "", ["paddingLeft": 16, "paddingTop": 16, "backgroundColor": "#ffffff"]]],
        ],
    ]))
    let phone = NNStyleEnv(dark: false, width: 402, height: 874)
    var glassPhone = phone
    glassPhone.liquidGlass = true
    func style(_ cls: String, env: NNStyleEnv = glassPhone, parent: NNComputedStyle? = .initial, inline: [String: String] = [:]) -> NNComputedStyle {
        NNStyleResolver.compute(table.rules(tag: "div", className: cls), inlineNative: inline, table: table, env: env, parent: parent)
    }

    // cascade: variants per environment, presentation inherits, the material belongs to the element declaring it
    check(style("sheet md:popover").native["--native-presentation"] == "sheet", "md: variant off on a phone")
    var tablet = glassPhone
    tablet.width = 820
    let popover = style("sheet md:popover", env: tablet)
    check(popover.native["--native-presentation"] == "popover", "md: variant on at 820 pt")
    let parent = style("sheet glass backdrop bg-white/60")
    let child = style("", parent: parent)
    check(child.native["--native-presentation"] == "sheet" && child.native["--native-material"] == nil && child.material == .none,
          "presentation inherits, material does not: \(child.native)")
    check(style("", inline: ["--native-material": "blur"]).material.kind == .blur, "inline --native-material")
    // pull-to-refresh (SPEC §10.10): --native-refresh belongs to its element too (NNDocument.refreshOwner)
    let refreshing = style("sheet", inline: ["--native-refresh": "auto"])
    check(refreshing.native["--native-refresh"] == "auto" && style("", parent: refreshing).native["--native-refresh"] == nil,
          "--native-refresh does not inherit: \(style("", parent: refreshing).native)")

    // materials (SPEC §10.0, §10.2): no automatic glass; backdrop-filter is drawn as CSS, native materials are opt-in
    func material(_ cls: String, env: NNStyleEnv = glassPhone) -> NNMaterial { style(cls, env: env).material }
    let css = material("backdrop bg-white/60")
    check(css.kind == .backdrop && css.blurRadius == 12 && css.brightness == 1 && css.color == nil && css.reason == "backdrop-filter: blur(12px)",
          "backdrop-blur over a translucent background stays CSS (never glass): \(css)")
    check(material("backdrop").summary == "backdrop (backdrop-filter: blur(12px))", "without a background: \(material("backdrop").summary)")
    check(material("backdrop bg-white").kind == .backdrop, "under an opaque background (drawn, hidden by the background, as on the web)")
    check(material("backdrop bg-white/90").kind == .backdrop && material("backdrop bg-white/60 scrim").kind == .backdrop,
          "nearly opaque backgrounds and full-screen scrims are no special cases")
    check(material("bg-white/60") == .none, "no backdrop-filter, nothing declared: no material")
    check(material("glass").kind == .glass && material("glass").color == nil, "native-glass without a background: untinted glass")
    check(material("glass backdrop bg-white/60").kind == .glass && material("glass backdrop bg-white/60").color == NNColor(hex: "#ffffff99"),
          "native-glass is tinted by the background")
    check(material("clear backdrop bg-white/60").kind == .glassClear, "native-glass-clear")
    check(material("blur bg-white/60").summary == "blur (--native-material: blur)", "native-blur")
    let darkEnv = { var e = glassPhone; e.dark = true; return e }()
    check(material("glass backdrop bg-white/60 dark:none", env: darkEnv).summary == "backdrop (--native-material: none; backdrop-filter: blur(12px))",
          "dark: variant back to the CSS: \(material("glass backdrop bg-white/60 dark:none", env: darkEnv).summary)")
    check(material("dark:none", env: darkEnv).summary == "none (--native-material: none; backdrop-filter: nothing drawn)", "none without a backdrop filter")
    // juno-native-apis: before iOS 26 glass is the element's CSS (the web's look), not the system blur
    check(material("glass backdrop bg-white/60", env: phone).summary == "backdrop (--native-material: glass; Liquid Glass needs iOS 26; backdrop-filter: blur(12px))",
          "iOS < 26: glass falls back to the CSS backdrop-filter: \(material("glass backdrop bg-white/60", env: phone).summary)")
    check(material("clear bg-white/60", env: phone).kind == .none, "iOS < 26: glass without backdrop-filter is the CSS background")
    check(material("glass backdrop bg-white/60", env: { var e = phone; e.reduceTransparency = true; return e }()).kind == .backdrop,
          "iOS < 26 + Reduce Transparency: the CSS backdrop-filter, as Safari")
    check(material("backdrop bg-white/60", env: phone).kind == .backdrop, "backdrop-filter is the same before iOS 26")
    check(style("backdrop bg-white/60", inline: ["--native-material": "auto"]).material.summary
          == "backdrop (unknown --native-material: auto; backdrop-filter: blur(12px))", "auto is gone: unknown values keep the CSS")
    let mixed = material("backdrop-mix")
    check(mixed.kind == .backdrop && mixed.blurRadius == 8 && abs(mixed.brightness - 0.5) < 1e-9
          && mixed.reason == "backdrop-filter: blur(8px) brightness(0.5) saturate(1.5)", "blur, brightness and saturate drawn: \(mixed)")
    check(material("backdrop-dim").summary == "backdrop (backdrop-filter: brightness(0.75))", "brightness alone: \(material("backdrop-dim").summary)")
    check(material("backdrop-sat").summary == "backdrop (backdrop-filter: saturate(2))", material("backdrop-sat").summary)

    // Reduce Transparency: glass and the system blur become the background over the opaque material color (the
    // reduce-transparency atom lets CSS choose); CSS backdrop-filter is unchanged, as in Safari
    var reduced = glassPhone
    reduced.reduceTransparency = true
    let solid = material("glass backdrop bg-white/60", env: reduced)
    check(solid.kind == .solid && solid.color.map { $0.a == 1 && abs($0.r - (0.6 + 0.4 * 242 / 255)) < 1e-9 && abs($0.b - (0.6 + 0.4 * 247 / 255)) < 1e-9 } == true
          && solid.reason == "Reduce Transparency, instead of glass (--native-material: glass)", "solid fill: \(solid)")
    let custom = style("glass backdrop bg-white/60 rt:bg-black", env: reduced)
    check(custom[.backgroundColor] == .color(NNColor(hex: "#000000")!) && custom.material.kind == .solid && custom.material.color == NNColor(hex: "#000000"),
          "reduce-transparency atom: \(custom.material.summary)")
    check(material("backdrop bg-white/60", env: reduced).kind == .backdrop, "CSS backdrop-filter under Reduce Transparency")
    check(material("glass backdrop bg-white/60 dark:none", env: { var e = reduced; e.dark = true; return e }()).kind == .backdrop, "none stays CSS")
    check(table.rules(tag: "div", className: "rt:bg-black").dependency.contains(.accessibility), "reduce-transparency is an accessibility dependency")

    // presentations (SPEC §10.1)
    func present(_ declared: String?, _ overlay: NNPresentation.Overlay, regular: Bool = false) -> String {
        let d = NNPresentation.decide(declared, overlay: overlay, regularWidth: regular)
        return "\(d.presentation.rawValue) (\(d.reason))"
    }
    // web-faithful by default: the app's markup; a Drawer is a sheet; no touch opens a tooltip
    check(present(nil, .popover) == "inline (auto: popover, the app's markup)", present(nil, .popover))
    check(present("auto", .popover, regular: true) == "inline (auto: popover, the app's markup)", present("auto", .popover, regular: true))
    check(present(nil, .dialog) == "modal (auto: dialog, the app's markup over the screen)" && present(nil, .sheet) == "modal (auto: sheet, the app's markup over the screen)", "dialog, sheet")
    check(present(nil, .menu) == "inline (auto: menu, the app's markup)" && present(nil, .select) == "inline (auto: select, the app's markup)", "menu, select")
    check(present(nil, .drawer) == "sheet (auto: drawer)", present(nil, .drawer))
    check(present(nil, .tooltip) == "none (auto: tooltip, no touch opens it)" && present(nil, .tooltip, regular: true) == "callout (auto: tooltip on pointer hover)", present(nil, .tooltip))
    // `system`: the platform's presentations by size class (the former default)
    check(present("system", .popover) == "sheet (--native-presentation: system, compact width)" && present("system", .popover, regular: true) == "popover (--native-presentation: system, regular width)", present("system", .popover))
    check(present("system", .dialog) == "sheet (--native-presentation: system, dialog, compact width)" && present("system", .dialog, regular: true) == "modal (--native-presentation: system, dialog, regular width)",
          "system dialog: sheet on compact width, centered modal on regular width")
    check(present("system", .sheet) == "sheet (--native-presentation: system, sheet)", present("system", .sheet))
    check(present("system", .tooltip) == "callout (--native-presentation: system, tooltip on long-press)", present("system", .tooltip))
    check(present(popover.native["--native-presentation"], .dialog) == "popover (--native-presentation: popover)", "declared wins")
    check(present("drawer", .popover) == "inline (unknown --native-presentation: drawer; auto: popover, the app's markup)", present("drawer", .popover))
    let configured = NNPresentation.decide(nil, overlay: .popover, regularWidth: false, configured: "popover")
    check(configured.presentation == .popover && configured.reason == "config presentation.popover: popover", configured.reason)
    let system = NNPresentation.decide(nil, overlay: .sheet, regularWidth: false, configured: "system")
    check(system.presentation == .sheet && system.reason == "config presentation.dialog: system, sheet", system.reason)
    check(NNPresentation.decide("inline", overlay: .menu, regularWidth: false, configured: "system").presentation == .inline, "CSS beats config system")
    check(NNPresentation.decide("sheet", overlay: .popover, regularWidth: false, configured: "popover").presentation == .sheet, "CSS beats config")
    // --native-look (SPEC §10.12): inherited; only the controls with a platform equivalent on both platforms
    let plat = style("native-look-platform")
    check(NNNativeLook.isPlatform(style("", parent: plat)) && !NNNativeLook.isPlatform(style("")), "look inherits, web by default")
    check(!NNNativeLook.isPlatform(style("native-look-web", parent: plat)), "native-look-web on a subtree")
    check(NNNativeLook.pickerStyle(style("native-picker-wheels", parent: plat)) == "wheels" && NNNativeLook.pickerStyle(plat) == "compact", "picker style")
    func look(_ tag: String, _ props: NNObject, _ s: NNComputedStyle? = nil) -> String {
        let c = NNNativeLook.control(tag: tag, props: props, style: s ?? plat)
        return c.control?.rawValue ?? "web: \(c.reason)"
    }
    let one: NNObject = ["values": .array([.number(40)])]
    let two: NNObject = ["values": .array([.number(20), .number(80)])]
    let vertical: NNObject = ["values": .array([.number(1)]), "orientation": .string("vertical")]
    let looks = [
        look("button", ["role": .string("switch")]), look("button", ["role": .string("switch")], style("")),
        look("span", ["$nnSlider": .object(one)]), look("span", ["$nnSlider": .object(two)]), look("span", ["$nnSlider": .object(vertical)]),
        look("select", [:]), look("select", ["multiple": .bool(true)]),
        look("input", ["type": .string("checkbox")]), look("input", ["type": .string("checkbox"), "switch": .bool(true)]),
        look("input", ["type": .string("checkbox"), "role": .string("switch")]), look("input", ["type": .string("range")]),
        look("input", ["type": .string("date")]), look("input", ["type": .string("datetime-local")]), look("input", ["type": .string("month")]),
        look("input", ["type": .string("color")]), look("div", ["role": .string("radio")]),
    ]
    check(looks == ["switch", "web: ", "slider", "web: --native-look: platform; a range of two thumbs keeps the web look (platform sliders have one)",
                    "web: --native-look: platform; a vertical slider keeps the web look (no platform vertical slider)",
                    "field", "web: --native-look: platform; a multiple select keeps the web look",
                    "web: --native-look: platform; a checkbox keeps the web look", "field", "field", "field", "field", "field",
                    "web: --native-look: platform; month and week inputs keep the web look (no platform picker)", "web: ", "web: "],
          "native-look controls: \(looks)")
    var sw = style("native-look-platform p-4")
    NNNativeLook.adjust(&sw, control: .switch, size: CGSize(width: 51, height: 31))
    check(sw[.width] == .number(51) && sw[.height] == .number(31) && sw[.paddingLeft] == .number(0) && sw[.paddingTop] == .number(0)
          && sw[.backgroundColor] == .color(.clear) && sw[.flexShrink] == .number(0), "adjust: the switch's size, no own paint")
    var field = style("native-look-platform p-4")
    NNNativeLook.adjust(&field, control: .field, size: .zero, autoWidth: true)
    check(field[.width] == .keyword("auto") && field[.height] == .keyword("auto") && field[.paddingLeft] == .number(0), "adjust: a field sizes itself")
    var thumb = style("")
    NNNativeLook.adjustChild(&thumb)
    check(thumb[.opacity] == .number(0), "a platform control's children are not drawn")
    for overlay in [NNPresentation.Overlay.menu, .select] {
        for setting in ["menu", "system"] {
            check(NNPresentation.decide(setting, overlay: overlay, regularWidth: false).presentation == .inline, "ignore old \(setting) on \(overlay)")
            check(NNPresentation.decide(nil, overlay: overlay, regularWidth: true, configured: setting).presentation == .inline, "ignore old config on \(overlay)")
        }
    }
    // :not([attr]) in structural matches (shadcn's Base UI variants: `[data-checked]:not([data-checked="false"])`)
    let negated = try NNStyleTable(json: JSONSerialization.data(withJSONObject: [
        "v": 1, "rem": 16, "inherited": ["color"], "vars": ["light": [:], "dark": [:]], "initial": [:], "fonts": [:],
        "tags": [:], "children": [:], "keyframes": [:], "unsupported": [:],
        "classes": ["on": [[1, "", ["color": "#ff0000"], ["a": [["data-checked"], ["!data-checked", "=", "false"]]]]]],
    ]))
    func isOn(_ value: String?) -> Bool {
        let node = LabNode(["tag": "button", "cls": ["on"], "attrs": value.map { ["data-checked": $0] } ?? [String: String](),
                            "expected": [String: String](), "children": [[String: Any]]()])
        let s = NNStyleResolver.compute(negated.rules(tag: "button", className: "on"), table: negated, env: phone, node: node, parent: .initial)
        return s[.color] != NNComputedStyle.initial[.color]
    }
    check(isOn("") && isOn("true") && !isOn("false") && !isOn(nil), ":not([data-checked=false])")

    // haptics (SPEC §10.8): `--native-haptic` decides an activation's haptic, else the control's own; variants and
    // inheritance as any custom property (Android: StyleTests.kt, the same vectors)
    func haptic(_ declared: String?, _ automatic: NNHaptic? = nil) -> String {
        let d = NNHaptic.decide(declared, automatic: automatic)
        return "\(d.haptic?.rawValue ?? "nil") (\(d.reason))"
    }
    check(haptic(nil) == "nil ()" && haptic("auto") == "nil ()", "no haptic on a plain tap: \(haptic(nil))")
    check(haptic("light") == "light (--native-haptic: light)" && haptic(" success ") == "success (--native-haptic: success)", haptic(" success "))
    check(["medium", "heavy", "soft", "rigid", "selection", "warning", "error"].allSatisfy { NNHaptic.decide($0, automatic: nil).haptic?.rawValue == $0 }, "every CSS kind")
    check(haptic(nil, .toggleOn) == "toggle-on (automatic: toggle-on)" && haptic("none", .toggleOff) == "nil (--native-haptic: none)", "a switch's own, none turns it off")
    check(haptic("heavy", .toggleOn) == "heavy (--native-haptic: heavy)", "declared beats a switch's own")
    check(haptic("toggle-on") == "nil (unknown --native-haptic: toggle-on; )" && haptic("buzz", .toggleOff) == "toggle-off (unknown --native-haptic: buzz; automatic: toggle-off)",
          "only CSS kinds: \(haptic("buzz", .toggleOff))")
    let haptics = try NNStyleTable(json: JSONSerialization.data(withJSONObject: [
        "v": 1, "rem": 16, "inherited": ["color"], "vars": ["light": [:], "dark": [:]], "initial": [:], "fonts": [:],
        "tags": [:], "children": [:], "keyframes": [:], "unsupported": [:],
        "classes": ["native-haptic": [[1, "", ["--native-haptic": "light"]]],
                    "md:native-haptic-heavy": [[2, "w>=768", ["--native-haptic": "heavy"]]],
                    "data-[state=on]:native-haptic-success": [[3, "", ["--native-haptic": "success"], ["a": [["data-state", "=", "on"]]]]]],
    ]))
    func declared(_ cls: [String], _ attrs: [String: String] = [:], env: NNStyleEnv = phone, parent: NNComputedStyle = .initial) -> NNComputedStyle {
        let node = LabNode(["tag": "button", "cls": cls, "attrs": attrs, "expected": [String: String](), "children": [[String: Any]]()])
        return NNStyleResolver.compute(haptics.rules(tag: "button", className: cls.joined(separator: " ")), table: haptics, env: env, node: node, parent: parent)
    }
    let tapped = declared(["native-haptic", "md:native-haptic-heavy"])
    check(tapped.native["--native-haptic"] == "light" && declared(["native-haptic", "md:native-haptic-heavy"], env: NNStyleEnv(dark: false, width: 820, height: 1180)).native["--native-haptic"] == "heavy",
          "md: variant: \(String(describing: tapped.native["--native-haptic"]))")
    check(declared(["data-[state=on]:native-haptic-success"], ["data-state": "on"]).native["--native-haptic"] == "success"
          && declared(["data-[state=on]:native-haptic-success"], ["data-state": "off"]).native["--native-haptic"] == nil, "data-[state=on]: variant")
    check(declared([], parent: tapped).native["--native-haptic"] == "light", "inherits (a button's label span)")

    // env(safe-area-inset-*) inside calc()/max()/min() (the compiler's strings, src/compiler/styles/values.ts)
    let safe = try NNStyleTable(json: JSONSerialization.data(withJSONObject: [
        "v": 1, "rem": 16, "inherited": ["color"], "vars": ["light": [:], "dark": [:]], "initial": [:], "fonts": [:],
        "tags": [:], "children": [:], "keyframes": [:], "unsupported": [:],
        "classes": [
            "toast": [[1, "", ["bottom": "calc(68px + max(env(safe-area-inset-bottom), 12px))"]]],
            "pb": [[2, "", ["paddingBottom": "max(env(safe-area-inset-bottom), 12px)"]]],
            "pt": [[3, "", ["paddingTop": "env(safe-area-inset-top)", "marginTop": "-env(safe-area-inset-top)"]]],
            "h": [[4, "", ["height": "calc(100dvh + -env(safe-area-inset-top))"]]],
            "w": [[5, "", ["width": "calc(100% + -env(safe-area-inset-left))"]]],
            "inline": [[6, "", ["top": "calc(10px - min(env(safe-area-inset-top), 20px))"]]],
        ],
    ]))
    var notched = phone
    notched.safeArea = [62, 0, 34, 0]
    var flat = phone
    flat.safeArea = [20, 0, 0, 0]
    func safeStyle(_ cls: String, _ env: NNStyleEnv) -> NNComputedStyle {
        NNStyleResolver.compute(safe.rules(tag: "div", className: cls), table: safe, env: env, parent: .initial)
    }
    check(safeStyle("toast", notched)[.bottom] == .number(102) && safeStyle("toast", flat)[.bottom] == .number(80), "calc(68px + max(env(bottom), 12px))")
    check(safeStyle("pb", notched)[.paddingBottom] == .number(34) && safeStyle("pb", flat)[.paddingBottom] == .number(12), "max(env(bottom), 12px)")
    check(safeStyle("pt", notched)[.paddingTop] == .number(62) && safeStyle("pt", notched)[.marginTop] == .number(-62), "env() and -env()")
    check(safeStyle("h", notched)[.height] == .number(874 - 62), "calc(100dvh - env(top))")
    check(safeStyle("w", notched)[.width].number == nil, "a percentage with env() stays unresolved")
    check(safeStyle("inline", notched)[.top] == .number(-10) && safeStyle("inline", flat)[.top] == .number(-10), "calc(10px - min(env(top), 20px))")
    return (checked, failures)
}

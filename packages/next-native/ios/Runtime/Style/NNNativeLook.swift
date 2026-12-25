// `--native-look: web | platform` (SPEC §10.12): which look built-in controls and the
// UI libraries' controls take. `web` (the default) draws them as the web does: the app's CSS for styled components,
// the browser's look for built-in controls. `platform` turns ONLY the controls that have a clean equivalent on both
// iOS and Android into the platform's control; everything else keeps the web look. Inherited like every `--native-*`
// (set it on <html> for the whole app or on any subtree; `native-look-platform` / `native-look-web`, combinable with
// `ios:` / `android:`); browsers ignore it. Only the look changes: the element keeps its box in the page, its events,
// values, form entries and accessibility; the platform view draws over it and takes no touches (the element's own
// handlers and the native slider mechanics still decide every value), except the date pickers, whose views are the
// picker the user operates.
//
// Phase 1 (Kotlin twin: style/NNNativeLook.kt):
//   switch   a `role="switch"` element (Radix / Base UI / UI SDK Switch.Root, shadcn's Switch), and `<input
//            type=checkbox switch>` / `role=switch` (Forms/NNCheckControl): UISwitch / android.widget.Switch
//   slider   a single-thumb horizontal `$nnSlider` control (the Radix / Base UI / UI SDK slider shims) and
//            `<input type=range>` (Forms/NNDrawnControls): UISlider / SeekBar
//   select   `<select>` (Forms/NNSelectControl): the pop-up button
//   date     `<input type=date|time|datetime-local>` (Forms/NNDateControl): UIDatePicker, `--native-picker-style:
//            compact | inline | wheels`
// Foundation only (tested on macOS by Tests/Style).

import Foundation

public enum NNNativeLook {
    static let property = "--native-look"
    static let pickerStyleProperty = "--native-picker-style"

    /// A control whose box the platform control takes over (its size, its paint; its children are not drawn).
    public enum Control: String, Sendable {
        case `switch`, slider
        /// A form element that draws its own platform look (`<input type=checkbox switch>`, `<input type=range>`,
        /// `<select>`, date and time inputs): its CSS box paints nothing, its size is the platform control's.
        case field
    }

    /// The element asked for the platform look (its computed `--native-look`).
    static func isPlatform(_ s: NNComputedStyle?) -> Bool {
        guard let s, !s.native.isEmpty, let v = s.native[property] else { return false }
        return v.trimmingCharacters(in: .whitespaces) == "platform"
    }

    /// A widget changes event semantics. CSS is a one-minor fallback for old bundles.
    static func usesWidget(_ s: NNComputedStyle?) -> Bool {
        s?.native["data-native-control"].map { $0 == "platform" } ?? isPlatform(s)
    }

    /// `--native-picker-style` of a date control: compact (default) | inline | wheels.
    static func pickerStyle(_ s: NNComputedStyle?) -> String {
        switch (s?.native["data-native-picker-style"] ?? s?.native[pickerStyleProperty])?.trimmingCharacters(in: .whitespaces) {
        case "inline": return "inline"
        case "wheels": return "wheels"
        default: return "compact"
        }
    }

    /// The control an element (not a form element: those draw their own platform look) is drawn as, with the reason;
    /// nil when it keeps the web look (`reason` says why when it asked for the platform look).
    static func control(tag: String, props: NNObject, style s: NNComputedStyle) -> (control: Control?, reason: String) {
        let widget = tag == "select" || (tag == "input" && ["date", "time", "datetime-local"].contains(props["type"]?.string?.lowercased() ?? ""))
        guard widget ? usesWidget(s) : isPlatform(s) else { return (nil, "") }
        if let o = props["$nnSlider"]?.object {
            if o["orientation"]?.string == "vertical" { return (nil, "\(property): platform; a vertical slider keeps the web look (no platform vertical slider)") }
            if (o["values"]?.array?.count ?? 1) > 1 { return (nil, "\(property): platform; a range of two thumbs keeps the web look (platform sliders have one)") }
            return (.slider, "\(property): platform")
        }
        if props["role"]?.string == "switch", tag != "input" { return (.switch, "\(property): platform") }
        switch tag {
        case "select":
            if let m = props["multiple"], m != .null, m != .undefined, m.bool != false { return (nil, "\(property): platform; a multiple select keeps the web look") }
            return (.field, "\(property): platform")
        case "input":
            switch (props["type"]?.string ?? "text").lowercased() {
            case "range": return (.field, "\(property): platform")
            case "date", "time", "datetime-local": return (.field, "\(property): platform")
            case "month", "week": return (nil, "\(property): platform; month and week inputs keep the web look (no platform picker)")
            case "checkbox":
                let sw = props["switch"].map { $0 != .null && $0 != .undefined && $0.bool != false } == true || props["role"]?.string == "switch"
                return sw ? (.field, "\(property): platform") : (nil, "\(property): platform; a checkbox keeps the web look")
            default: return (nil, "")
            }
        default: return (nil, "")
        }
    }

    /// The platform control replaces the element's look: the platform's size (`size`; a slider keeps its CSS width),
    /// none of its own paint (background, border, shadow, padding). Its outline (a focus ring) and margins stay.
    /// `autoWidth`: a field whose width is the control's too (a switch input).
    static func adjust(_ s: inout NNComputedStyle, control: Control, size: CGSize, autoWidth: Bool = false) {
        if control == .field { // its size: the control's (sizeThatFits); a switch's width too, the others keep the CSS width
            if s[.appearance].keyword == "none" { s[.appearance] = .keyword("auto") }
            if autoWidth { s[.width] = .keyword("auto"); s[.minWidth] = .number(0); s[.maxWidth] = .keyword("none") }
            s[.height] = .keyword("auto")
            s[.minHeight] = .number(0)
            s[.maxHeight] = .keyword("none")
        } else if control == .switch {
            s[.width] = .number(Double(size.width))
            s[.minWidth] = .number(0)
            s[.maxWidth] = .keyword("none")
            s[.flexShrink] = .number(0)
        }
        if control != .field {
            s[.height] = .number(Double(size.height))
            s[.minHeight] = .number(0)
            s[.maxHeight] = .keyword("none")
        }
        s[.boxSizing] = .keyword("border-box")
        for p: NNProp in [.paddingTop, .paddingRight, .paddingBottom, .paddingLeft, .borderTopWidth, .borderRightWidth,
                          .borderBottomWidth, .borderLeftWidth] { s[p] = .number(0) }
        s[.backgroundColor] = .color(.clear)
        s[.backgroundImage] = .keyword("none")
        s[.boxShadow] = .list([])
        s[.aspectRatio] = NNProp.initial[NNProp.aspectRatio.rawValue]
    }

    /// A child of such a control: kept in the page (its accessibility, a thumb's role and value) but not drawn.
    static func adjustChild(_ s: inout NNComputedStyle) {
        s[.opacity] = .number(0)
    }
}

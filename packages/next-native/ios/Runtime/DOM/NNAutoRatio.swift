import Foundation

/// `aspect-ratio: auto <ratio>` (CSS Sizing 4 §5.1; the converter's and NNCSSText's `[auto, r]`), which no layout site
/// reads: the style pass resolves it per element (NNDocument.resolveStylesIn, beside imageFallbackStyle) into what layout
/// already handles. A replaced element whose natural ratio is known (a loaded `<img>`, a `<video>`'s frames or poster,
/// an outer `<svg>` with a viewBox or both sizes) takes that ratio: `auto`, re-resolved when a picture's natural size
/// arrives (`NNElement.autoRatio`); until then, and on every other element, the given ratio, which then applies to the
/// content box whatever `box-sizing` says (plain `<ratio>`: the box-sizing box). Under `border-box` with padding or border
/// that differs: the element is laid out as `content-box` with its px and percentage sizes made content-box ones
/// (`calc(% - edges)`; a percentage padding is of the width, so a vertical one keeps the border box under a definite
/// height), which every ratio site already handles (Tailwind preflight: `aspect-[auto_16/9] p-4`).
/// Only layout reads the resolved style (`NNElement.style`): children inherit, transitions compare and getComputedStyle
/// answers the cascade's (`NNElement.cascadeStyle`: `auto <ratio>`, the author's box-sizing and sizes); an animated
/// box's values are resolved again over the cascade's (NNLayoutAnimations.layoutStyle).
/// A page without the form pays one enum test per styled element. Android: NNAutoRatio.kt.
enum NNAutoRatio {
    /// How an element's style resolves: its ratio, a known natural ratio, the main axis of its flex container.
    struct Layout: Equatable { var ratio: Double; var natural: Bool; var flexRow: Bool? }

    static func resolve(_ s: inout NNComputedStyle, _ l: Layout) { resolve(&s, ratio: l.ratio, natural: l.natural) { l.flexRow } }

    /// The ratio of an `auto <ratio>` value, nil for any other.
    static func ratio(_ v: NNStyleValue) -> Double? {
        guard case .list(let l) = v, l.count == 2, l[0] == .keyword("auto") else { return nil }
        return l[1].number
    }

    /// `natural`: a replaced element whose natural ratio is known; `flexRow`: the main axis of the flex container the
    /// element is an item of is horizontal (nil: no flex item), for its flex-basis.
    static func resolve(_ s: inout NNComputedStyle, ratio r: Double, natural: Bool, flexRow: () -> Bool?) {
        guard !natural else { s[.aspectRatio] = .keyword("auto"); return }
        s[.aspectRatio] = .number(r)
        guard s[.boxSizing].keyword != "content-box" else { return }
        // the edges of each axis: px, and percentages (of the containing block's width, as a width's percentages)
        func edges(_ props: [NNProp]) -> (px: Double, pct: Double)? {
            var e = (px: 0.0, pct: 0.0)
            for p in props {
                switch s[p] {
                case .number(let n): e.px += n
                case .percent(let n): e.pct += n
                default: return nil
                }
            }
            return e
        }
        guard let x = edges([.paddingLeft, .paddingRight, .borderLeftWidth, .borderRightWidth]),
              let y = edges([.paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth]), x != (0, 0) || y != (0, 0) else { return }
        let row = s[.flexBasis] == .keyword("auto") ? nil : flexRow() // a flex item's basis: on its main axis
        // a vertical percentage padding is of the width: a definite height cannot be made a content-box one (the border box
        // keeps the ratio then)
        let definite = { (v: NNStyleValue) -> Bool in if case .number(let n) = v { return n != 0 }; if case .percent(let p) = v { return p != 0 }; return v.list != nil }
        if y.pct != 0, ([NNProp.height, .minHeight, .maxHeight] + (row == false ? [.flexBasis] : [])).contains(where: { definite(s[$0]) }) { return }
        // a size less the axis' edges: `calc(% - edges)` with a percentage in either (a 0 or 0 % size stays: the border box
        // is never smaller than its edges)
        func inner(_ v: NNStyleValue, _ e: (px: Double, pct: Double)) -> NNStyleValue {
            switch v {
            case .number(let n): return e.pct == 0 ? .number(max(0, n - e.px)) : n == 0 ? v : .list([.percent(-e.pct), .number(n - e.px)])
            case .percent(let p): return p == 0 || e == (0, 0) ? v : .list([.percent(p - e.pct), .number(-e.px)])
            case .list(let l) where l.count == 2: // calc(% + px)
                guard case .percent(let a) = l[0], let b = l[1].number else { return v }
                return .list([.percent(a - e.pct), .number(b - e.px)])
            default: return v // auto, none, stretch, fit-content…
            }
        }
        s[.boxSizing] = .keyword("content-box")
        for p in [NNProp.width, .minWidth, .maxWidth] { s[p] = inner(s[p], x) }
        for p in [NNProp.height, .minHeight, .maxHeight] { s[p] = inner(s[p], y) }
        if let row { s[.flexBasis] = inner(s[.flexBasis], row ? x : y) }
    }
}

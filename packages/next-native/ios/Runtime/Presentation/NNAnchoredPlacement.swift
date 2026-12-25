// Where an inline Popover, Menu, Select or Tooltip Positioner goes (NNOverlays, `--native-presentation: inline`):
// Floating UI's computePosition with the middleware Base UI's useAnchorPositioning sets up, in the coordinates of the
// page's fixed layer (the viewport): offset (sideOffset, alignOffset), shift along the alignment axis, flip to the
// opposite side (or alignment) when the popup does not fit, size (the available width and height), and Base UI's
// transform origin (the anchor-facing edge, at the anchor's center or the aligned edge). The result is what Base UI
// puts in the positioner's inline style: its position and the CSS vars shadcn's classes read
// (`origin-(--transform-origin)`, `w-(--anchor-width)`, `max-h-(--available-height)`).

import CoreGraphics
import Foundation

struct NNAnchoredPlacement: Equatable {
    /// Top-left corner in the fixed layer.
    var origin: CGPoint
    /// The side the popup is on after flipping: top, right, bottom or left.
    var side: String
    var align: String
    var vars: [String: String]

    /// Base UI's default collision padding (Radix's Popper default is 0, its Select's 10: the Radix shim's positioner passes `collisionPadding`).
    static let padding: CGFloat = 5

    /// Before the first placement: out of the page's flow, at the viewport's corner (Floating UI starts `fixed` at 0,0).
    static let unplaced = [NNDecl(prop: .position, value: .keyword("fixed")), NNDecl(prop: .top, value: .number(0)),
                           NNDecl(prop: .left, value: .number(0))]

    /// The positioner's inline declarations.
    var decls: [NNDecl] {
        [NNDecl(prop: .position, value: .keyword("fixed")), NNDecl(prop: .left, value: .number(Double(origin.x))),
         NNDecl(prop: .top, value: .number(Double(origin.y))), NNDecl(prop: .right, value: .keyword("auto")),
         NNDecl(prop: .bottom, value: .keyword("auto"))]
    }

    /// Base UI's `inline-start`/`inline-end` are left/right (left-to-right).
    static func physical(_ side: String) -> String {
        side == "inline-start" ? "left" : side == "inline-end" ? "right" : side
    }

    /// The side as Base UI reports it in `data-side`: logical when it was asked for logically.
    func logicalSide(_ requested: String) -> String {
        guard requested.hasPrefix("inline-") else { return side }
        return side == "left" ? "inline-start" : side == "right" ? "inline-end" : side
    }

    static func compute(anchor a: CGRect, floating f: CGSize, viewport v: CGSize, side requested: String, align: String,
                        sideOffset: CGFloat, alignOffset: CGFloat, collisionPadding: CGFloat = padding) -> NNAnchoredPlacement {
        let p = max(collisionPadding, 0)
        let wanted = physical(requested)
        let vertical = wanted == "top" || wanted == "bottom"

        /// Coordinates for a side and alignment, after offset and shift; the shift along the alignment axis.
        func coords(_ side: String, _ align: String) -> (CGPoint, shift: CGFloat) {
            var x = a.midX - f.width / 2, y = a.midY - f.height / 2
            switch side {
            case "top": y = a.minY - f.height - sideOffset
            case "bottom": y = a.maxY + sideOffset
            case "left": x = a.minX - f.width - sideOffset
            default: x = a.maxX + sideOffset
            }
            let cross = align == "end" ? -alignOffset : alignOffset
            let isVertical = side == "top" || side == "bottom"
            if isVertical {
                if align == "start" { x = a.minX } else if align == "end" { x = a.maxX - f.width }
                x += cross
                let shifted = min(max(x, p), max(p, v.width - p - f.width))
                return (CGPoint(x: shifted, y: y), shifted - x)
            }
            if align == "start" { y = a.minY } else if align == "end" { y = a.maxY - f.height }
            y += cross
            let shifted = min(max(y, p), max(p, v.height - p - f.height))
            return (CGPoint(x: x, y: shifted), shifted - y)
        }
        /// How far the popup crosses the viewport's padded edge on its side's axis (flip's padding adds 1 pt of bias,
        /// and one more on the side opposite the requested one: Base UI keeps a popup on its side when in doubt).
        func overflow(_ side: String, _ origin: CGPoint) -> CGFloat {
            let bias: CGFloat = 1
            switch side {
            case "top": return (p + bias + (wanted == "bottom" ? bias : 0)) - origin.y
            case "bottom": return origin.y + f.height - (v.height - p - bias - (wanted == "top" ? bias : 0))
            case "left": return (p + bias + (wanted == "right" ? bias : 0)) - origin.x
            default: return origin.x + f.width - (v.width - p - bias - (wanted == "left" ? bias : 0))
            }
        }
        let opposite = ["top": "bottom", "bottom": "top", "left": "right", "right": "left"][wanted] ?? "bottom"
        var side = wanted
        var (origin, shift) = coords(side, align)
        let mainOverflow = overflow(side, origin)
        if mainOverflow > 0 {
            let (o2, s2) = coords(opposite, align)
            let other = overflow(opposite, o2)
            if other <= 0 || other < mainOverflow { side = opposite; origin = o2; shift = s2 }
        }
        // an aligned popup that does not fit along its edge takes the other alignment
        var alignment = align
        if align != "center", abs(shift) > 0.5 {
            let flipped = align == "start" ? "end" : "start"
            let (o3, s3) = coords(side, flipped)
            if abs(s3) < abs(shift) { alignment = flipped; origin = o3; shift = s3 }
        }

        // size(): the room between the anchor-facing edge and the viewport's padded edge
        let availableWidth, availableHeight: CGFloat
        if vertical {
            availableWidth = v.width - 2 * p
            availableHeight = side == "bottom" ? v.height - p - origin.y : origin.y + f.height - p
        } else {
            availableHeight = v.height - 2 * p
            availableWidth = side == "right" ? v.width - p - origin.x : origin.x + f.width - p
        }
        // Base UI's transformOrigin middleware (without an arrow element: a zero-size one at the anchor's center)
        let sideIsVertical = side == "top" || side == "bottom"
        let crossOrigin: String
        if alignment != "center" && abs(shift) <= 1 {
            crossOrigin = alignment == "start" ? "0%" : "100%"
        } else {
            let c = sideIsVertical ? min(max(a.midX - origin.x, 0), f.width) : min(max(a.midY - origin.y, 0), f.height)
            crossOrigin = "\(fmt(c))px"
        }
        let sideOrigin = side == "top" || side == "left" ? "calc(100% + \(fmt(sideOffset))px)" : "\(fmt(-sideOffset))px"
        let vars = [
            "--transform-origin": sideIsVertical ? "\(crossOrigin) \(sideOrigin)" : "\(sideOrigin) \(crossOrigin)",
            "--anchor-width": "\(fmt(a.width))px", "--anchor-height": "\(fmt(a.height))px",
            "--available-width": "\(fmt(max(availableWidth, 0)))px", "--available-height": "\(fmt(max(availableHeight, 0)))px",
        ]
        return NNAnchoredPlacement(origin: CGPoint(x: (origin.x * 2).rounded() / 2, y: (origin.y * 2).rounded() / 2),
                                   side: side, align: alignment, vars: vars)
    }

    /// Floating UI's arrow middleware: the arrow's offset along the popup's edge (x on a top / bottom side, y on a left /
    /// right one), pointing at the anchor's centre and kept `padding` inside the popup (`length`: the arrow's unrotated
    /// width, or height on a left / right side); `centered` false when the popup's edge cannot reach the anchor's centre
    /// (Radix hides the arrow then, Base UI marks it `data-uncentered`).
    static func arrow(anchor a: CGRect, origin: CGPoint, floating f: CGSize, side: String, length: CGFloat,
                      padding: CGFloat) -> (offset: CGFloat, centered: Bool) {
        let vertical = side == "top" || side == "bottom"
        let client = vertical ? f.width : f.height
        let startDiff = vertical ? origin.x - a.minX : origin.y - a.minY
        let endDiff = vertical ? a.maxX - origin.x - f.width : a.maxY - origin.y - f.height
        let pad = min(max(padding, 0), client / 2 - length / 2 - 1)
        let center = client / 2 - length / 2 + endDiff / 2 - startDiff / 2
        let offset = max(pad, min(center, client - length - pad))
        return (offset, abs(center - offset) < 0.01)
    }

    /// Radix's PopperArrow: the arrow at the popup's edge facing the anchor, rotated to point at it (its triangle points
    /// down), `offset` along that edge; hidden when it cannot point at the anchor's centre. Base UI's: `position:
    /// absolute` at the offset, the app's CSS (`data-[side=…]`) does the rest.
    static func arrowStyle(side: String, offset: CGFloat, centered: Bool, radix: Bool) -> NNOrderedMap<Any> {
        let vertical = side == "top" || side == "bottom"
        var style: NNOrderedMap<Any> = ["position": "absolute", vertical ? "left" : "top": Double(offset)]
        guard radix else { return style }
        style[["top": "bottom", "bottom": "top", "left": "right", "right": "left"][side] ?? "top"] = 0.0
        switch side {
        case "top": style["transform"] = "translateY(100%)"
        case "right": style["transformOrigin"] = "0 0"; style["transform"] = "translateY(50%) rotate(90deg) translateX(-50%)"
        case "left": style["transformOrigin"] = "100% 0"; style["transform"] = "translateY(50%) rotate(-90deg) translateX(50%)"
        default: style["transformOrigin"] = "center 0"; style["transform"] = "rotate(180deg)"
        }
        if !centered { style["visibility"] = "hidden" }
        return style
    }

    private static func fmt(_ v: CGFloat) -> String {
        let r = (Double(v) * 1000).rounded() / 1000
        return r == r.rounded() ? String(Int(r)) : String(r)
    }
}

/// Where an inline Drawer with snap points rests (NNOverlays.placeSnapPoint), as Base UI's useDrawerSnapPoints
/// computes it: a snap point is a fraction (0–1) of the viewport's height, px (numbers above 1, "px") or "rem" (root
/// font size 16), clamped to the popup's and the viewport's heights; the popup is moved down by its height minus that
/// (`--drawer-snap-point-offset`). nil: not a snap point.
enum NNDrawerSnap {
    static func height(_ point: String, viewport: CGFloat) -> CGFloat? {
        let t = point.trimmingCharacters(in: .whitespaces)
        if t.hasSuffix("px") { return Double(t.dropLast(2)).map { CGFloat($0) } }
        if t.hasSuffix("rem") { return Double(t.dropLast(3)).map { CGFloat($0) * 16 } }
        guard let v = Double(t), v.isFinite else { return nil }
        return v <= 1 ? CGFloat(min(max(v, 0), 1)) * viewport : CGFloat(v)
    }

    static func offset(_ point: String, viewport: CGFloat, popupHeight: CGFloat) -> CGFloat {
        let snap = min(max(height(point, viewport: viewport) ?? 0, 0), min(popupHeight, viewport))
        return max(0, popupHeight - snap)
    }
}

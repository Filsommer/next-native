// Inline popup placement (Runtime/Presentation/NNAnchoredPlacement.swift) against what Chrome 123 + Base UI 1.8 do at
// the iPhone 17 Pro viewport (402×874) for the shop's overlays: the positioner's
// position and Base UI's CSS vars.

import CoreGraphics
import Foundation

/// Returns (checks, failures).
func anchoredPlacementChecks() -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    func check(_ ok: Bool, _ what: @autoclosure () -> String) {
        checked += 1
        if !ok { failures.append("placement: " + what()) }
    }
    let viewport = CGSize(width: 402, height: 874)

    // the reviews' sort menu: align end, 4 pt below its 112×28 trigger (Chrome: translate(210px, 230px),
    // --transform-origin: 100% -4px, --available-height: 639px, --available-width: 392px)
    let menu = NNAnchoredPlacement.compute(anchor: CGRect(x: 274, y: 198, width: 112, height: 28), floating: CGSize(width: 176, height: 144),
                                           viewport: viewport, side: "bottom", align: "end", sideOffset: 4, alignOffset: 0)
    check(menu.origin == CGPoint(x: 210, y: 230) && menu.side == "bottom", "sort menu at \(menu.origin) \(menu.side)")
    check(menu.vars["--transform-origin"] == "100% -4px" && menu.vars["--available-height"] == "639px"
          && menu.vars["--available-width"] == "392px" && menu.vars["--anchor-width"] == "112px", "sort menu vars \(menu.vars)")

    // the cart's shipping popover: side top, centered on a 14 pt icon near the left edge, shifted to the collision
    // padding (Chrome: translate(5px, 647px), --transform-origin: 78.84375px calc(100% + 4px), --available-height: 744px)
    let popover = NNAnchoredPlacement.compute(anchor: CGRect(x: 76.84375, y: 753, width: 14, height: 14), floating: CGSize(width: 256, height: 102),
                                              viewport: viewport, side: "top", align: "center", sideOffset: 4, alignOffset: 0)
    check(popover.origin == CGPoint(x: 5, y: 647) && popover.side == "top", "shipping popover at \(popover.origin) \(popover.side)")
    check(popover.vars["--transform-origin"] == "78.844px calc(100% + 4px)" && popover.vars["--available-height"] == "744px",
          "shipping popover vars \(popover.vars)")

    // the product's size select near the bottom: no room below, flips to the top (Chrome: translate(16px, 568px),
    // --transform-origin: 185px calc(100% + 4px))
    let select = NNAnchoredPlacement.compute(anchor: CGRect(x: 16, y: 712, width: 370, height: 32), floating: CGSize(width: 370, height: 140),
                                             viewport: viewport, side: "bottom", align: "center", sideOffset: 4, alignOffset: 0)
    check(select.origin == CGPoint(x: 16, y: 568) && select.side == "top" && select.logicalSide("bottom") == "top", "size select flips: \(select.origin) \(select.side)")
    check(select.vars["--transform-origin"] == "185px calc(100% + 4px)", "size select origin \(select.vars)")

    // a popup that fits nowhere keeps the side with less overflow; logical sides report back as logical
    let tall = NNAnchoredPlacement.compute(anchor: CGRect(x: 100, y: 300, width: 80, height: 30), floating: CGSize(width: 200, height: 700),
                                           viewport: viewport, side: "bottom", align: "start", sideOffset: 0, alignOffset: 0)
    check(tall.side == "top" || tall.side == "bottom", "tall popup keeps a vertical side: \(tall.side)")
    let start = NNAnchoredPlacement.compute(anchor: CGRect(x: 300, y: 300, width: 80, height: 30), floating: CGSize(width: 120, height: 80),
                                            viewport: viewport, side: "inline-end", align: "center", sideOffset: 8, alignOffset: 0)
    check(start.side == "left" && start.logicalSide("inline-end") == "inline-start" && start.origin.x == 300 - 8 - 120,
          "inline-end without room flips to inline-start: \(start.side) \(start.origin)")
    check(start.vars["--transform-origin"] == "calc(100% + 8px) 40px", "horizontal origin \(start.vars)")

    // ipad-corpus-images: shadcn-v4's mobile nav, a Radix Popover (collisionPadding 0) `align="start" alignOffset={-16}
    // sideOffset={14}` under its 262 × 32 trigger at (24, 12), `w-(--radix-popper-available-width)`: Chrome 157 at 402 × 778
    // puts the wrapper at (0, 58), 402 × 720 (--radix-popper-available-width 402px); Base UI's 5 gave (5, 58), 392 wide
    let nav = NNAnchoredPlacement.compute(anchor: CGRect(x: 24, y: 12, width: 262, height: 32), floating: CGSize(width: 402, height: 720),
                                          viewport: CGSize(width: 402, height: 778), side: "bottom", align: "start", sideOffset: 14, alignOffset: -16,
                                          collisionPadding: 0)
    check(nav.origin == CGPoint(x: 0, y: 58) && nav.vars["--available-width"] == "402px" && nav.vars["--available-height"] == "720px",
          "Radix mobile nav (collision padding 0) at \(nav.origin) \(nav.vars) (Chrome (0, 58), 402px, 720px)")
    let navBase = NNAnchoredPlacement.compute(anchor: CGRect(x: 24, y: 12, width: 262, height: 32), floating: CGSize(width: 392, height: 715),
                                              viewport: CGSize(width: 402, height: 778), side: "bottom", align: "start", sideOffset: 14, alignOffset: -16)
    check(navBase.origin == CGPoint(x: 5, y: 58) && navBase.vars["--available-width"] == "392px", "Base UI's default padding 5: \(navBase.origin) \(navBase.vars)")

    // ipad-corpus-images skeptic: a Radix Select (position="popper", collisionPadding CONTENT_MARGIN 10) under a trigger
    // ending at y 436 in an 874-tall view: Chrome's --radix-select-content-available-height 874 - 10 - 436 = 428 (Popper's 0
    // gave 438, Base UI's 5 433); a 300-wide list start-aligned at x 380 of 402 shifts to 402 - 10 - 300 = 92 (0 gave 102)
    let sel = NNAnchoredPlacement.compute(anchor: CGRect(x: 380, y: 400, width: 20, height: 36), floating: CGSize(width: 300, height: 200),
                                          viewport: CGSize(width: 402, height: 874), side: "bottom", align: "start", sideOffset: 0, alignOffset: 0,
                                          collisionPadding: 10)
    check(sel.origin == CGPoint(x: 92, y: 436) && sel.vars["--available-height"] == "428px" && sel.vars["--available-width"] == "382px",
          "Radix Select (collision padding 10) at \(sel.origin) \(sel.vars) (Chrome (92, 436), 428px, 382px)")

    // the shop's cart drawer (snap points 0.6 and 1, h-[100dvh] max-h-[calc(100dvh-6rem)]): Chrome at 402 × 874 rests it
    // at translateY 253.6 (0.6 × 874 = 524.4 shown of 778); the native viewport is the safe area (778: 466.8 of 682)
    check(abs(NNDrawerSnap.offset("0.6", viewport: 874, popupHeight: 778) - 253.6) < 0.01, "0.6 of 874 in a 778 popup")
    check(abs(NNDrawerSnap.offset("0.6", viewport: 778, popupHeight: 682) - 215.2) < 0.01, "0.6 of 778 in a 682 popup")
    check(NNDrawerSnap.offset("1", viewport: 778, popupHeight: 682) == 0, "full height: clamped to the popup")
    check(NNDrawerSnap.offset("200px", viewport: 778, popupHeight: 682) == 482 && NNDrawerSnap.offset("10rem", viewport: 778, popupHeight: 682) == 522
          && NNDrawerSnap.offset("300", viewport: 778, popupHeight: 682) == 382, "px, rem and numbers above 1")
    return (checked, failures)
}

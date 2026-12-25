// CSS grid through the shared C++ module (Vendor/yoga/yoga/nngrid: a port of Taffy's grid algorithm), the default grid
// engine since (with its measurement cache and compute-once's per-pass packing and
// scratch arena); the old engine's fallback switch went. Grids with subgrids
// (Taffy has none) keep NNGridLayout. The twin of android dom/NNGridCpp.kt: the same packing (nn_grid.h), the same
// measurements.
//
// The container goes in as its content box; items are measured through their Yoga roots, as NNGridLayout does:
// a known width lays the root out at that width, min-content is NNIntrinsic's, max-content Yoga's unconstrained
// layout, a definite available width fits the content (min(max-content, max(min-content, available))).

import UIKit
import yoga

enum NNGridEngine {
    /// The C++ engine's measurement cache (nn_grid_cache.cpp): `NN_GRID_CACHE` or
    /// `-NNGridCache`: `0` off, `direct` on + the item layouts done in C++ (diagnostic), else on.
    private static let cacheMode: Int32 = {
        switch ProcessInfo.processInfo.environment["NN_GRID_CACHE"] ?? UserDefaults.standard.string(forKey: "NNGridCache") {
        case "0": return 0
        case "direct": return 2
        default: return 1
        }
    }()
    /// Compute once per page layout (nn_grid_once.cpp): `NN_GRID_ONCE` or
    /// `-NNGridOnce`: on by default (the per-pass packing + the scratch arena); `0` off; `memo` or `arena` alone
    /// (diagnostic).
    private static let onceMode: Int32 = {
        switch ProcessInfo.processInfo.environment["NN_GRID_ONCE"] ?? UserDefaults.standard.string(forKey: "NNGridOnce") {
        case "0": return 0
        case "memo": return 1
        case "arena": return 2
        default: return 3
        }
    }()
    /// The pass's memo is on (NNGridEngine.pass, NNGridCpp's grid key).
    static let once = onceMode & 1 != 0
    /// The C++ engine's modes, set before its first grid.
    private static let modes: Void = {
        nn_grid_cache_set_mode(cacheMode)
        nn_grid_once_set_mode(onceMode)
    }()

    /// One layout pass of a page (a Yoga layout and the application of its frames): the compute-once arm's scope.
    @inline(__always) static func pass<T>(_ body: () -> T) -> T {
        guard once else { return body() }
        _ = modes
        nn_grid_pass_begin()
        defer { nn_grid_pass_end() }
        return body()
    }

    /// Whether the C++ engine lays out this grid: no subgrid (columns or rows) on either side.
    static func usesCpp(_ s: NNComputedStyle, items: [NNBox], subgrid: NNSubgridTracks?) -> Bool {
        _ = modes
        guard !NNGridLayout.isAnySubgrid(s) else { return false }
        return !items.contains { $0.kind == .grid && $0.gridStyle.map(NNGridLayout.isAnySubgrid) == true }
    }
}

extension NNGridEngine {
    /// The document whose page the launch laid out last (NNBox's initial containing block; the warm bench relays it out).
    static weak var document: NNDocument?
}

// MARK: - Pilot measurements

#if !NN_STRIP_DIAGNOSTICS
extension NNGridEngine {
    /// The outermost grid computations of either engine (nested grids count in their parent's): total ms and count.
    static var ms = 0.0, layouts = 0
    /// Yoga layouts of grid items (YGNodeCalculateLayout calls) made by either engine.
    static var yogaLayouts = 0
    private static var depth = 0

    static func timed<T>(_ body: () -> T) -> T {
        depth += 1
        let t0 = depth == 1 ? CACurrentMediaTime() : 0
        defer {
            depth -= 1
            if depth == 0 { ms += (CACurrentMediaTime() - t0) * 1000; layouts += 1 }
        }
        return body()
    }

    /// After the first content frame (main thread), with `-NNGridBench N`: the counters into nn-bench.json and N warm
    /// relayouts of the page with every grid dirty (`gridWarmMs`: the grids' ms per relayout).
    static func afterLaunch() {
        guard UserDefaults.standard.object(forKey: "NNGridBench") != nil else { return }
        var stats = [Int64](repeating: 0, count: 3)
        nn_grid_stats(&stats)
        var cache = [Int64](repeating: 0, count: 7)
        nn_grid_cache_stats(&cache)
        var onceStats = [Int64](repeating: 0, count: 5)
        nn_grid_once_stats(&onceStats)
        var keys: [String: Any] = ["gridMs": (ms * 100).rounded() / 100, "gridLayouts": layouts,
                                   "gridCppComputations": stats[0], "gridCppMeasureCalls": stats[1], "gridCppMeasured": stats[2],
                                   "gridYogaLayouts": yogaLayouts, "gridCache": Int(cacheMode), "gridOnce": Int(onceMode)]
        Self.cacheKeys(cache, into: &keys, prefix: "gridCache", runs: 1)
        Self.onceKeys(onceStats, into: &keys, prefix: "gridOnce", runs: 1)
        let runs = UserDefaults.standard.integer(forKey: "NNGridBench")
        if runs > 0, let doc = document, let root = doc.root?.box {
            var grids: [NNBox] = []
            func collect(_ b: NNBox) { if b.kind == .grid { grids.append(b) }; b.items.forEach(collect) }
            collect(root)
            var warm: [Double] = [], total: [Double] = []
            nn_grid_stats_reset()
            nn_grid_cache_stats_reset()
            nn_grid_once_stats_reset()
            yogaLayouts = 0
            for _ in 0..<runs {
                for g in grids { YGNodeMarkDirty(g.yoga) }
                ms = 0
                let t0 = CACurrentMediaTime()
                doc.layout(root)
                total.append(((CACurrentMediaTime() - t0) * 1000 * 100).rounded() / 100)
                warm.append((ms * 100).rounded() / 100)
            }
            nn_grid_stats(&stats)
            nn_grid_cache_stats(&cache)
            nn_grid_once_stats(&onceStats)
            Self.cacheKeys(cache, into: &keys, prefix: "gridWarmCache", runs: runs)
            Self.onceKeys(onceStats, into: &keys, prefix: "gridWarmOnce", runs: runs)
            keys["gridWarmCppComputations"] = stats[0] / Int64(runs)
            keys["gridWarmMs"] = warm
            keys["layoutWarmMs"] = total
            keys["gridBoxes"] = grids.count
            keys["gridWarmCppMeasureCalls"] = stats[1] / Int64(runs)
            keys["gridWarmCppMeasured"] = stats[2] / Int64(runs)
            keys["gridWarmYogaLayouts"] = yogaLayouts / runs
            // one grid changed (its box and the grids around it dirty, as a sync of a change inside it marks them):
            // the relayout a state change costs, where the cache keeps the other items' sizes
            if !grids.isEmpty {
                let one = grids[grids.count / 2]
                var oneMs: [Double] = []
                for _ in 0..<runs {
                    var e: NNElement? = one.owner
                    while let cur = e { if let b = cur.box, b.kind == .grid { YGNodeMarkDirty(b.yoga) }; e = cur.parent }
                    ms = 0
                    doc.layout(root)
                    oneMs.append((ms * 100).rounded() / 100)
                }
                keys["gridWarmOneMs"] = oneMs
                // one card's text changed (the first text item of that grid dirty, as new text would make it, then the
                // grids around it): the incremental update where a cross-layout cache keeps every other item's sizes
                if let text = one.items.first(where: { $0.kind == .text && $0.items.isEmpty }) {
                    var textMs: [Double] = []
                    for _ in 0..<runs {
                        YGNodeMarkDirty(text.yoga)
                        var e: NNElement? = one.owner
                        while let cur = e { if let b = cur.box, b.kind == .grid { YGNodeMarkDirty(b.yoga) }; e = cur.parent }
                        ms = 0
                        doc.layout(root)
                        textMs.append((ms * 100).rounded() / 100)
                    }
                    keys["gridWarmTextMs"] = textMs
                }
            }
        }
        NNBenchMarker.merge(keys)
    }

    private static func cacheKeys(_ c: [Int64], into keys: inout [String: Any], prefix: String, runs: Int) {
        let n = Int64(runs)
        for (i, name) in ["Seen", "Hits", "Reused", "Direct", "Calls", "Sent"].enumerated() { keys[prefix + name] = c[i] / n }
        keys[prefix + "Items"] = c[6]
    }

    private static func onceKeys(_ c: [Int64], into keys: inout [String: Any], prefix: String, runs: Int) {
        let n = Int64(runs)
        for (i, name) in ["Computed", "PackSkipped", "Seen", "Hits"].enumerated() { keys[prefix + name] = c[i] / n }
        keys[prefix + "Grids"] = c[4]
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no counters or bench, the call sites stay
extension NNGridEngine {
    static var yogaLayouts: Int { get { 0 } set {} }
    @inline(__always) static func timed<T>(_ body: () -> T) -> T { body() }
    static func afterLaunch() {}
}
#endif

struct NNGridCpp {
    /// Content-box size.
    let size: CGSize
    /// Each item's border box in content-box coordinates (same order as the items).
    let frames: [CGRect]
    /// Each item's grid area (its percentages' basis).
    let areas: [CGRect]
    /// A laid-out grid's lines and line names: its absolutely positioned children's grid areas (Grid §9.1).
    private(set) var lines: NNGridLines?
    private(set) var names: NNGridNames?
    /// A laid-out grid's first baseline from its content box's top (Grid §10.7; nn_grid.h's output [2]): nil when not
    /// laid out or without items.
    private(set) var firstBaseline: CGFloat?

    /// `contentWidth`: the content width Yoga measures or lays the grid out at (infinite: max-content); `exact`: it is
    /// the grid's width (else the grid fits its content into it). `contentHeight`: the content height of a laid-out grid.
    /// `grid`: the grid box's Yoga node (the compute-once arm's key within a page layout pass).
    /// `baseline`: the layout measures its first baseline item's own baseline (NN_GRID_FIRST_BASELINE: NNBox.gridBaseline).
    init(style s: NNComputedStyle, items: [NNBox], contentWidth: CGFloat, exact: Bool, contentHeight: CGFloat? = nil, layout: Bool, grid: YGNodeRef? = nil,
         baseline: Bool = false) {
        let finite = contentWidth.isFinite && contentWidth < 1e9
        let mode = Int32(layout ? NN_GRID_PERFORM_LAYOUT | (baseline ? NN_GRID_FIRST_BASELINE : 0) : NN_GRID_COMPUTE_SIZE)
        var out = [Float](repeating: 0, count: Int(NN_GRID_OUT_HEADER) + Int(NN_GRID_OUT_ITEM) * items.count)
        let gridKey = NNGridEngine.once ? grid.map { UnsafeRawPointer($0) } : nil
        var c = [Float](repeating: 0, count: Int(NN_GRID_CONTAINER_HEADER))
        let flow = s[.gridAutoFlow].keyword ?? "row"
        c[0] = Float((flow.contains("column") ? 1 : 0) + (flow.contains("dense") ? 2 : 0))
        (c[1], c[2]) = Self.length(s[.columnGap])
        (c[3], c[4]) = Self.length(s[.rowGap])
        c[5] = Self.contentAlign(s[.alignContent]); c[6] = Self.contentAlign(s[.justifyContent])
        c[7] = Self.itemAlign(s[.alignItems]); c[8] = Self.itemAlign(s[.justifyItems])
        c[9] = finite && (exact || layout) ? Float(contentWidth) : Float.nan
        c[10] = contentHeight.map { Float($0) } ?? Float.nan
        c[11] = finite ? Float(contentWidth) : -2
        c[12] = -2
        let insetY = Self.inset(s, .paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth)
        // the content box's px min- and max-width, or what the aspect-ratio transfers to an auto width from a px min- and
        // max-height (Sizing 4 §5.1): an indefinite width's auto-repeat count fills the minimum / fits the maximum (Grid
        // §7.2.3.2; `inline-grid aspect-square min-h-[60px]` over `repeat(auto-fill, 50px)` is 2 columns, 100 × 100, as in
        // Chrome, it was 1, 60 × 60: WPT grid-auto-repeat-aspect-ratio-001)
        let insetX = Self.inset(s, .paddingLeft, .paddingRight, .borderLeftWidth, .borderRightWidth)
        let ratio = s[.width] == .keyword("auto") ? s[.aspectRatio].number.flatMap { $0 > 0 ? $0 : nil } : nil
        let minW = [s[.minWidth].number, ratio.flatMap { r in s[.minHeight].number.map { $0 * r } }].compactMap { $0 }.max()
        let maxW = [s[.maxWidth].number, ratio.flatMap { r in s[.maxHeight].number.map { $0 * r } }].compactMap { $0 }.min()
        c[13] = minW.map { Float(max(0, $0 - insetX)) } ?? .nan; c[14] = maxW.map { Float(max(0, $0 - insetX)) } ?? .nan
        c[15] = s[.minHeight].number.map { Float(max(0, $0 - insetY)) } ?? .nan
        c[16] = s[.maxHeight].number.map { Float(max(0, $0 - insetY)) } ?? .nan
        let names = NNGridNames(style: s, width: finite && (exact || layout) ? contentWidth : nil, height: contentHeight)
        c[17] = Float(names.columns.areas); c[18] = Float(names.rows.areas) // the areas' explicit grid (nn_grid.h)
        Self.tracks(s[.gridTemplateColumns], into: &c)
        Self.tracks(s[.gridTemplateRows], into: &c)
        Self.tracks(s[.gridAutoColumns], into: &c)
        Self.tracks(s[.gridAutoRows], into: &c)

        let context = NNGridCppContext(items: items)
        func compute(packed: Bool) -> Int32 {
            var data: [Float] = [], nodes: [UnsafeMutableRawPointer?] = []
            if packed {
                let stride = Int(NN_GRID_ITEM_FLOATS)
                data = [Float](repeating: 0, count: items.count * stride)
                for (i, item) in items.enumerated() { Self.pack(item, into: &data, at: i * stride, names: names) }
                nodes = items.map { UnsafeMutableRawPointer($0.yoga) } // the cache's keys (nn_grid_cache.cpp)
            }
            return withExtendedLifetime(context) {
                data.withUnsafeBufferPointer { d in
                    nodes.withUnsafeBufferPointer { n in
                        nn_grid_compute_pass(gridKey, c, Int32(c.count), packed ? d.baseAddress : nil, Int32(items.count), packed ? n.baseAddress : nil, mode,
                                             nnGridMeasure, Unmanaged.passUnretained(context).toOpaque(), &out)
                    }
                }
            }
        }
        // compute-once: the grid's items were packed by its first computation in this pass (1: not yet)
        var status = gridKey != nil && !items.isEmpty ? compute(packed: false) : 1
        if status == 1 { status = compute(packed: true) }
        guard status == 0 else { size = .zero; frames = items.map { _ in .zero }; areas = frames; return }
        (size, frames, areas) = Self.read(out, count: layout ? items.count : 0)
        if layout { lines = NNGridLines.last(); self.names = names; firstBaseline = out[2].isFinite ? CGFloat(out[2]) : nil }
    }

    private static func read(_ out: [Float], count n: Int) -> (CGSize, [CGRect], [CGRect]) {
        let h = Int(NN_GRID_OUT_HEADER), per = Int(NN_GRID_OUT_ITEM)
        func rect(_ i: Int, _ k: Int) -> CGRect {
            let o = h + per * i + k
            return CGRect(x: CGFloat(out[o]), y: CGFloat(out[o + 1]), width: CGFloat(out[o + 2]), height: CGFloat(out[o + 3]))
        }
        return (CGSize(width: CGFloat(out[0]), height: CGFloat(out[1])), (0..<n).map { rect($0, 0) }, (0..<n).map { rect($0, 4) })
    }

    /// Lays the item's Yoga root out at its border box (a percentage size against its grid area); returns the origin
    /// to apply its layout at.
    static func place(_ item: NNBox, frame: CGRect, area: CGRect) -> CGPoint {
        let s = item.isAnonymous ? nil : item.owner?.style
        areaPaddings(item, s, basis: area.width)
        let (ml, mr, mt, mb) = margins(s, basis: area.width)
        func isPercent(_ p: NNProp) -> Bool { if case .percent? = s?[p] { return true }; return false }
        // a ratio item over an in-flow child of a percentage height that its content grew (`ratioMinimum`): laid out at
        // the ratio's height, which that percentage resolves against, its own box kept at the frame (Chrome 157: an
        // `aspect-square` tile's `h-full` link as tall as the tile is wide, the tile as tall as its content); not when
        // stretched (the stretched height is definite: the percentage resolves against it)
        let height = (stretched(item, s) ? nil : ratioOverPercent(item, s)).map { min(frame.height, frame.width / CGFloat($0)) } ?? frame.height
        // a Yoga root with an auto size and a max size is sized at most the max (it would shrink-wrap): the frame's size
        let fillX = NNGridLayout.fills(s, .width, .maxWidth), fillY = NNGridLayout.fills(s, .height, .maxHeight)
        if fillX { YGNodeStyleSetWidth(item.yoga, pinned(Float(frame.width), s, horizontal: true)) }
        if fillY { YGNodeStyleSetHeight(item.yoga, pinned(Float(height), s, horizontal: false)) }
        let percent = areaHeights(item, s, basis: area.height)
        NNGridEngine.yogaLayouts += 1; YGNodeCalculateLayout(item.yoga, Float(isPercent(.width) ? area.width : frame.width + ml + mr),
                              Float(isPercent(.height) ? area.height : height + mt + mb), .LTR)
        if percent { areaHeights(item, s, basis: nil) }
        if fillX { YGNodeStyleSetWidthAuto(item.yoga) }
        if fillY { YGNodeStyleSetHeightAuto(item.yoga) }
        if height < frame.height { NNSetLayoutHeight(item.yoga, Float(frame.height)) }
        // (the engine aligned a `calc(% ± px)` height as auto, at its content's height: aligned at the resolved one)
        let dy = percent && s.map(NNDocument.hasMixedPercentHeight) == true ? Self.alignShare(item, s) * (frame.height - CGFloat(YGNodeLayoutGetHeight(item.yoga))) : 0
        return CGPoint(x: frame.minX - CGFloat(YGNodeLayoutGetMargin(item.yoga, .left)), y: frame.minY + dy - CGFloat(YGNodeLayoutGetMargin(item.yoga, .top)))
    }

    /// A border-box size pinned on an item's Yoga root: a content-box item's is its content box there (a bordered
    /// `max-w-sm` card in a 195 px column was 197 wide).
    private static func pinned(_ size: Float, _ s: NNComputedStyle?, horizontal: Bool) -> Float {
        guard s?[.boxSizing].keyword == "content-box" else { return size }
        return max(0, size - Float(horizontal ? NNIntrinsic.horizontalEdges(s) : NNIntrinsic.verticalEdges(s)))
    }

    /// An aspect-ratio item of an auto height with an in-flow child of a percentage height (commerce's `aspect-square`
    /// tiles over an `h-full` link): its ratio, else nil. (An absolute child's percentage resolves against the box.)
    private static func ratioOverPercent(_ item: NNBox, _ s: NNComputedStyle?) -> CGFloat? {
        guard let s, let ratio = s[.aspectRatio].number, ratio > 0, s[.height] == .keyword("auto"),
              item.items.contains(where: { kid in
                  guard !kid.isAnonymous, let k = kid.owner?.style else { return false }
                  return k[.position] != .keyword("absolute") && k[.position] != .keyword("fixed") && NNDocument.isPercentLength(k[.height])
              }) else { return nil }
        return CGFloat(ratio)
    }

    /// The share of its area's free height above an item for its block-axis alignment: 0 start (and stretch, normal,
    /// baseline), 0.5 center, 1 end.
    private static func alignShare(_ item: NNBox, _ s: NNComputedStyle?) -> CGFloat {
        let k = (s?[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? item.parentBox?.owner?.style?[.alignItems].keyword ?? "normal")
            .split(separator: " ").last.map(String.init) ?? "normal"
        return k == "center" ? 0.5 : k == "end" || k == "flex-end" || k == "self-end" ? 1 : 0
    }

    /// `align-self: stretch`, or `auto` under the grid's `align-items: stretch` (`normal` keeps a ratio item at its height).
    private static func stretched(_ item: NNBox, _ s: NNComputedStyle?) -> Bool {
        (s?[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? item.parentBox?.owner?.style?[.alignItems].keyword) == "stretch"
    }

    // MARK: - Measuring items (the callback's work)

    /// The border-box size of `item` for a measure request (nn_grid.h): known sizes win, else min-content, max-content
    /// or a fit into the available width; the height at that width.
    /// `wantHeight`: the grid asked for the height too (a width alone costs no layout at that width).
    /// `contentHeight`: the content's height at the known width, the aspect-ratio not applied (the engine's ratio minimum).
    static func measure(_ item: NNBox, knownWidth: Float, knownHeight: Float, availableWidth: Float, parentWidth: Float, wantHeight: Bool,
                        contentHeight: Bool = false) -> (Float, Float) {
        let s = item.isAnonymous ? nil : item.owner?.style
        areaPaddings(item, s, basis: parentWidth.isNaN ? nil : CGFloat(parentWidth))
        let basis = parentWidth.isNaN ? 0 : CGFloat(parentWidth)
        let (ml, mr, mt, mb) = margins(s, basis: basis)
        var width: CGFloat
        var maxContentHeight: Float? // the unconstrained layout's height, when the width is its width
        if !knownWidth.isNaN {
            width = CGFloat(knownWidth)
        } else if !knownHeight.isNaN, item.kind == .image || item.view.hostsReplacedContent && availableWidth != -1 {
            // a picture or an inline svg of a known height (a px height, a percentage of fixed rows, or stretched by an
            // explicit `align-self: stretch`): its width through its natural ratio (Sizing 4 §5.1; WPT
            // replaced-alignment-with-aspect-ratio-009), not its natural width. (An `h-full` svg in a grid's fixed 80 px
            // row: Yoga holds its percentage, unresolved while the columns are sized, so it was measured at its natural
            // 300 px and filled its column, its grid as wide as the container; Chrome 158: 80 × 80. Not an svg's
            // min-content width, a compressible replaced box's (Sizing 3 §5.2.2): an `h-full` svg in a 300 px grid's
            // `1fr` column overflows it, 300 × 300 in a 195 px column, the column kept.)
            width = item.measureContent(maxWidth: .greatestFiniteMagnitude, height: CGFloat(knownHeight)).width + NNIntrinsic.horizontalEdges(s)
        } else if availableWidth == -1 {
            width = NNIntrinsic.minContentWidth(item)
        } else {
            NNGridEngine.yogaLayouts += 1; YGNodeCalculateLayout(item.yoga, .nan, .nan, .LTR)
            width = CGFloat(YGNodeLayoutGetWidth(item.yoga))
            maxContentHeight = YGNodeLayoutGetHeight(item.yoga)
            if availableWidth >= 0, width > CGFloat(availableWidth) {
                width = max(NNIntrinsic.minContentWidth(item), CGFloat(availableWidth))
                maxContentHeight = nil
            }
        }
        // a percentage width resolves against the grid area, as in CSS; other widths are the border box asked for
        let owner = s.map { if case .percent = $0[.width] { return !parentWidth.isNaN } else { return false } } == true ? basis : width + ml + mr
        var ownerHeight = Float.nan
        if !contentHeight, let s, let ratio = s[.aspectRatio].number, ratio > 0, s[.height].number == nil { ownerHeight = Float(width / CGFloat(ratio) + mt + mb) }
        // the content height of a ratio item with a child of a percentage height: that percentage resolves against the
        // height the ratio gives (definite, CSS Sizing 4 §5.1), not as auto (commerce's `aspect-square` tiles, whose `h-full`
        // inline-block link sits on a line with the strut below it: 6 px taller than the ratio's height, as in Chrome)
        if contentHeight, let ratio = ratioOverPercent(item, s) {
            NNGridEngine.yogaLayouts += 1
            return (Float(width), NNRatioContentHeight(item.yoga, Float(width), Float(owner), Float(width / CGFloat(ratio))))
        }
        // the unconstrained layout's height is the height at its width: given even when not asked (free; the C++
        // cache keeps it for a height request at this width, nn_grid_cache.cpp)
        if let maxContentHeight, knownHeight.isNaN, ownerHeight.isNaN, owner == width + ml + mr { return (Float(width), maxContentHeight) }
        if !wantHeight { return (Float(width), .nan) }
        if !knownHeight.isNaN { return (Float(width), knownHeight) }
        // a Yoga root with an auto width and a max-width is laid out at most the max-width, its content's width (Yoga
        // sizes it fit-content), not at the width asked for: pinned to it, as `place` does (shadcn-admin's `max-w-sm`
        // description in its 338 px column was measured one line high at 384, then drawn on two)
        let pin = NNGridLayout.fills(s, .width, .maxWidth)
        if pin { YGNodeStyleSetWidth(item.yoga, pinned(Float(width), s, horizontal: true)) }
        NNGridEngine.yogaLayouts += 1; YGNodeCalculateLayout(item.yoga, Float(owner), ownerHeight, .LTR)
        if pin { YGNodeStyleSetWidthAuto(item.yoga) }
        return (Float(width), YGNodeLayoutGetHeight(item.yoga))
    }

    /// `item`'s first baseline from its border box's top (nn_inline.h's NNBaseline: Yoga's, as a flex row aligns it; a
    /// nested grid's from its first row, NNBox.gridBaseline), its Yoga root laid out at `width` (and `height`, NaN: auto)
    /// as `measure` lays it out.
    static func baseline(_ item: NNBox, width: Float, height: Float, parentWidth: Float) -> Float {
        guard width.isFinite else { return .nan }
        let s = item.isAnonymous ? nil : item.owner?.style
        areaPaddings(item, s, basis: parentWidth.isNaN ? nil : CGFloat(parentWidth))
        let basis = parentWidth.isNaN ? 0 : CGFloat(parentWidth)
        let (ml, mr, mt, mb) = margins(s, basis: basis)
        let owner = s.map { if case .percent = $0[.width] { return !parentWidth.isNaN } else { return false } } == true ? basis : CGFloat(width) + ml + mr
        NNGridEngine.yogaLayouts += 1; YGNodeCalculateLayout(item.yoga, Float(owner), height.isFinite ? height + Float(mt + mb) : .nan, .LTR)
        return NNBaseline(item.yoga)
    }

    /// A grid item's `calc(% + px)` paddings, set before each Yoga layout of it: the percentage against `basis`, its grid
    /// area's width (Grid §6.1, all four sides), or 0 while the area is not known (its contribution to a content-sized
    /// track: a cyclic percentage, CSS Sizing 3 §5.2.1). Never from an earlier layout's area: a contribution read from one
    /// grew an `auto` column at every layout (102, 112, 113 … px; 142 once the grid had been 400 px wide).
    /// Both engines (NNGridLayout too). Android: NNGridCpp.areaPaddings.
    static func areaPaddings(_ item: NNBox, _ s: NNComputedStyle?, basis: CGFloat?) {
        guard let s else { return }
        for (p, e) in [(NNProp.paddingLeft, YGEdge.left), (.paddingRight, .right), (.paddingTop, .top), (.paddingBottom, .bottom)] {
            guard case .list = s[p], let v = NNEnvLength.resolve(s[p], basis: Double(basis ?? 0)) else { continue }
            YGNodeStyleSetPadding(item.yoga, e, Float(max(0, v)))
        }
    }

    /// A grid item's percentage height, min-height and max-height, plain or `calc(% ± px)`, against `basis`, its grid
    /// area's height, for its placement (Grid §6.2); nil puts back what NNYoga gave them. True when it has one. Both
    /// engines (NNGridLayout too). Android: NNGridCpp.areaHeights.
    /// A plain min-/max-height left to Yoga resolves against the placement layout's owner height, the frame plus the
    /// margins: `max-h-1/2` over taller content was a quarter of its row (applied twice), `min-h-full` taller by its
    /// margins (Chrome 158: 40 / 90 px, they were 20 / 100). An item with a `calc()` one is auto as a whole in NNYoga
    /// (`hasMixedPercentHeight`: a cyclic percentage while the tracks are sized, CSS Sizing 3 §5.2.1), its plain ones too:
    /// `h-full max-h-[calc(100%-20px)]` in a 300 px grid is 280 px, it was its content's 20.
    @discardableResult static func areaHeights(_ item: NNBox, _ s: NNComputedStyle?, basis: CGFloat?) -> Bool {
        guard let s, NNDocument.hasPercentHeight(s) else { return false }
        let auto = NNDocument.hasMixedPercentHeight(s) // NNYoga's percentHeightAuto
        func px(_ p: NNProp) -> Float? { basis.flatMap { NNEnvLength.resolve(s[p], basis: Double($0)) }.map { Float(max(0, $0)) } }
        func plain(_ p: NNProp) -> Float? { if case .percent(let q) = s[p] { return Float(q) }; return nil }
        // (a plain height: against the owner height `place` lays the root out at, the area)
        if auto, NNDocument.isPercentLength(s[.height]) {
            if let v = px(.height) { YGNodeStyleSetHeight(item.yoga, v) } else { YGNodeStyleSetHeightAuto(item.yoga) }
        }
        if NNDocument.isPercentLength(s[.minHeight]) {
            if let v = px(.minHeight) { YGNodeStyleSetMinHeight(item.yoga, v) }
            else if let q = plain(.minHeight) { if auto { YGNodeStyleSetMinHeight(item.yoga, .nan) } else { YGNodeStyleSetMinHeightPercent(item.yoga, q) } }
            else { YGNodeStyleSetMinHeight(item.yoga, NNEnvLength.resolve(s[.minHeight], basis: 0).map { Float(max(0, $0)) } ?? .nan) }
        }
        if NNDocument.isPercentLength(s[.maxHeight]) {
            if let v = px(.maxHeight) { YGNodeStyleSetMaxHeight(item.yoga, v) }
            else if let q = plain(.maxHeight), !auto { YGNodeStyleSetMaxHeightPercent(item.yoga, q) }
            else { YGNodeStyleSetMaxHeight(item.yoga, .nan) }
        }
        return true
    }

    // MARK: - Packing (nn_grid.h)

    private static func margins(_ s: NNComputedStyle?, basis: CGFloat) -> (CGFloat, CGFloat, CGFloat, CGFloat) {
        func m(_ p: NNProp) -> CGFloat {
            switch s?[p] { case .number(let n)?: return CGFloat(n); case .percent(let v)?: return CGFloat(v) / 100 * basis; default: return 0 }
        }
        return (m(.marginLeft), m(.marginRight), m(.marginTop), m(.marginBottom))
    }

    private static func inset(_ s: NNComputedStyle, _ a: NNProp, _ b: NNProp, _ c: NNProp, _ d: NNProp) -> Double {
        guard s[.boxSizing].keyword == "border-box" else { return 0 }
        return [a, b, c, d].reduce(0) { $0 + (s[$1].number ?? 0) }
    }

    /// A length as (tag, value): px, percent (as a fraction), auto otherwise.
    private static func length(_ v: NNStyleValue?, none: Bool = false) -> (Float, Float) {
        switch v {
        case .number(let n)?: return (1, Float(n))
        case .percent(let p)?: return (2, Float(p / 100))
        default: return (none ? 8 : 0, 0)
        }
    }

    private static func breadth(_ v: NNStyleValue) -> (Float, Float) {
        switch v {
        case .number(let n): return (1, Float(n))
        case .percent(let p): return (2, Float(p / 100))
        case .keyword(let k) where k.hasSuffix("fr"): return (3, Float(Double(k.dropLast(2)) ?? 1))
        case .keyword("min-content"): return (4, 0)
        case .keyword("max-content"): return (5, 0)
        default: return (0, 0)
        }
    }

    private static func track(_ v: NNStyleValue, into c: inout [Float]) {
        if case .object(let o) = v, let lo = o["min"], let hi = o["max"] {
            let a = breadth(lo), b = breadth(hi)
            c += [a.0, a.1, b.0, b.1]
            return
        }
        if case .object(let o) = v, let limit = o["fitContent"] { // fit-content(<length-percentage>): minmax(auto, fit-content)
            switch limit {
            case .percent(let p): c += [0, 0, 7, Float(p / 100)]
            default: c += [0, 0, 6, Float(limit.number ?? 0)]
            }
            return
        }
        let b = breadth(v)
        c += b.0 == 3 ? [0, 0, b.0, b.1] : [b.0, b.1, b.0, b.1] // a bare fr is minmax(auto, fr)
    }

    private static func tracks(_ v: NNStyleValue, into c: inout [Float]) {
        let list = NNGridNames.tracks(v)
        c.append(Float(list.count))
        for t in list {
            if case .object(let o) = t, let kind = o["repeat"], let tracks = o["tracks"]?.list {
                c += [kind.keyword == "auto-fit" ? 2 : 1, Float(tracks.count)]
                for r in tracks { track(r, into: &c) }
            } else {
                c.append(0)
                track(t, into: &c)
            }
        }
    }

    private static let contentKeywords = ["normal": 0, "start": 1, "end": 2, "flex-start": 3, "flex-end": 4, "center": 5, "stretch": 6,
                                          "space-between": 7, "space-around": 8, "space-evenly": 9, "left": 1, "right": 2]
    private static let itemKeywords = ["normal": 0, "start": 1, "end": 2, "flex-start": 3, "flex-end": 4, "center": 5, "stretch": 6,
                                       "baseline": 7, "first baseline": 7, "self-start": 8, "self-end": 9, "left": 1, "right": 2]

    private static func keyword(_ v: NNStyleValue, _ table: [String: Int]) -> Float? {
        guard var k = v.keyword else { return nil }
        var safe = 0
        if k.hasPrefix("safe ") { safe = 16; k.removeFirst(5) } else if k.hasPrefix("unsafe ") { k.removeFirst(7) }
        return table[k].map { Float($0 + safe) }
    }
    private static func contentAlign(_ v: NNStyleValue) -> Float { keyword(v, contentKeywords) ?? 0 }
    private static func itemAlign(_ v: NNStyleValue) -> Float { keyword(v, itemKeywords) ?? 0 }

    private static func line(_ v: NNStyleValue?) -> (Float, Float) {
        if let n = v?.number { return (1, Float(n)) }
        if case .object(let o)? = v, let n = o["span"]?.number { return (2, Float(n)) }
        return (0, 0)
    }

    private static let overflowKeywords = ["visible": 0, "clip": 1, "hidden": 2, "scroll": 3, "auto": 4]

    private static func pack(_ item: NNBox, into d: inout [Float], at o: Int, names: NNGridNames) {
        let s = item.isAnonymous ? nil : item.owner?.style
        // Grid inputs all precede svgStart. Keep the property array for this call.
        // Repeated optional subscripts can copy the rest of NNComputedStyle for each field.
        let values = s?.values
        func value(_ p: NNProp) -> NNStyleValue? {
            assert(p.rawValue < NNProp.svgStart)
            return values?[p.rawValue]
        }
        func set(_ i: Int, _ pair: (Float, Float)) { d[o + i] = pair.0; d[o + i + 1] = pair.1 }
        let (c0, c1) = names.lines(s, column: true), (r0, r1) = names.lines(s, column: false)
        set(0, line(c0)); set(2, line(c1))
        set(4, line(r0)); set(6, line(r1))
        set(8, length(value(.width))); set(10, length(value(.height)))
        set(12, length(value(.minWidth))); set(14, length(value(.minHeight)))
        set(16, length(value(.maxWidth), none: true)); set(18, length(value(.maxHeight), none: true))
        for (k, p) in [NNProp.marginLeft, .marginRight, .marginTop, .marginBottom].enumerated() {
            let margin = value(p)
            let v = length(margin)
            set(20 + 2 * k, margin?.keyword == "auto" ? (0, 0) : v.0 == 0 ? (1, 0) : v)
        }
        for (k, p) in [NNProp.paddingLeft, .paddingRight, .paddingTop, .paddingBottom].enumerated() {
            // (a `calc(% + px)` one: its percentage, its px part in 48 + k; one not linear in its basis: that at 0)
            let padding = value(p)
            if let v = padding, case .list = v {
                if let (percent, px) = NNYoga.linearPercent(v) { set(28 + 2 * k, (2, Float(percent / 100))); d[o + 48 + k] = Float(px) }
                else { set(28 + 2 * k, (1, Float(max(0, NNEnvLength.resolve(v, basis: 0) ?? 0)))) }
                continue
            }
            let v = length(padding); set(28 + 2 * k, v.0 == 0 ? (1, 0) : v)
        }
        // the computed widths, as NNYoga gives them to Yoga (a `none` style computes to 0)
        for (k, p) in [NNProp.borderLeftWidth, .borderRightWidth, .borderTopWidth, .borderBottomWidth].enumerated() {
            let width: Double = value(p)?.number ?? 0
            d[o + 36 + k] = Float(width)
        }
        let contentBox: Bool = value(.boxSizing).map { $0.keyword != "border-box" } ?? false
        d[o + 40] = contentBox ? 1 : 0
        d[o + 41] = value(.aspectRatio)?.number.map { Float($0) } ?? .nan
        d[o + 42] = Float(overflowKeywords[value(.overflowX)?.keyword ?? "visible"] ?? 0)
        d[o + 43] = Float(overflowKeywords[value(.overflowY)?.keyword ?? "visible"] ?? 0)
        d[o + 44] = value(.alignSelf).flatMap { keyword($0, itemKeywords) } ?? -1
        d[o + 45] = value(.justifySelf).flatMap { keyword($0, itemKeywords) } ?? -1
        // nn_grid's flags: 1 replaced (start-aligned under justify-self: normal, and compressible): pictures and inline svg;
        // 2 compressible only (Sizing 3 §5.2.2): form controls, which stretch as divs; web islands and native views: a div's
        d[o + 46] = item.kind == .image || item.view.hostsReplacedContent ? 1 : item.kind == .hosted && item.hostedView is NNFormControl ? 2 : 0
    }
}

/// The items of one computation (the measure callback's context; nested grids have their own).
final class NNGridCppContext {
    let items: [NNBox]
    init(items: [NNBox]) { self.items = items }
}

/// nn_grid's measure callback: a batch of requests for the items of the context.
let nnGridMeasure: NNGridMeasureFn = { context, count, requests, results in
    guard let context, let requests, let results else { return }
    let items = Unmanaged<NNGridCppContext>.fromOpaque(context).takeUnretainedValue().items
    let rq = Int(NN_GRID_REQUEST_FLOATS), rs = Int(NN_GRID_RESULT_FLOATS)
    for i in 0..<Int(count) {
        let q = requests + i * rq
        let index = Int(q[0])
        guard index >= 0, index < items.count else { continue }
        let flags = Int(q[7])
        let (w, h) = NNGridCpp.measure(items[index], knownWidth: q[1], knownHeight: q[2], availableWidth: q[3], parentWidth: q[5],
                                       wantHeight: flags & 4 != 0, contentHeight: flags & 8 != 0)
        results[i * rs] = w
        results[i * rs + 1] = h
        // the item's first baseline when asked (baseline alignment's shims, the grid's own baseline: Grid §11.5 step 1,
        // §10.7); it was never given, so every `items-baseline` row aligned its items' bottom edges
        results[i * rs + 2] = flags & 1 != 0 ? NNGridCpp.baseline(items[index], width: w, height: q[2].isNaN ? h : q[2], parentWidth: q[5]) : .nan
    }
}

/// The lines of the last grid the C++ engine laid out (nn_grid_last_lines), for its absolutely positioned children: their
/// containing block is the grid area their lines give (Grid §9.1); a side that is `auto`, a line outside the grid or a
/// span alone is the grid's padding edge.
struct NNGridLines {
    let data: [Float]

    static func last() -> NNGridLines? {
        let n = Int(nn_grid_last_lines(nil, 0))
        guard n > 0 else { return nil }
        var out = [Float](repeating: 0, count: n)
        guard Int(nn_grid_last_lines(&out, Int32(n))) == n else { return nil }
        return NNGridLines(data: out)
    }

    /// The content-box edges of an absolutely positioned child's grid area on one axis, from its (named lines resolved)
    /// start and end: nil for a padding edge. Two lines in the wrong order swap, equal ones leave the end auto (§8.3.1).
    func edges(_ start: NNStyleValue?, _ end: NNStyleValue?, column: Bool) -> (CGFloat?, CGFloat?) {
        guard data.count >= 3 else { return (nil, nil) }
        let o = column ? 0 : 3 + 2 * Int(data[2])
        guard data.count >= o + 3 else { return (nil, nil) }
        let neg = Int(data[o]), explicit = Int(data[o + 1]), n = Int(data[o + 2])
        guard data.count >= o + 3 + 2 * n else { return (nil, nil) }
        func index(_ v: NNStyleValue?) -> Int? {
            guard let k = v?.number.map(\.saturatingInt32), k != 0 else { return nil }
            let i = (k > 0 ? k - 1 : explicit + k + 1) + neg
            return i >= 0 && i < n ? i : nil
        }
        func span(_ v: NNStyleValue?) -> Int? { if case .object(let s)? = v, let k = s["span"]?.number { return max(1, k.saturatingInt32) }; return nil }
        var a = index(start), b = index(end)
        if let x = a, let y = b {
            if x > y { (a, b) = (y, x) } else if x == y { b = nil }
        } else if let x = a, let k = span(end) {
            b = x + k < n ? x + k : nil
        } else if let y = b, let k = span(start) {
            a = y - k >= 0 ? y - k : nil
        }
        return (a.map { CGFloat(data[o + 3 + 2 * $0]) }, b.map { CGFloat(data[o + 4 + 2 * $0]) })
    }
}

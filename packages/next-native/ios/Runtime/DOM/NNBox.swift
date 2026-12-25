// A layout box: one Yoga node + one view. Elements that generate a box own one; a run of inline content
// between block-level siblings (or text directly inside a flex container) gets an anonymous box.
// Grid containers are Yoga leaves measured by NNGridLayout: their items are Yoga roots of their own; tables likewise
// (NNTable): row groups and rows are positioned by their table, and every cell is a Yoga root.

import UIKit
import yoga

final class NNBox {
    /// `grid`: a measured leaf whose items are separate Yoga roots (NNGridLayout). `virtual`: a virtualized list
    /// (`DOM/Virtual`), measured as one leaf; its rows have their own Yoga roots. `table`: a measured leaf laid out by
    /// NNTable; `tablePart`: a row group or row, positioned by its table.
    enum Kind: Equatable { case container, grid, text, image, hosted, virtual, table, tablePart }

    private(set) var kind: Kind
    let yoga: YGNodeRef
    let view: NNBoxView
    /// The element this box renders; for an anonymous run, the element whose content it holds. Virtual lists hand
    /// a recycled row's boxes to the next row.
    weak var owner: NNElement? { didSet { if owner !== oldValue { needsSync = true } } }
    let isAnonymous: Bool
    /// Something in the box's subtree changed since it was last synced (style, props, text, children, a box handed
    /// over): the next flush syncs it. Clean subtrees are skipped, so a commit that changes one element does no work
    /// for the rest of the page (NNDocument.syncItems).
    var needsSync = true
    // A branch of normal-flow boxes with no separate layout roots except
    // the text's own SVG placeholders. See NNDocument.syncDone.
    var retainedFlow = false
    var reuseLocalLayout = false
    private var appliedBottom: CGFloat?
    #if DEBUG
    private(set) var reusedLayouts = 0
    #endif
    /// The box or a box below it is synced on every flush, so it is never skipped: virtual lists, grids, tables and
    /// web islands do work there, and fixed and sticky boxes are collected there (NNPositioning).
    var keepsSyncing = false
    /// A box inside it blends (`mix-blend-mode`) with no stacking context between them (NNDocument: isolation groups).
    var blendsInside = false
    /// `definiteWidth` of the last sync (its placement is `placement`).
    var syncedDefiniteWidth = false
    /// Nothing below the box changed since it was synced in the same place.
    func isSynced(_ place: NNYoga.Placement, definiteWidth: Bool) -> Bool {
        var place = place
        place.nonReplaced = kind == .container || kind == .text || kind == .grid // as NNDocument.sync sets it
        return !needsSync && !keepsSyncing && placement == place && syncedDefiniteWidth == definiteWidth
    }
    private(set) var items: [NNBox] = []
    /// The box whose items this box is (Android's `parentBox`; set by `setItems`, nil once it left them): its
    /// `perspective` and 3D context reach this box's matrix (NNTransform.context); stacking walks it (DOM/NNStacking).
    weak var parentBox: NNBox?
    /// Inline content (text kinds): rebuilt when `textDirty`.
    private var runs: NNTextLayout? {
        didSet {
            (view as? NNTextView)?.text = runs
            atomicsWidth = nil // new placeholders: their sizes are set again
        }
    }
    var text: NNTextLayout? {
        get { runs }
        set {
            runs = newValue
            if YGNodeHasMeasureFunc(yoga) { YGNodeMarkDirty(yoga) } // aborts on nodes without a measure function
        }
    }
    var textDirty = true {
        didSet { if textDirty { textEdit = nil } }
    }

    // Map one edited leaf into the current run. Reuse the mapping across
    // equal-length edits, never retain an alternate layout.
    private final class TextEdit {
        weak var node: NNElement?
        var value = ""
        var offset = -1
    }
    private var textEdit: TextEdit?

    var editedLeaf: NNElement? { textEdit?.node }
    func recordOffset(_ offset: Int) { textEdit?.offset = offset }

    func changeText(_ node: NNElement, from old: String) {
        let prior = textEdit, clean = !textDirty
        textDirty = true
        guard clean, kind == .text, !isAnonymous, node.isText, let current = text, let next = node.text,
              current.string.utf16.count <= 128, (1...32).contains(old.utf16.count), (1...32).contains(next.utf16.count),
              current.exclusions.isEmpty else { return }
        let edit = prior ?? TextEdit()
        if edit.node !== node || next.utf8.count != old.utf8.count { edit.offset = -1 }
        edit.node = node
        edit.value = old
        textEdit = edit
    }

    func restoreText() {
        guard textDirty, let edit = textEdit, let next = edit.node?.text,
              let restored = text?.replacingDigits(at: edit.offset, old: edit.value, next: next) else { return }
        let copiedWidth = atomicsWidth // replacingDigits copies the current placeholder sizes
        // Even when other mutations need a full flush, a nowrap digit substitution
        // has no new break opportunities. Keep Yoga's cached measures only when
        // the intrinsic size and the actual line (including baseline) agree.
        if !restored.wraps, items.isEmpty, let old = text,
           edit.offset == 0, edit.value.utf16.count == old.string.utf16.count,
           let view = view as? NNTextView, !YGNodeIsDirty(yoga),
           restored.fitsPreviousLine(old, in: view.contentRect),
           restored.measure(maxWidth: view.contentRect.width) == old.measure(maxWidth: view.contentRect.width),
           restored.minContentWidth == old.minContentWidth {
            runs = restored
            textDirty = false
            return
        }
        text = restored
        atomicsWidth = copiedWidth
        textDirty = false
    }
    /// Top-level inline nodes of an anonymous run (to detect when the run changed).
    var runNodes: [ObjectIdentifier] = []
    /// The part of each split inline among `runNodes` (NNDocument.splitPieces), in order.
    var runParts: [Int] = []
    /// Overrides (phase 2): a UIKit/SwiftUI view measured by Yoga through `sizeThatFits`.
    var hostedView: UIView? { didSet { updateBaselineFunc(); YGNodeSetMeasuresInLine(yoga, kind == .image || hostedView is NNInlineSVGView) } }
    /// Placement the Yoga style was last applied with.
    var placement: NNYoga.Placement?
    /// An aspect-ratio flex item stretched to a definite height (Placement.stretchedHeight): the width its ratio gave
    /// it from its last laid-out height (NaN: none since its node's style was applied), and its content's automatic
    /// minimum width (NaN: none), which the ratio's width raises (NNDocument.resolveRatioMinimums).
    var ratioWidth: Float = .nan
    var ratioContentMinimum: Float = .nan
    /// An aspect-ratio box laid out at its ratio's height for its in-flow percentage children, taller content: the
    /// height (and bottom padding) added to its node so that it is as tall as its content (NNDocument.resolveRatioContents).
    var ratioExtra: Float = 0
    /// A flexible item of a content-sized row: the border-box width its line's flexible-length resolution gave it, set on
    /// its node until the row syncs again (NaN: none; NNDocument.resolveFlexShares).
    var flexShare: CGFloat = .nan
    /// The style with its running layout animations' values while they run (DOM/NNLayoutAnimations), else nil: what
    /// intrinsic sizes (NNIntrinsic) read.
    var animatedStyle: NNComputedStyle? {
        get { styles?.animated }
        set { if newValue != nil || styles != nil { stylesHeld.animated = newValue } }
    }
    /// `animatedStyle` and `gridStyle`, in an object made by the first write: few boxes animate or are grids, and a
    /// computed style is 208 bytes inline (ios-heap-per-box).
    private final class Styles { var animated, grid: NNComputedStyle? }
    private var styles: Styles?
    private var stylesHeld: Styles {
        if let styles { return styles }
        let s = Styles(); styles = s; return s
    }
    /// The frame from the last layout, in the superview's coordinates (before sticky offsets and transforms).
    private(set) var layoutFrame: CGRect = .null
    /// Grid containers: the container style the items are placed with.
    var gridStyle: NNComputedStyle? {
        get { styles?.grid }
        set { if newValue != nil || styles != nil { stylesHeld.grid = newValue } }
    }
    /// Whether this grid container needs applyGridLayout to recompute its placement (cleared after applyGridLayout).
    var gridLayoutDirty = true
    private var gridHoldsForeign = false
    private var lastGridSize = CGSize(width: -1, height: -1)
    private var lastGridTrackH: CGFloat = -1
    private var lastGridInsets: UIEdgeInsets = .zero
    private var lastGridExtent: CGSize = .zero
    /// Subgrids (`grid-template-columns: subgrid`): the parent grid's columns the box spans, set by the parent's layout.
    var subgridColumns: NNSubgridTracks? {
        didSet { if subgridColumns != oldValue, kind == .grid { YGNodeMarkDirty(yoga); gridLayoutDirty = true } }
    }
    /// A grid item's grid area (its containing block, CSS Grid §6.1: what a `calc(% + px)` length of it resolves
    /// against, NNYoga.containingBlock), from its grid's last layout.
    var gridArea: CGSize?
    /// A grid container's lines and line names from its last layout: the grid areas of absolute descendants whose
    /// containing block it is, laid out in roots of their own (Grid §9.1; `layoutInInline`; its children's: absoluteOrigin).
    var lastGridLines: (lines: NNGridLines, names: NNGridNames)?
    /// Row subgrids (`grid-template-rows: subgrid`): the parent grid's rows the box spans, set by the parent's layout.
    var subgridRows: NNSubgridTracks? {
        didSet { if subgridRows != oldValue, kind == .grid { YGNodeMarkDirty(yoga); gridLayoutDirty = true } }
    }
    /// Baseline-aligned items of grids laid out by NNGridLayout: the space above the item that puts its baseline on its
    /// row's baseline-sharing group's (Grid §11.5 step 1; a row subgrid's items join their parent row's group: Grid 2 §9),
    /// set by the layout that sized the row.
    var gridBaselineShim: CGFloat = 0 {
        didSet { if gridBaselineShim != oldValue, let p = parentBox, p.kind == .grid { YGNodeMarkDirty(p.yoga); p.gridLayoutDirty = true } }
    }
    /// Block flow (NNIntrinsic.collapseMargins): the margins adjoining the box's top and bottom border edges from
    /// outside, its own joined with those of the children it collapses with (nil: a percentage or `auto`, applied by
    /// Yoga); `collapsesThrough`: its top and bottom margins adjoin (an empty block: `collapsedBottom` holds all of them,
    /// `collapsedTop` those at its top edge, which place it). Kept while the box is not synced.
    var collapsedTop: NNMargins?
    var collapsedBottom: NNMargins?
    var collapsesThrough = false
    /// A block whose `min-height` or `max-height` may change its auto height: its last child's bottom margin collapses
    /// with its own only when they leave the height at its content's (Chrome; NNIntrinsic.clampedCollapse), which only
    /// its layout tells: the decision its last layout gave (NNDocument.resolveClampedCollapses; nil before one:
    /// NNIntrinsic.clampedGuess).
    var clampedCollapse: Bool?
    /// A box the margins collapse through, between in-flow boxes: how far below its top border edge the margins adjoining
    /// up to it (its own included) end; a float after it sits there (Chrome). 0 otherwise.
    var strutBelow: CGFloat = 0
    /// An inline-block alone on its line (NNIntrinsic.LineAlignment): its line box and its last alignment (only such
    /// boxes have one). Its baseline for a flex container's baseline alignment is its line's (nnBaselineBox).
    var lineBox: NNLineBox? {
        didSet { if (lineBox == nil) != (oldValue == nil) { updateBaselineFunc() } }
    }
    /// An atomic inline: the text box whose lines it sits on (it is one of that box's items, a Yoga root of its own).
    weak var inlineHost: NNBox?
    /// An atomic inline, while `layoutAtomics` lays it out: the width of its lines, which an inline svg with a ratio and
    /// no natural width fills (CSS 2.1 §10.3.2: the block-level constraint equation when its containing block's width
    /// does not depend on it; Chrome): its shrink-to-fit max-content pass has no width of its own. 0 while the lines' width
    /// is not definite (a shrink-to-fit block's measure): as in Chrome it contributes nothing there, its width a share
    /// of the block's (an empty inline-block around it is 0 wide).
    var lineWidth: CGFloat?
    /// An atomic inline: its last measure filled `lineWidth` (a ratio-only inline svg), so the shrink-to-fit text box
    /// holding it takes its height at the width it ends up with (`measure`).
    private(set) var fillsLine = false
    /// Text boxes: the width the atomic inlines were last laid out at (`layoutAtomics`).
    private var atomicsWidth: CGFloat?
    private var atomicsDefinite = false
    /// Text boxes: their block's content height when it is definite, which the atomic inlines' percentage heights
    /// resolve against (NNDocument.definiteContentHeight, or the block's last layout where its container fixes its
    /// height: `atomicsHeightFromLayout`; nil: they are `auto`, CSS 2.1 §10.5).
    /// Floats: their containing block's content height when it is definite (NNDocument.definiteContentHeight), which
    /// their percentage heights resolve against (CSS 2.1 §10.5; WPT box-sizing-content-box-001); nil: `auto`.
    var floatBlockHeight: CGFloat?
    var atomicsBlockHeight: CGFloat? {
        didSet { if atomicsBlockHeight != oldValue { atomicsWidth = nil; if YGNodeHasMeasureFunc(yoga) { YGNodeMarkDirty(yoga) } } }
    }
    /// `atomicsBlockHeight` is the block's laid-out height (NNDocument.resolveAtomicBlockHeights); `unstable`: that
    /// height followed the atomics' (a cycle), they stay `auto`.
    var atomicsHeightFromLayout = false, atomicsHeightUnstable = false
    /// Tables: the grid of a table box.
    var table: NNTable?
    /// Floats (DOM/NNFloats): the side the box floats to in its block container (nil: in flow; a float is a Yoga root of
    /// its own, not its container's child), and where the float pass put its margin box (the container's border-box
    /// coordinates). In-flow boxes: the margins the pass adds (clearance, a formatting context beside floats). A text
    /// box: the floats met in its text and where (the container's items; placed on their lines). A formatting context
    /// root with floats: the empty box after its content as tall as they reach (and as wide as they are side by side).
    var floatSide: NNFloats.Side?
    var floatOrigin: CGPoint = .zero
    var floatShift = NNFloats.Shift()
    var runFloats: [(box: NNBox, offset: Int)] = []
    /// An absolute box met in a run of inline content (NNDocument.isRunAbsolute): the text box it was met in and where
    /// (the length of the text before it). The line there gives its static position (CSS 2.1 §10.3.7, §10.6.4).
    weak var staticText: NNBox?
    var staticOffset = 0
    /// Such a box whose containing block is an inline element of that run (NNDocument.inlineContainingBlock): its id.
    /// The box is the only child of a Yoga root of its own (`inlineRoot`), sized to that inline's line fragments once
    /// the text is laid out (`layoutInInline`), not one of its container's Yoga children.
    var inlineBlock: Int?
    /// An absolute box in a table cell whose containing block is outside the cell (a `relative` row: the stretched-link
    /// row; cells are Yoga roots, which Yoga would take): that box. Laid out in a root of its own too (`layoutInInline`),
    /// against that box's padding box (CSS 2.1 §10.1).
    weak var foreignBlock: NNBox?
    /// With `foreignBlock`: an absolute box inside a block of a positioned inline split around it (NNDocument.splitPieces)
    /// is laid out against that inline's fragments in `foreignBlock` (its id; `splitContainingBlock`), not its padding box.
    var foreignSplit: Int?
    /// A fieldset's rendered legend (HTML §15.3.13; NNDocument.renderedLegend): not in the fieldset's anonymous content
    /// box, which takes the fieldset's display (block flow, flex, grid), but over its block-start border, in a Yoga root
    /// of its own (`layoutLegend`). Android: NNBox.isLegend.
    var isLegend = false
    /// In a Yoga root of its own (`inlineBlock`, `foreignBlock`, `isLegend`), not one of its container's Yoga children.
    var ownRoot: Bool { inlineBlock != nil || foreignBlock != nil || isLegend }
    private var inlineRoot: YGNodeRef?
    /// A text box: the absolute boxes met in its text and where (their container's items).
    struct RunAbsolute { weak var element: NNElement?; var offset: Int }
    var runAbsolutes: [RunAbsolute] = []
    /// An inline-level absolute box's line beside the floats where its static position is (DOM/NNFloats), in its
    /// container's border box: left and right (nil: the container's content box).
    var staticBand: (left: CGFloat, right: CGFloat)?
    /// Discarded after a line-clamp's last line: Yoga's display none, the view hidden (NNDocument.resolveLineClamps).
    var clampDiscarded = false
    /// Hidden by `position-visibility` (DOM/NNAnchors: its anchor clipped away, no position option fits).
    var anchorHidden = false
    /// Stacking (DOM/NNStacking): the ancestor whose content view holds this box's view instead of its parent's, and
    /// this box's offset there from its frame in the parent; `stackingCandidate`: the box is in the document's list;
    /// `offsetRelative`: a relative box moved by its insets (in the document's `seeds`).
    weak var paintHost: NNBox?
    var hostOffset: CGPoint = .zero
    /// A looping carousel's slide: moved by whole periods to the copy nearest the viewport (DOM/NNCarousel.tile).
    var loopShift: CGPoint = .zero
    var stackingCandidate = false
    var offsetRelative = false
    /// A paint host: the boxes it hosts; their views are out of document order after `setItems` ran (NNStacking.order).
    var guests: [NNStacking.Weak] = []
    var guestsOutOfOrder = false
    var floatSpacer: NNBox?
    /// A list item's `outside` marker (DOM/NNListMarker), placed on its first line after each layout.
    var marker: NNMarkerView? {
        didSet {
            guard marker !== oldValue else { return }
            oldValue?.removeFromSuperview()
            if let marker { view.addSubview(marker); stackMarker(marker) }
        }
    }
    /// CSS 2.1 Appendix E: an outside marker paints with its item's inline content (the first line's first inline box):
    /// over the item's block-level child boxes and their backgrounds, under its inline-level ones (a ::before image
    /// pulled over it covers it), its own text's canvas (WPT outside-marker-paint-order) and the content host holding
    /// the children. Positioned children stack above by zPosition. Re-checked after each layout (children mount later);
    /// the twin of Android's NNBoxView.drawChild.
    private func stackMarker(_ marker: NNMarkerView) {
        let subs = view.subviews
        guard let at = subs.firstIndex(of: marker) else { return }
        let canvas = (view as? NNTextView)?.canvasLayer
        let above = subs.firstIndex { $0 === view.contentHost || $0.layer === canvas
            || ($0 as? NNBoxView)?.style?[.display].keyword?.hasPrefix("inline") == true }
        if let above { if above != at + 1 { view.insertSubview(marker, belowSubview: subs[above]) } }
        else if at != subs.count - 1 { view.bringSubviewToFront(marker) }
    }
    /// Table parts: a row's cells, a cell's layout in its row, borders and padding the table replaces.
    var tablePart = NNTablePart()
    /// Size containment (CSS Containment 2 §3.1, set by NNDocument.sync for container, text and grid boxes): the box is
    /// sized as if it had no content (`.size`), or none in its width (`.inlineSize`). A container's children are then
    /// laid out in `contentRoot`, a Yoga root of their own at its content box, and the box is a measured leaf.
    var sizeContainment: NNContainment = [] {
        didSet {
            guard sizeContainment != oldValue else { return }
            if kind == .container, oldValue.isEmpty != sizeContainment.isEmpty { moveItems(); updateBaselineFunc() }
            if YGNodeHasMeasureFunc(yoga) { YGNodeMarkDirty(yoga) }
        }
    }
    private var contentRoot: YGNodeRef?
    /// The Yoga node a container's children are in.
    private var itemParent: YGNodeRef { kind == .container && !sizeContainment.isEmpty ? contentRoot! : yoga }

    init(kind: Kind, owner: NNElement?, anonymous: Bool = false) {
        self.kind = kind
        self.owner = owner
        isAnonymous = anonymous
        yoga = YGNodeNewWithConfig(NNYoga.config)
        switch kind {
        case .container, .grid, .hosted, .virtual, .table, .tablePart: view = NNBoxView()
        case .text: view = NNTextView()
        case .image: view = NNImageView()
        }
        view.box = self
        YGNodeSetContext(yoga, Unmanaged.passUnretained(self).toOpaque())
        if kind != .container {
            YGNodeSetMeasureFunc(yoga, nnMeasureBox)
            if kind == .text { YGNodeSetNodeType(yoga, .text); YGNodeSetBaselineFunc(yoga, nnBaselineBox) }
            if kind == .table { YGNodeSetBaselineFunc(yoga, nnBaselineBox) } // its first row's (NNTable.firstBaseline)
            if kind == .grid { YGNodeSetBaselineFunc(yoga, nnBaselineBox) } // its first row's item's (gridBaseline)
            if kind == .image || kind == .hosted { YGNodeSetReplaced(yoga, true) } // no shrink-to-fit when absolute (Yoga AbsoluteLayout)
            if kind == .image { YGNodeSetMeasuresInLine(yoga, true) } // (an inline svg: `hostedView`)
        }
        if anonymous { // anonymous boxes are plain blocks: no own style beyond the CSS defaults
            YGNodeStyleSetFlexDirection(yoga, .column)
            YGNodeStyleSetFlexShrink(yoga, 1)
        }
    }

    /// A scroll box's rows become a virtual list's (NNDocument.uniformScrollList), or its own items again: the same view,
    /// whose scroll view keeps its offset and a running fling (a new box's would start over).
    func setVirtual(_ virtual: Bool) {
        guard kind == (virtual ? .container : .virtual) else { return }
        if virtual {
            setItems([])
            kind = .virtual
            YGNodeSetMeasureFunc(yoga, nnMeasureBox)
        } else {
            YGNodeSetMeasureFunc(yoga, nil)
            kind = .container
        }
        placement = nil
        needsSync = true
    }

    deinit {
        view.removeFromSuperview()
        nn_grid_cache_forget(UnsafeRawPointer(yoga)) // the C++ grid's measurements of it (none unless that engine is on)
        YGNodeFree(yoga) // also detaches it from its parent node
        if let contentRoot { YGNodeFree(contentRoot) }
        if let inlineRoot { YGNodeFree(inlineRoot) }
    }

    /// Size containment came or went: the children move between the box's node and its content root, and the box
    /// becomes (stops being) a measured leaf.
    private func moveItems() {
        if sizeContainment.isEmpty {
            if let contentRoot { YGNodeRemoveAllChildren(contentRoot) }
            YGNodeSetMeasureFunc(yoga, nil)
        } else {
            YGNodeRemoveAllChildren(yoga)
            YGNodeSetMeasureFunc(yoga, nnMeasureBox)
            if contentRoot == nil { contentRoot = YGNodeNewWithConfig(NNYoga.config) }
        }
        let parent = itemParent
        var i = 0
        for b in items where b.floatSide == nil && !b.ownRoot { // (floats and own roots stay out: setItems)
            if let owner = YGNodeGetOwner(b.yoga) { YGNodeRemoveChild(owner, b.yoga) }
            YGNodeInsertChild(parent, b.yoga, Int(i))
            i += 1
        }
    }

    /// Lays a size-contained container's children out in its content box (`height` nil: as tall as they are); returns
    /// their height.
    private func layoutContentRoot(width: CGFloat, height: CGFloat?) -> CGFloat {
        guard let root = contentRoot else { return 0 }
        // the container's own flex layout of its children (a block is a column)
        YGNodeStyleSetFlexDirection(root, YGNodeStyleGetFlexDirection(yoga))
        YGNodeStyleSetFlexWrap(root, YGNodeStyleGetFlexWrap(yoga))
        YGNodeStyleSetJustifyContent(root, YGNodeStyleGetJustifyContent(yoga))
        YGNodeStyleSetAlignItems(root, YGNodeStyleGetAlignItems(yoga))
        YGNodeStyleSetAlignContent(root, YGNodeStyleGetAlignContent(yoga))
        for g in [YGGutter.row, .column] { let gap = YGNodeStyleGetGap(yoga, g); YGNodeStyleSetGap(root, g, gap.isNaN ? 0 : gap) }
        YGNodeStyleSetPositionType(root, .relative) // the containing block of its absolute children
        YGNodeStyleSetDirection(root, YGNodeStyleGetDirection(yoga))
        YGNodeStyleSetWidth(root, Float(width))
        if let height { YGNodeStyleSetHeight(root, Float(height)) } else { YGNodeStyleSetHeightAuto(root) }
        YGNodeCalculateLayout(root, Float(width), height.map(Float.init) ?? .nan, .LTR)
        return CGFloat(YGNodeLayoutGetHeight(root))
    }

    /// Replaces the child boxes (Yoga children and subviews, in document order) if they changed.
    func setItems(_ new: [NNBox], floatsChanged: Bool = false) {
        guard floatsChanged || new.map(ObjectIdentifier.init) != items.map(ObjectIdentifier.init) else { return }
        // grid items, table parts and a text box's atomic inlines are separate Yoga roots; so are floats
        if kind != .grid && kind != .table && kind != .tablePart && kind != .text {
            let parent = itemParent // a size-contained container's content root
            YGNodeRemoveAllChildren(parent)
            var i = 0
            for b in new {
                if let owner = YGNodeGetOwner(b.yoga) { YGNodeRemoveChild(owner, b.yoga) }
                guard b.floatSide == nil, !b.ownRoot else { continue }
                YGNodeInsertChild(parent, b.yoga, Int(i))
                i += 1
            }
            if parent != yoga { YGNodeMarkDirty(yoga) }
        } else {
            for b in new { if let owner = YGNodeGetOwner(b.yoga) { YGNodeRemoveChild(owner, b.yoga) } }
            YGNodeMarkDirty(yoga)
        }
        let host = view.contentView
        for b in items where !new.contains(where: { $0 === b }) {
            if b.view.superview === host { b.view.removeFromSuperview() }
            if b.parentBox === self { b.parentBox = nil }
        }
        restackItems(new)
        for b in new { b.parentBox = self }
        if !guests.isEmpty { guestsOutOfOrder = true }
        let old = items // released after the write: a box freed with it may hold the focused field, whose leaving
        items = new     // the window runs UIKit layout, then code that reads `items` (sheet-sync-exclusivity-crash)
        atomicsWidth = nil
        view.arrangeDecorations()
        withExtendedLifetime(old) {}
    }

    /// Its items' views in paint order at the start of its view's content (a box another box hosts, DOM/NNStacking,
    /// stays in that box's view); also when a transition gives back views it held elsewhere (NNPositioning.restack).
    func restackItems(_ list: [NNBox]? = nil) {
        let host = view.contentView
        for (i, b) in NNFloats.paintOrder(list ?? items).lazy.filter({ $0.paintHost == nil }).enumerated() { host.insertSubview(b.view, at: i) }
        // The fixed root also hosts promoted web controls outside its Yoga items.
        if owner == nil {
            for case let overlay as NNWebOverlayHost in host.subviews { overlay.place(in: host) }
        }
    }

    /// Content size for Yoga's measure callback: text, image intrinsic size, a hosted view, or the grid's height.
    /// `exact`: the box is `maxWidth` wide (a table then fills it). `height`: the box's definite height (an inline svg's
    /// width follows from it).
    func measureContent(maxWidth: CGFloat, exact: Bool = false, height: CGFloat? = nil) -> CGSize {
        if !sizeContainment.isEmpty { // as if empty; inline-size: its content at the width it has (none when sized by it)
            // size: `contain-intrinsic-size` stands in for the content's size (CSS Sizing 4 §5; its width under inline-size
            // containment too: the box's width when sized by its content)
            let width = exact ? maxWidth : CGFloat(owner?.style?[.containIntrinsicWidth].number ?? 0)
            // an image keeps the aspect ratio of its width and height attributes (WPT contain-size-replaced-007)
            if kind == .image, let a = (view as? NNImageView)?.attributeSize, a.width > 0 { return CGSize(width: width, height: a.height * width / a.width) }
            guard !sizeContainment.contains(.size) else { return CGSize(width: width, height: owner?.style?[.containIntrinsicHeight].number ?? 0) }
            switch kind {
            case .text: return CGSize(width: width, height: text?.measure(maxWidth: width).height ?? 0)
            case .grid:
                guard let s = gridStyle else { return .zero }
                let grid = NNGridLayout(style: s, items: items.filter { !$0.isOutOfFlow }, contentWidth: width, subgrid: subgridColumns, subgridRows: subgridRows)
                return CGSize(width: width, height: grid.size.height)
            case .image: // no natural width: the height from its ratio at the width it has
                guard let n = (view as? NNImageView)?.layoutSize, n.width > 0 else { return CGSize(width: width, height: 0) }
                return CGSize(width: width, height: n.height * width / n.width)
            default: return CGSize(width: width, height: layoutContentRoot(width: width, height: nil))
            }
        }
        switch kind {
        case .text:
            if !exact, let natural = fitContentWithPercentAtomics(maxWidth) { return natural }
            if !items.isEmpty { layoutAtomics(maxWidth, definite: exact) }
            guard let text else { return .zero }
            var size = text.measure(maxWidth: maxWidth)
            // a ratio-only inline svg adds nothing to this shrink-to-fit width but fills the lines at the width the box then
            // gets (Chrome): the height is the one at that width, which Yoga keeps when it lays the box out at it
            if !exact, items.contains(where: { $0.fillsLine }) {
                layoutAtomics(size.width, definite: true)
                size.height = text.measure(maxWidth: size.width).height
            }
            // beside floats, a text narrower than offered (its intrinsic width ignores them) ends up as wide as its
            // container, at least itself and the floats side by side (its formatting context root's spacer): a shrink-to-fit
            // box takes this measure's height (Yoga sizes it before stretching its children), so its lines wrap beside the
            // floats at that width (a block of text after a float in an absolute box: 3 lines, not 1 laid out 400 px wide)
            if !exact, text.exclusions.contains(where: { !$0.isZero }), size.width < maxWidth - 0.01 {
                var root = parentBox
                while let r = root, r.floatSpacer == nil { root = r.parentBox }
                let floats = root?.floatSpacer.map { YGNodeStyleGetWidth($0.yoga) }.flatMap { $0.unit == .point ? CGFloat($0.value) : nil } ?? 0
                size.height = text.measure(maxWidth: min(maxWidth, max(size.width, floats))).height
            }
            return size
        case .image:
            // CSS replaced sizing (CSS 2.1 §10.3.2, §10.6.2): a definite or capped width scales the natural height (`w-6`,
            // `w-full`, max-width: 100%), a definite height the natural width (`h-6`), as Android's measureContent
            guard let image = view as? NNImageView, let n = image.layoutSize else { return .zero }
            if let p = image.partialNatural, p.ratio == nil || p.width != nil || p.height != nil {
                // an SVG with only a width or a height (CSS Images 3 §5.3.1, the default object size 300 × 150): the
                // missing side from the ratio, else the default's; a definite width or height leaves the other natural
                // (with width / height attributes too: their hints are CSS, the file's ratio replaces theirs, HTML §15.4.3)
                let area = CGSize(width: 300, height: 150)
                if !exact, let height { return p.concrete(height: height, area: area) }
                if exact { return p.concrete(width: maxWidth, area: area) }
                // its natural width overflows a narrower box, as a picture's (below)
                let c = p.concrete(area: area)
                return p.ratio == nil ? c : replacedLimits(c, maxWidth: percentMaxWidth(available: maxWidth), available: maxWidth) // without a ratio each axis is clamped alone
            }
            guard n.width > 0, n.height > 0 else { return n }
            if !exact, let height { return CGSize(width: n.width * height / n.height, height: height) }
            if exact { return CGSize(width: maxWidth, height: n.height * maxWidth / n.width) }
            // An auto width is the natural width, which overflows a narrower box (CSS 2.1 §10.3.2): only the image's own
            // max-/min-width clamp it (§10.4; a 32 × 16 marker image in a 10 px inline-block stays 32 × 16, WPT
            // css-pseudo/marker-content-012), `max-width: 100%` against its containing block. An SVG with only a ratio
            // has no natural width: it takes the width it has (§10.3.2's suggestion).
            let ratioOnly = image.partialNatural.map { $0.ratio != nil && $0.width == nil && $0.height == nil } == true
            let w = ratioOnly ? min(n.width, maxWidth) : n.width
            return replacedLimits(CGSize(width: w, height: n.height * w / n.width), maxWidth: ratioOnly ? maxWidth : percentMaxWidth(available: maxWidth), available: maxWidth)
        case .hosted:
            if let svg = hostedView as? NNInlineSVGView {
                // (a percentage width is cyclic in a shrink-to-fit pass: auto, the svg's natural or default width, not the
                // line it would fill, Sizing 3 §5.2.2: a `width: 10%` viewBox svg makes its `w-max` box 300 wide, as in
                // Chrome; it was 0; WPT svg-intrinsic-size-006)
                let percent = owner?.style.map { NNDocument.isPercentLength($0[.width]) } == true
                let line = maxWidth >= .greatestFiniteMagnitude && inlineHost != nil && !percent ? lineWidth : nil
                let size = svg.size(available: line ?? maxWidth, exact: exact, height: height)
                fillsLine = line != nil && size.width == line
                return size
            }
            return hostedView?.sizeThatFits(CGSize(width: maxWidth, height: .greatestFiniteMagnitude)) ?? .zero
        case .grid:
            gridLayoutDirty = true
            guard let s = gridStyle else { return .zero }
            let flow = items.filter { !$0.isOutOfFlow }
            return NNGridEngine.timed {
                if NNGridEngine.usesCpp(s, items: flow, subgrid: subgridColumns) {
                    let size = NNGridCpp(style: s, items: flow, contentWidth: maxWidth, exact: exact, layout: false, grid: yoga).size
                    // fit-content is min(max-content, available) (CSS Sizing 3 §5.3): wider than the space (fr columns at
                    // max-content, as Taffy sizes them), it is laid out in it, its rows from those columns (launch-ui's
                    // auto-rows-fr items: rows from 544 px of columns in 395)
                    guard !exact, maxWidth < 1e9, size.width > maxWidth + 0.01 else { return size }
                    return NNGridCpp(style: s, items: flow, contentWidth: maxWidth, exact: true, layout: false, grid: yoga).size
                }
                // not given its width (a flex item's base size, a shrink-to-fit box's content): it fits its content
                // into the space, min(max-content, available) as the C++ engine does (CSS Sizing 3 §5.3), not all of it
                if !exact {
                    let fit = NNGridLayout(style: s, items: flow, contentWidth: .greatestFiniteMagnitude, subgrid: subgridColumns, subgridRows: subgridRows)
                    if maxWidth >= 1e9 { return fit.size }
                    if fit.size.width < maxWidth - 0.01 {
                        return NNGridLayout(style: s, items: flow, contentWidth: fit.size.width, subgrid: subgridColumns, subgridRows: subgridRows).size
                    }
                }
                return NNGridLayout(style: s, items: flow, contentWidth: maxWidth, subgrid: subgridColumns, subgridRows: subgridRows).size
            }
        case .virtual: return owner?.virtual?.size(forWidth: maxWidth, exact: exact) ?? .zero
        case .table: return table?.measure(contentWidth: maxWidth, exact: exact) ?? .zero
        case .container, .tablePart: return .zero
        }
    }

    /// A percentage max-width as a content-box width, from Yoga's at-most measure width `available`: none for a
    /// max-content measure (CSS Sizing 3 §5.2.1 treats it as none). Yoga already lowered `available` to the cap
    /// (constrainMaxSizeForMode) when the cap is below the block's width less this box's margins, padding and border;
    /// otherwise `available` is that width and the cap is the percentage of the block it implies, the larger of the
    /// two: re-resolving a cap Yoga applied would apply it twice (50 % of 60 px: 15, Chrome 30).
    private func percentMaxWidth(available: CGFloat) -> CGFloat {
        let cap = YGNodeStyleGetMaxWidth(yoga)
        guard cap.unit == .percent, available < .greatestFiniteMagnitude else { return .greatestFiniteMagnitude }
        func point(_ v: YGValue) -> CGFloat { v.unit == .point ? CGFloat(v.value) : 0 }
        let pb = [YGEdge.left, .right].reduce(CGFloat(0)) { r, e in
            r + point(YGNodeStyleGetPadding(yoga, e)) + { $0.isNaN ? 0 : CGFloat($0) }(YGNodeStyleGetBorder(yoga, e))
        }
        let margins = point(YGNodeStyleGetMargin(yoga, .left)) + point(YGNodeStyleGetMargin(yoga, .right))
        let border = YGNodeStyleGetBoxSizing(yoga) == .borderBox
        return max(available, CGFloat(cap.value) / 100 * (available + margins + pb) - (border ? pb : 0))
    }

    /// CSS 2.1 §10.4's table: a replaced element with a ratio whose width and height are both auto keeps it under its
    /// min-/max-height and min-width (px, as content-box sizes); `maxWidth` is what it may take (max-width and the
    /// available width, NNYoga's measure; its own px max-width again here: a max-content measure, where Yoga's measure
    /// gets no width, kept the natural height under a clamped width, an inline image's line in an inline-block 150 px
    /// tall for a 75 × 75 image, WPT box-sizing-replaced-003). `max-h-12` on a logo narrows it instead of squashing it
    /// (WPT css-ui box-sizing-*).
    /// They are the node's own: a flex base size is measured with them removed (Flexbox §9.2.3, CalculateLayout's
    /// unclamped measure), the natural size then (a `min-w-[100px] flex: 1 0 auto` 1 × 1 picture grows from 1 px like its
    /// `flex: 1 0 1px` sibling: 100 + 100 in 200, as in Chrome; it grew from 100: 174.5 / 25.5, WPT
    /// flex-aspect-ratio-img-row-007). A percentage min-width against `available`'s containing block (a `min-w-[20%]`
    /// 20 × 50 picture in a 200 px flex-start column is 40 × 100, it was 40 × 50: WPT flex-aspect-ratio-img-column-007).
    private func replacedLimits(_ z: CGSize, maxWidth: CGFloat, available: CGFloat = .greatestFiniteMagnitude) -> CGSize {
        guard z.width > 0, z.height > 0, let s = owner?.style else { return z }
        let border = YGNodeStyleGetBoxSizing(yoga) == .borderBox
        func inset(_ a: YGEdge, _ b: YGEdge) -> CGFloat {
            guard border else { return 0 }
            return [a, b].reduce(0) { r, e in
                let p = YGNodeStyleGetPadding(yoga, e)
                return r + CGFloat((p.unit == .point ? p.value : 0) + { $0.isNaN ? 0 : $0 }(YGNodeStyleGetBorder(yoga, e)))
            }
        }
        let iw = inset(.left, .right), ih = inset(.top, .bottom)
        let set = { (v: YGValue) in v.unit != .undefined } // (removed for an unclamped measure)
        var minW = set(YGNodeStyleGetMinWidth(yoga)) ? s[.minWidth].number.map { max(0, CGFloat($0) - iw) } ?? 0 : 0
        if case .percent(let p) = s[.minWidth], set(YGNodeStyleGetMinWidth(yoga)), available < .greatestFiniteMagnitude {
            func point(_ v: YGValue) -> CGFloat { v.unit == .point ? CGFloat(v.value) : 0 }
            let pb = [YGEdge.left, .right].reduce(CGFloat(0)) { r, e in r + point(YGNodeStyleGetPadding(yoga, e)) + { $0.isNaN ? 0 : CGFloat($0) }(YGNodeStyleGetBorder(yoga, e)) }
            let margins = point(YGNodeStyleGetMargin(yoga, .left)) + point(YGNodeStyleGetMargin(yoga, .right))
            minW = max(0, CGFloat(p) / 100 * (available + margins + pb) - iw)
        }
        // a percentage min- or max-height: the px NNDocument resolved it to after a layout (a deferred height, set on the
        // node: a `max-h-full` picture in a flexed column item takes its width from it through its ratio, 100 × 100, as
        // in Chrome; it was 200 × 200: WPT intrinsic-percent-replaced-017)
        // (an atomic inline's: of its line block's content height, `atomicsBlockHeight`, as NNCalculateAtomicLayout
        // resolves it: a `max-h-full` picture alone in a `max-h-full` box)
        func height(_ p: NNProp, _ v: YGValue) -> CGFloat? {
            if let n = s[p].number { return set(v) ? max(0, CGFloat(n) - ih) : nil }
            if case .percent(let pc) = s[p], v.unit == .percent, let block = inlineHost?.atomicsBlockHeight { return max(0, CGFloat(pc) / 100 * block - ih) }
            return NNDocument.isPercentLength(s[p]) && v.unit == .point ? max(0, CGFloat(v.value) - ih) : nil
        }
        let minH = height(.minHeight, YGNodeStyleGetMinHeight(yoga)) ?? 0
        let ownMax = set(YGNodeStyleGetMaxWidth(yoga)) ? s[.maxWidth].number.map { max(0, CGFloat($0) - iw) } ?? .greatestFiniteMagnitude : .greatestFiniteMagnitude
        let ownMaxH = height(.maxHeight, YGNodeStyleGetMaxHeight(yoga)) ?? .greatestFiniteMagnitude
        let maxW = max(min(maxWidth, ownMax), minW), maxH = max(ownMaxH, minH)
        let (w, h) = (z.width, z.height)
        let wOver = w > maxW + 0.001, wUnder = w < minW - 0.001, hOver = h > maxH + 0.001, hUnder = h < minH - 0.001
        switch (wOver, wUnder, hOver, hUnder) {
        case (true, _, true, _):
            return maxW / w <= maxH / h ? CGSize(width: maxW, height: max(minH, maxW * h / w)) : CGSize(width: max(minW, maxH * w / h), height: maxH)
        case (_, true, _, true):
            return minW / w <= minH / h ? CGSize(width: min(maxW, minH * w / h), height: minH) : CGSize(width: minW, height: min(maxH, minW * h / w))
        case (_, true, true, _): return CGSize(width: minW, height: maxH)
        case (true, _, _, true): return CGSize(width: maxW, height: minH)
        case (true, _, _, _): return CGSize(width: maxW, height: max(maxW * h / w, minH))
        case (_, true, _, _): return CGSize(width: minW, height: min(minW * h / w, maxH))
        case (_, _, true, _): return CGSize(width: max(maxH * w / h, minW), height: maxH)
        case (_, _, _, true): return CGSize(width: min(minH * w / h, maxW), height: minH)
        default: return z
        }
    }

    /// Copies the computed layout into view frames (recursively); returns the bottom-most extent in this box's
    /// coordinate space (for the scroll content size). `origin` offsets Yoga roots (grid items inside
    /// their area, virtual list rows inside the list).
    @discardableResult
    func applyLayout(origin: CGPoint = .zero) -> CGFloat {
        // (the views' walk down the tree recurses through here: each step but the walk itself is a function of its own,
        // never inlined, so a debug (-Onone) build's frame per level stays small, as NNDocument.restyle: one frame of
        // 18 KB per level was ~55 levels in the iPhone's 1 MB main-thread stack)
        // Even a clean sibling can move or gain a pixel. Reuse its local
        // extent only after checking Yoga's final size and descendant bits.
        if reuseLocalLayout {
            reuseLocalLayout = false
            if let appliedBottom, CGFloat(YGNodeLayoutGetWidth(yoga)) == layoutFrame.width,
               CGFloat(YGNodeLayoutGetHeight(yoga)) == layoutFrame.height,
               items.allSatisfy({ !YGNodeGetHasNewLayout($0.yoga) && !YGNodeIsDirty($0.yoga) }) {
                place(CGRect(x: origin.x + CGFloat(YGNodeLayoutGetLeft(yoga)), y: origin.y + CGFloat(YGNodeLayoutGetTop(yoga)),
                             width: layoutFrame.width, height: layoutFrame.height))
                YGNodeSetHasNewLayout(yoga, false)
                #if DEBUG
                reusedLayouts += 1
                #endif
                return appliedBottom
            }
        }
        let (frame, insets) = placeLaidOut(origin)
        var extent = CGSize.zero // of the items, in this box's coordinates
        if kind == .table, let table {
            let content = CGRect(origin: .zero, size: frame.size).inset(by: insets) // in this box's coordinates
            extent.height = max(extent.height, table.applyLayout(content: content))
        } else if kind == .grid, let s = gridStyle {
            extent = applyGridLayout(s, frame: frame, insets: insets)
        } else if kind == .container, !sizeContainment.isEmpty {
            extent = applyContainedLayout(frame: frame, insets: insets)
        } else if kind == .text {
            extent = applyAtomicsLayout()
            // A pre stays as narrow as its containing block, but its line can extend a parent's scroll range.
            let line = text?.unwrappedRight ?? 0
            if line > 0, line + insets.left + insets.right >= frame.width + 1 {
                extent.width = max(extent.width, insets.left + line)
            }
        } else if kind == .virtual, let list = owner?.virtual { // (its rows' place: NNVirtualList.update)
            extent.height = insets.top + CGFloat(list.contentHeight)
        } else {
            // block flow: an absolute box with auto `top` and `bottom` sits below the in-flow boxes before it (its static
            // position, CSS 2.1 §10.6.4: a dropdown's `absolute mt-2` under its trigger); Yoga puts it at the content's
            // top. A flex container's absolute children are placed by Yoga as CSS places them (Flexbox §4.1).
            let block = isBlockFlow()
            var flowBottom: CGFloat? // the margin edge below the last in-flow box
            let children = items
            for (index, item) in children.enumerated() {
                let bottom = item.overflowBottom(item.applyLayout(origin: flowOrigin(item, block: block, frame: frame, flowBottom: flowBottom)))
                guard item !== floatSpacer else { continue }
                extent.height = max(extent.height, bottom)
                extent.width = max(extent.width, item.overflowRight)
                if block, index + 1 < children.count, item.isInFlow { flowBottom = item.flowBottom }
            }
        }
        finishLayout(frame: frame, insets: insets, extent: extent)
        let bottom = max(frame.height, extent.height)
        appliedBottom = bottom
        return bottom
    }

    /// applyLayout's first step: the box placed where Yoga laid it out, its insets on the views that draw inside them.
    @inline(never)
    private func placeLaidOut(_ origin: CGPoint) -> (CGRect, UIEdgeInsets) {
        place(CGRect(x: origin.x + CGFloat(YGNodeLayoutGetLeft(yoga)), y: origin.y + CGFloat(YGNodeLayoutGetTop(yoga)),
                     width: CGFloat(YGNodeLayoutGetWidth(yoga)), height: CGFloat(YGNodeLayoutGetHeight(yoga))))
        let frame = layoutFrame // as placed: finite (the extents below reach the scroll content size)
        YGNodeSetHasNewLayout(yoga, false)
        let insets = UIEdgeInsets(top: edge(.top), left: edge(.left), bottom: edge(.bottom), right: edge(.right))
        if let tv = view as? NNTextView { tv.contentInsets = insets }
        (view as? NNImageView)?.contentInsets = insets
        // an inline svg draws in its content box (its viewport: CSS border and padding around it, as Chrome; Android's
        // twin draws at the content insets); controls lay out their own padding
        hostedView?.frame = hostedView is NNInlineSVGView ? view.bounds.inset(by: insets) : view.bounds
        return (frame, insets)
    }

    /// applyLayout for a grid container: its items in their areas, then its absolute items.
    @inline(never)
    private func applyGridLayout(_ s: NNComputedStyle, frame: CGRect, insets: UIEdgeInsets) -> CGSize {
        let content = frame.inset(by: insets)
        let flow = items.filter { !$0.isOutOfFlow }
        let usesCpp = NNGridEngine.usesCpp(s, items: flow, subgrid: subgridColumns)
        // Yoga's speculative measure pass (performLayout=false) can overwrite NNMeasuredHeight on a clean node when
        // an ancestor hits cachedLayout; only use the unrounded measuredHeight when it tracks the laid-out height.
        let measuredH = usesCpp ? CGFloat(NNMeasuredHeight(yoga)) : .nan
        let trackHeight = usesCpp && abs(measuredH - frame.height) <= 1 ? max(0, measuredH - insets.top - insets.bottom) : content.height
        if !gridLayoutDirty && !gridHoldsForeign && lastGridSize == content.size && lastGridTrackH == trackHeight && lastGridInsets == insets
            && !items.contains(where: { ($0.kind == .grid && $0.gridLayoutDirty) || YGNodeIsDirty($0.yoga) }) {
            return lastGridExtent
        }
        let foreignBefore = Self.foreignLayouts
        var extent = CGSize.zero
        var lines: NNGridLines?, names: NNGridNames?
        if usesCpp {
            // A ratio item can transfer the row height back to its column. Using the rounded
            // frame here makes a 150 × 84.375 tile grow wider than its 150 pt track at 3×.
            let grid = NNGridEngine.timed { NNGridCpp(style: s, items: flow, contentWidth: content.width, exact: true, contentHeight: trackHeight, layout: true, grid: yoga) }
            (lines, names) = (grid.lines, grid.names) // (rtl: mirrored in absoluteOrigin)
            // rtl: columns from the right, each frame (and its area) mirrored in the content box
            let mirror = { (r: CGRect) in s.isRTL ? CGRect(x: content.width - r.maxX, y: r.minY, width: r.width, height: r.height) : r }
            for (i, item) in flow.enumerated() {
                let area = mirror(grid.areas[i])
                item.gridArea = area.size
                let placed = NNGridEngine.timed { NNGridCpp.place(item, frame: mirror(grid.frames[i]).offsetBy(dx: insets.left, dy: insets.top), area: area) }
                extent.height = max(extent.height, item.overflowBottom(item.applyLayout(origin: placed)))
                extent.width = max(extent.width, Self.gridRight(item, area: insets.left + area.maxX)) // (overflowing tracks: tw-safe-alignment)
            }
        } else {
            let grid = NNGridEngine.timed { NNGridLayout(style: s, items: flow, contentWidth: content.width, contentHeight: content.height, subgrid: subgridColumns, subgridRows: subgridRows) }
            let rtl = s.isRTL // columns from the right: each area mirrored in the content box
            (lines, names) = (grid.lines, grid.names) // (rtl: mirrored in absoluteOrigin)
            for (item, area) in zip(flow, grid.areas) {
                let mirrored = rtl ? CGRect(x: content.width - area.maxX, y: area.minY, width: area.width, height: area.height) : area
                item.gridArea = area.size
                let placed = NNGridEngine.timed { grid.place(item, in: mirrored.offsetBy(dx: insets.left, dy: insets.top), rtl: rtl) }
                extent.height = max(extent.height, item.overflowBottom(item.applyLayout(origin: placed)))
                extent.width = max(extent.width, Self.gridRight(item, area: insets.left + mirrored.maxX))
            }
        }
        lastGridLines = lines.flatMap { l in names.map { (l, $0) } }
        for item in items where item.isOutOfFlow {
            item.applyLayout(origin: item.isLegend ? layoutLegend(item, in: frame.size) : absoluteOrigin(item, in: frame.size, grid: s, lines: lines, names: names))
        }
        gridHoldsForeign = Self.foreignLayouts != foreignBefore
        gridLayoutDirty = false
        lastGridSize = content.size
        lastGridTrackH = trackHeight
        lastGridInsets = insets
        lastGridExtent = extent
        return extent
    }

    /// applyLayout for a container under size containment: its items in its own content root.
    @inline(never)
    private func applyContainedLayout(frame: CGRect, insets: UIEdgeInsets) -> CGSize {
        var extent = CGSize.zero
        var content = CGRect(origin: .zero, size: frame.size).inset(by: insets)
        // a fieldset's rendered legend in its top border; under `contain: size` its height leaves the legend out, and
        // the content starts below it (NNDocument.legendPadding)
        let legend = items.first(where: \.isLegend)
        var legendExtent: CGFloat = 0
        if let legend {
            legendExtent = legend.applyLayout(origin: layoutLegend(legend, in: frame.size))
            if sizeContainment.contains(.size), let s = owner?.style { content.origin.y += CGFloat(NNDocument.legendInset(s, legend)) }
        }
        _ = layoutContentRoot(width: max(content.width, 0), height: max(content.height, 0))
        for item in items {
            let bottom = item.overflowBottom(item === legend ? legendExtent : item.applyLayout(origin: item.floatSide != nil ? item.floatOrigin : content.origin))
            extent.height = max(extent.height, bottom)
            extent.width = max(extent.width, item.layoutFrame.maxX)
        }
        return extent
    }

    /// applyLayout for a text box: its atomic inlines where their placeholders are.
    @inline(never)
    private func applyAtomicsLayout() -> CGSize {
        var extent = CGSize.zero
        if !items.isEmpty, let text, let tv = view as? NNTextView { // atomic inlines where their placeholders are
            let content = tv.contentRect
            layoutAtomics(content.width, definite: true)
            for (item, origin) in zip(items, text.atomicOrigins(in: content)) {
                extent.height = max(extent.height, item.overflowBottom(item.applyLayout(origin: origin)))
                extent.width = max(extent.width, item.layoutFrame.maxX)
            }
        }
        return extent
    }

    /// A block container (not flex): its absolute items take static positions after the in-flow boxes before them.
    @inline(never)
    private func isBlockFlow() -> Bool { kind == .container && !(owner.map { ($0.style?.display ?? "").hasSuffix("flex") } ?? false) }

    /// Where applyLayout places `item` in block or flex flow (its origin offset).
    @inline(never)
    private func flowOrigin(_ item: NNBox, block: Bool, frame: CGRect, flowBottom: CGFloat?) -> CGPoint {
        // An ordinary block child uses Yoga's position without an offset.
        if block, !item.ownRoot, !item.isOutOfFlow,
           item.placement?.inlineAlign == nil, item.placement?.autoMarginsStretch != true { return .zero }
        var origin = CGPoint.zero
        if item.floatSide != nil { origin = item.floatOrigin } // placed by the float pass (DOM/NNFloats)
        else if item.isLegend { origin = layoutLegend(item, in: frame.size) }
        else if item.ownRoot { origin = layoutInInline(item, in: frame.size, flowBottom: flowBottom) }
        else if block, item.isOutOfFlow, let s = item.positionedStyle, let at = item.staticText.flatMap({ t in t.staticPoint(item.staticOffset, block: !s.inlineLevel).map { (t, $0) } }) {
            // met in a line of text: where the text before it ends on that line (an inline-level box), or below the
            // line (a block-level one after content; Blink's NGInlineLayoutAlgorithm) at the content's start edge, not
            // the line's `text-align`ed start: Yoga's own x (CSS 2.1 §10.3.7, a block's static position)
            let (t, (point, end)) = at
            if s[.top] == .keyword("auto"), s[.bottom] == .keyword("auto") {
                origin.y = t.layoutFrame.minY + point.y + CGFloat(YGNodeLayoutGetMargin(item.yoga, .top)) - CGFloat(YGNodeLayoutGetTop(item.yoga))
            }
            // (in an rtl paragraph its right margin edge, CSS 2.1 §10.3.7: Chrome goes by the paragraph's direction,
            // whatever the box's own)
            if s.inlineLevel, s[.left] == .keyword("auto"), s[.right] == .keyword("auto") {
                let m = { (e: YGEdge) in CGFloat(YGNodeLayoutGetMargin(item.yoga, e)) }
                origin.x = t.layoutFrame.minX + point.x - CGFloat(YGNodeLayoutGetLeft(item.yoga))
                    + (end ? -m(.right) - CGFloat(YGNodeLayoutGetWidth(item.yoga)) : m(.left))
            }
        } else if block, item.isOutOfFlow, let s = item.positionedStyle { // (an area's insets are not auto: DOM/NNAnchors)
            if let flowBottom, s[.top] == .keyword("auto"), s[.bottom] == .keyword("auto") { origin.y = flowBottom - edge(.top) }
            // an inline-level one starts a line there (CSS 2.1 §10.3.7): beside the floats (the float pass's band),
            // where `text-align` puts a zero-width inline; in rtl its right edge is there
            if s.inlineLevel, s[.left] == .keyword("auto"), s[.right] == .keyword("auto"), owner?.style != nil {
                origin.x = inlineStartX(item, width: frame.width, firstLine: flowBottom == nil) - CGFloat(YGNodeLayoutGetLeft(item.yoga))
            }
        }
        if item.isOutOfFlow, !item.ownRoot { let shift = autoMargins(item, in: frame.size); origin.x += shift.x; origin.y += shift.y }
        if block, item.isInFlow, item.placement?.inlineAlign != nil { origin.x += startShift(item, width: frame.width) }
        if block, item.isInFlow, item.placement?.autoMarginsStretch == true { origin.x += autoMarginShift(item, width: frame.width) }
        return origin
    }

    /// applyLayout's last step: the scroll content extent, rtl overflow, the list marker.
    @inline(never)
    private func finishLayout(frame: CGRect, insets: UIEdgeInsets, extent: CGSize) {
        // the scroll content: the items' extent plus the end padding and border, at least the box (only content that
        // overflows makes an overflow box scroll, as on the web; the box's own size plus its insets scrolled by them)
        view.contentExtent = CGSize(width: max(frame.width, extent.width + insets.right), height: max(frame.height, extent.height + insets.bottom))
        // a right-to-left scroll container's scrollable overflow runs leftwards (CSSOM View: scrollLeft 0 at its start,
        // negative towards its end): what its items put past its left padding edge (Android: NNBox.contentLeft). Only a
        // scroll container's view has a scroll view host: tested first, every other box skips the style reads (perf-drift-5)
        var left: CGFloat = 0
        if view.contentHost is UIScrollView, !isAnonymous, let s = owner?.style, s.isRTL, ["auto", "scroll"].contains(s[.overflowX].keyword ?? ""),
           owner?.props["$nnCarousel"] == nil { // (a carousel's offsets are its own: NNCarousel)
            for item in items { left = max(left, insets.left - item.layoutFrame.minX) }
        }
        view.contentLeftOverflow = left
        if let marker {
            marker.place(baseline: firstBaseline(insets) ?? insets.top + marker.ascent, boxWidth: frame.width)
            stackMarker(marker)
        }
    }

    /// Text boxes: lays the atomic inlines out for lines `available` wide (CSS 2.1 §10.3.9: shrink-to-fit, their max-content
    /// width up to the available width; their own width when they have one; their percentages against the line's width
    /// and the block's definite height, NNCalculateAtomicLayout) and gives the text their margin boxes and baselines
    /// (NNIntrinsic.inlineBaseline: an inline-block's last line, an inline-flex's first item; a replaced element's
    /// bottom margin edge; a control's text, `controlBaseline`). Their frames are applied at the origin meanwhile (the
    /// baselines are read from them); `applyLayout` places them on their lines.
    /// A shrink-to-fit measure (at most `maxWidth`) of text whose atomic inlines have percentage widths (full-calendar's
    /// `inline-flex w-full` pill content beside an absolutely positioned spinner): while the box is sized the percentage
    /// is cyclic and computes to auto (CSS Sizing 3 §5.2.1), so its line is the atomics' content widths; laid out at the
    /// width that gives, they resolve against it. nil when there is none, or the line does not fit (then: the width).
    private func fitContentWithPercentAtomics(_ maxWidth: CGFloat) -> CGSize? {
        guard !items.isEmpty, maxWidth < .greatestFiniteMagnitude,
              items.contains(where: { $0.owner?.style.map { NNDocument.isPercentLength($0[.width]) } == true }) else { return nil }
        layoutAtomics(.greatestFiniteMagnitude)
        guard let natural = text?.measure(maxWidth: .greatestFiniteMagnitude), natural.width <= maxWidth else { return nil }
        return natural
    }

    /// `definite`: the lines are as wide as `available` (the block's laid-out or fixed width), not at most that wide (a
    /// shrink-to-fit measure), which is what a ratio-only inline svg fills (`lineWidth`).
    func layoutAtomics(_ available: CGFloat, definite: Bool = false) {
        guard let text else { return }
        if atomicsWidth == available, atomicsDefinite == definite, !items.contains(where: { YGNodeIsDirty($0.yoga) }) { return }
        atomicsWidth = available
        atomicsDefinite = definite
        let line = available >= .greatestFiniteMagnitude ? Float.nan : Float(available)
        let blockHeight = atomicsBlockHeight.map { Float($0) } ?? .nan // a percentage height's containing block
        let sizes = items.map { item -> (width: CGFloat, height: CGFloat, baseline: CGFloat) in
            item.lineWidth = definite && !line.isNaN ? available : 0
            NNCalculateAtomicLayout(item.yoga, line, blockHeight)
            item.lineWidth = nil
            item.applyLayout()
            let m = { (e: YGEdge) in CGFloat(YGNodeLayoutGetMargin(item.yoga, e)) }
            let h = CGFloat(YGNodeLayoutGetHeight(item.yoga))
            // a replaced box's and a textarea's baseline on a line is its bottom margin edge (CSS 2.1 §10.8.1: Chrome's
            // textarea is an inline-block scroll container, even with `overflow: visible`; its first line is its baseline
            // only in baseline-aligned flex rows: controlBaseline)
            let replaced = item.kind == .image || item.hostedView is NNInlineSVGView || item.isTextArea
            let own = replaced ? h + m(.bottom) : item.controlBaseline(height: h) ?? NNIntrinsic.inlineBaseline(item) ?? h
            return (CGFloat(YGNodeLayoutGetWidth(item.yoga)) + m(.left) + m(.right), h + m(.top) + m(.bottom), own + m(.top))
        }
        text.setAtomics(sizes)
    }

    /// An absolute box whose containing block is an inline element of a line of this block (CSS 2.1 §10.1, `inlineBlock`):
    /// laid out as the only child of a Yoga root as large as that inline's padding box (NNTextLayout.containingBlock; no
    /// text: a point at the content's start), which its insets, percentages and auto margins resolve against; on an axis
    /// whose insets are both auto it sits at its static position (where it is met on its line, as a block's absolute
    /// boxes do). Returns the origin `applyLayout(origin:)` places it at, in this box's coordinates.
    /// `foreignBlock`: the same against that box's padding box, from its last layout (in this box's coordinates).
    /// The rendered legend (`isLegend`): laid out in the fieldset's content width as in block flow (shrink-to-fit, its
    /// margins: auto ones centre it or push it to the end; at the inline start: the right in an rtl fieldset), its border box centred on the block-start border when the
    /// border is the thicker, else at the border edge (HTML §15.3.13; the fieldset's padding starts below it:
    /// NNDocument.resolveLegends). The border and background then start at the legend's middle, the border line
    /// interrupted under it (NNBoxView.legendCut). Android: NNBox.layoutLegend.
    private func layoutLegend(_ item: NNBox, in size: CGSize) -> CGPoint {
        let width = max(0, size.width - edge(.left) - edge(.right))
        let root = item.inlineRoot ?? YGNodeNewWithConfig(NNYoga.config)
        if item.inlineRoot == nil { item.inlineRoot = root }
        if YGNodeGetOwner(item.yoga) != root {
            if let owner = YGNodeGetOwner(item.yoga) { YGNodeRemoveChild(owner, item.yoga) }
            YGNodeInsertChild(root, item.yoga, 0)
        }
        YGNodeStyleSetWidth(root, Float(width))
        YGNodeStyleSetDirection(root, YGNodeStyleGetDirection(yoga)) // an rtl fieldset's legend sits on the right
        YGNodeCalculateLayout(root, Float(width), .nan, .LTR)
        let border = CGFloat(owner?.style?[.borderTopWidth].number ?? 0)
        let height = CGFloat(YGNodeLayoutGetHeight(item.yoga)), x = edge(.left) + CGFloat(YGNodeLayoutGetLeft(item.yoga))
        let top = max(0, (border - height) / 2)
        view.legendCut = NNBoxView.LegendCut(top: max(0, top + height / 2 - border / 2), from: x, to: x + CGFloat(YGNodeLayoutGetWidth(item.yoga)))
        return CGPoint(x: edge(.left), y: top - CGFloat(YGNodeLayoutGetTop(item.yoga)))
    }

    /// The containing block of an inline split around blocks (CSS 2.1 §10.1 4.1 as Blink: from its first fragment's start
    /// and top to its last one's end and bottom), when its parts are in more than one of this box's texts: its pieces in
    /// order are its parts' line fragments (a part without a line has none) and its blocks (each one fragment, as
    /// Blink's block-in-inline); where Yoga put them (a later part's text is placed after an absolute box met in an
    /// earlier one).
    private func splitContainingBlock(_ id: Int, for item: NNBox, alone: Bool = false) -> CGRect? {
        var e = item.owner?.parent
        while let x = e, x.id != id { e = x.parent }
        guard let el = e, let pieces = el.split?.pieces else { return nil }
        func frame(_ t: NNBox) -> CGRect {
            CGRect(x: CGFloat(YGNodeLayoutGetLeft(t.yoga)), y: CGFloat(YGNodeLayoutGetTop(t.yoga)),
                   width: CGFloat(YGNodeLayoutGetWidth(t.yoga)), height: CGFloat(YGNodeLayoutGetHeight(t.yoga)))
        }
        var frags: [(first: CGRect, last: CGRect, rtl: Bool)] = []
        for b in items {
            if b.isAnonymous, let t = b.text, t.inlineBoxes.contains(where: { $0.element == id }) {
                let r = frame(b)
                guard let f = t.containingFragments(of: id, in: CGRect(origin: .zero, size: r.size)) else { continue }
                frags.append((f.first.offsetBy(dx: r.minX + f.shift.x, dy: r.minY + f.shift.y), f.last.offsetBy(dx: r.minX + f.shift.x, dy: r.minY + f.shift.y), f.rtl))
            } else if let o = b.owner, !b.isAnonymous, pieces.contains(where: { $0 === o }) {
                let r = frame(b)
                frags.append((r, r, false))
            }
        }
        guard frags.count > (alone ? 0 : 1), let a = frags.first, let z = frags.last else { return nil }
        let rtl = a.rtl || z.rtl
        let minX = rtl ? z.last.minX : a.first.minX, maxX = rtl ? a.first.maxX : z.last.maxX
        return CGRect(x: minX, y: a.first.minY, width: max(0, maxX - minX), height: max(0, z.last.maxY - a.first.minY))
    }

    /// The owner's style with the insets, sizes and margins an anchor placed (DOM/NNAnchors): what an absolute box's own
    /// placement reads (its Yoga style has them already: NNDocument.sync).
    var positionedStyle: NNComputedStyle? {
        guard let el = owner, let s = el.style else { return nil }
        return NNAnchors.used(el, s)
    }

    private func layoutInInline(_ item: NNBox, in size: CGSize, flowBottom: CGFloat?) -> CGPoint {
        guard let s = item.positionedStyle else { return .zero }
        let text = item.staticText.flatMap { t -> (NNBox, CGRect)? in
            guard let id = item.inlineBlock, let layout = t.text, let tv = t.view as? NNTextView, !t.layoutFrame.isNull,
                  let r = layout.containingBlock(of: id, in: tv.contentRect) else { return nil }
            // a split inline (NNDocument.splitPieces): from its first part's first fragment to its last part's last one
            if let spans = splitContainingBlock(id, for: item) { return (t, spans) }
            return (t, r.offsetBy(dx: t.layoutFrame.minX, dy: t.layoutFrame.minY))
        }
        var foreign = item.foreignBlock.flatMap { b in item.foreignSplit.map { foreignSplitBlock(b, $0, for: item) } ?? foreignPaddingBox(b, initial: item.placement) }
        // a grid container's: the grid area of the box's grid-placement properties (Grid §9.1, for descendants too: an
        // absolute box in a grid item with `grid-column: 1 / 2` against the `relative` grid), lines as absoluteOrigin's
        if let pad = foreign, item.foreignSplit == nil, let b = item.foreignBlock, let grid = b.lastGridLines, let gs = b.owner?.style,
           gs.display == "grid" || gs.display == "inline-grid" {
            let (lines, names) = grid
            let p = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(b.yoga, e)) }
            let content = CGRect(x: pad.minX + p(.left), y: pad.minY + p(.top), width: max(0, pad.width - p(.left) - p(.right)), height: max(0, pad.height - p(.top) - p(.bottom)))
            let (c0, c1) = names.lines(s, column: true), (r0, r1) = names.lines(s, column: false)
            var (x0, x1) = lines.edges(c0, c1, column: true)
            let (y0, y1) = lines.edges(r0, r1, column: false)
            if gs.isRTL { (x0, x1) = (x1.map { content.width - $0 }, x0.map { content.width - $0 }) }
            let minX = x0.map { content.minX + $0 } ?? pad.minX, maxX = x1.map { content.minX + $0 } ?? pad.maxX
            let minY = y0.map { content.minY + $0 } ?? pad.minY, maxY = y1.map { content.minY + $0 } ?? pad.maxY
            foreign = CGRect(x: minX, y: minY, width: max(0, maxX - minX), height: max(0, maxY - minY))
        }
        let cb = text?.1 ?? foreign ?? CGRect(x: edge(.left), y: flowBottom ?? edge(.top), width: 0, height: 0)
        if text == nil, item.foreignBlock != nil { Self.foreignLayouts &+= 1 }
        let root = item.inlineRoot ?? YGNodeNewWithConfig(NNYoga.config)
        if item.inlineRoot == nil { item.inlineRoot = root; YGNodeStyleSetPositionType(root, .relative) }
        if YGNodeGetOwner(item.yoga) != root {
            if let owner = YGNodeGetOwner(item.yoga) { YGNodeRemoveChild(owner, item.yoga) }
            YGNodeInsertChild(root, item.yoga, 0)
        }
        YGNodeStyleSetDirection(root, YGNodeStyleGetDirection(yoga))
        YGNodeStyleSetWidth(root, Float(cb.width))
        YGNodeStyleSetHeight(root, Float(cb.height))
        var origin = cb.origin
        let auto = NNStyleValue.keyword("auto")
        let autoY = s[.top] == auto && s[.bottom] == auto, autoX = s[.left] == auto && s[.right] == auto
        // both horizontal insets auto: its shrink-to-fit width is in the space from its static position to the containing
        // block's end (CSS 2.1 §10.3.7 rule 3; a block container's block-level static x, its content's start edge,
        // known before the layout: the right one in rtl), as a left (rtl: right) offset, its percentages still of the
        // block (Chrome: two 20 px floats in an absolute box whose 33 px grid area starts 7 px after it sit side by side)
        let fromStatic = text == nil && foreign != nil && autoX && s.inlineLevel != true
            && !["flex", "inline-flex", "grid", "inline-grid"].contains(owner?.style?.display ?? "")
        let rtlStatic = owner?.style?.isRTL == true
        if autoX {
            YGNodeStyleSetPosition(item.yoga, .left, fromStatic && !rtlStatic ? Float(edge(.left) - cb.minX) : .nan)
            YGNodeStyleSetPosition(item.yoga, .right, fromStatic && rtlStatic ? Float(cb.maxX - (size.width - edge(.right))) : .nan)
        }
        YGNodeCalculateLayout(root, Float(cb.width), Float(cb.height), .LTR)
        if autoX || autoY {
            let p = staticOrigin(item, in: size, flowBottom: flowBottom)
            if autoY { origin.y = p.y - CGFloat(YGNodeLayoutGetTop(item.yoga)) }
            if autoX { origin.x = p.x - CGFloat(YGNodeLayoutGetLeft(item.yoga)) }
        }
        let shift = autoMargins(item, in: cb.size, block: CGRect(origin: .zero, size: cb.size))
        return CGPoint(x: origin.x + shift.x, y: origin.y + shift.y)
    }

    /// The static position (CSS 2.1 §10.3.7, §10.6.4) of an absolute box laid out in a root of its own (`layoutInInline`:
    /// Yoga places the others), as it is laid out: its border box's origin in this box's (`size`) coordinates. In a flex
    /// container as its sole flex item (Flexbox §4.1: justify-content and align-self, mapped as NNYoga maps them, the
    /// distributed ones as Yoga's fallbacks); in block flow where it is met: after the text before it on its line
    /// (`staticText`; a block-level one below that line), else below the in-flow boxes before it (`flowBottom`), at the
    /// content's start edge (the right one in rtl), an inline-level one where `text-align` puts it. Android: NNBox.staticOrigin.
    private func staticOrigin(_ item: NNBox, in size: CGSize, flowBottom: CGFloat?) -> CGPoint {
        let m = { (e: YGEdge) in CGFloat(YGNodeLayoutGetMargin(item.yoga, e)) }
        let w = CGFloat(YGNodeLayoutGetWidth(item.yoga)) + m(.left) + m(.right), h = CGFloat(YGNodeLayoutGetHeight(item.yoga)) + m(.top) + m(.bottom)
        let left = edge(.left), top = edge(.top), right = size.width - edge(.right), bottom = size.height - edge(.bottom)
        let ps = owner?.style, rtl = ps?.isRTL == true
        if let ps, ps.display == "flex" || ps.display == "inline-flex" {
            let dir = ps[.flexDirection].keyword ?? "row", row = dir.hasPrefix("row")
            var main: CGFloat = switch NNYoga.flexJustify(ps) ?? "normal" {
            case "center", "space-around", "space-evenly": 0.5
            case "flex-end", "end": 1
            default: 0
            }
            let selfAlign = item.owner?.style?[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 }
            var cross: CGFloat = switch NNYoga.unsafe(selfAlign ?? ps[.alignItems].keyword ?? "normal") {
            case "center": 0.5
            case "flex-end", "end", "self-end": 1
            default: 0
            }
            if dir.hasSuffix("reverse") { main = 1 - main }
            if ps[.flexWrap].keyword == "wrap-reverse" { cross = 1 - cross }
            let fx = row ? main : cross, fy = row ? cross : main
            return CGPoint(x: left + (right - left - w) * (rtl ? 1 - fx : fx) + m(.left), y: top + (bottom - top - h) * fy + m(.top))
        }
        let s = item.owner?.style, inline = s?.inlineLevel == true
        let found = item.staticText.flatMap { t in t.staticPoint(item.staticOffset, block: !inline).map { (CGPoint(x: t.layoutFrame.minX + $0.point.x, y: t.layoutFrame.minY + $0.point.y), $0.end) } }
        let at = found?.0
        let x = inline ? found.map { $0.1 ? $0.0.x - w + m(.left) : $0.0.x + m(.left) } ?? inlineStartX(item, width: size.width) : rtl ? right - w + m(.left) : left + m(.left)
        // (a button's content is centred: NNYoga.Placement.centersContent)
        let centred = at == nil && flowBottom == nil && placement?.centersContent == true
        return CGPoint(x: x, y: centred ? top + (bottom - top - h) / 2 + m(.top) : (at?.y ?? flowBottom ?? top) + m(.top))
    }

    /// An inline-level absolute box's static x when it starts a line in this block (CSS 2.1 §10.3.7): beside the floats
    /// (the float pass's band), where `text-align` puts a zero-width inline; in rtl its right edge is there. Its border
    /// box's left, in this box's (`width` wide) coordinates.
    /// An inline-level box alone on its line (NNYoga.Placement.inlineAlign) wider than the line overflows its end edge,
    /// start-aligned whatever text-align says (CSS Text 3 §7.1; Yoga's alignSelf centres or end-aligns it past the start:
    /// a 300 px inline-block centred at -50 in a 200 px block, Chrome 0): how far it moves there.
    private func startShift(_ item: NNBox, width: CGFloat) -> CGFloat {
        let ml = CGFloat(YGNodeLayoutGetMargin(item.yoga, .left)), mr = CGFloat(YGNodeLayoutGetMargin(item.yoga, .right))
        let x = CGFloat(YGNodeLayoutGetLeft(item.yoga)) - ml, w = CGFloat(YGNodeLayoutGetWidth(item.yoga)) + ml + mr
        let left = edge(.left), right = width - edge(.right)
        guard w > right - left + 0.5 else { return 0 }
        return owner?.style?.isRTL == true ? right - (x + w) : left - x
    }

    /// A stretched `mx-auto` block (NNYoga.Placement.autoMarginsStretch) its max-width keeps narrower than the content box:
    /// where its auto side margins put it, centred for both (CSS 2.1 §10.3.3; Chrome 157: a `max-w-[400px] mx-auto` block
    /// at 150 in a 700 px inline-block; Yoga's stretch leaves it at the start). The Kotlin twin's autoMarginShift.
    private func autoMarginShift(_ item: NNBox, width: CGFloat) -> CGFloat {
        guard let s = item.owner?.style else { return 0 }
        let left = edge(.left), free = width - edge(.right) - left - CGFloat(YGNodeLayoutGetWidth(item.yoga))
        let rtl = owner?.style?.isRTL == true
        let start = rtl ? free : 0
        // Yoga measures the relative inset in the child's direction, then positions from the parent's start.
        // When those disagree, reverse the offset already in the frame.
        let correction = rtl != s.isRTL && s[.position].keyword == "relative"
            ? -2 * (CGFloat(YGNodeLayoutGetLeft(item.yoga)) - left - start) : 0
        guard free > 0.5 else { return correction }
        let autoLeft = s[.marginLeft] == .keyword("auto"), autoRight = s[.marginRight] == .keyword("auto")
        let marginLeft = autoLeft && autoRight ? free / 2 : autoLeft ? free : 0
        return marginLeft - start + correction
    }

    /// `firstLine`: nothing in flow before it, its line is the block's first, which `text-indent` indents on its start side
    /// (CSS Text 3 §8.1; WPT text-indent-with-absolute-pos-child), unless `hanging` leaves that line alone (WPT
    /// text-indent-abspos-hanging-001). The Kotlin twin's inlineStartX.
    private func inlineStartX(_ item: NNBox, width: CGFloat, firstLine: Bool = false) -> CGFloat {
        var band = item.staticBand ?? (edge(.left), width - edge(.right))
        let cs = owner?.style, rtl = cs?.isRTL == true
        if firstLine, let cs, cs[.textIndent] != .number(0), cs[.textIndentLines].keyword != "hanging" {
            let t = NNInlineContent.textIndent(cs[.textIndent]), indent = t.px + t.percent * max(0, width - edge(.left) - edge(.right)) / 100
            if rtl { band.1 -= indent } else { band.0 += indent }
        }
        let f: CGFloat = switch cs?[.textAlign].keyword ?? "start" {
        case "left": 0
        case "right": 1
        case "center": 0.5
        case "end": rtl ? 0 : 1
        default: rtl ? 1 : 0
        }
        let point = band.left + (band.right - band.left) * f // its margin edge (border box: after the margin)
        return rtl ? point - CGFloat(YGNodeLayoutGetMargin(item.yoga, .right)) - CGFloat(YGNodeLayoutGetWidth(item.yoga))
            : point + CGFloat(YGNodeLayoutGetMargin(item.yoga, .left))
    }

    /// A split inline's containing block in `block`, an ancestor box (`foreignSplit`), in this box's coordinates.
    private func foreignSplitBlock(_ block: NNBox, _ id: Int, for item: NNBox) -> CGRect? {
        var at = CGPoint.zero, b: NNBox? = self
        while let c = b, c !== block {
            guard !c.layoutFrame.isNull else { return nil }
            at.x += c.layoutFrame.minX; at.y += c.layoutFrame.minY
            b = c.parentBox
        }
        guard b != nil, let r = block.splitContainingBlock(id, for: item, alone: true) else { return nil }
        return r.offsetBy(dx: -at.x, dy: -at.y)
    }

    /// An ancestor box's padding box in this box's coordinates (its own and the boxes' between laid out), nil when it
    /// is not one.
    /// `initial`: the item's placement when `block` is the root's box standing for the initial containing block
    /// (NNYoga.Placement.initialBlock): the viewport at the root's origin (at the top of this box's tree when the root
    /// is not above it: a tree laid out apart, an overlay's).
    private func foreignPaddingBox(_ block: NNBox, initial place: NNYoga.Placement? = nil) -> CGRect? {
        var at = CGPoint.zero, b: NNBox? = self
        while let c = b, c !== block {
            guard !c.layoutFrame.isNull else { return nil }
            at.x += c.layoutFrame.minX; at.y += c.layoutFrame.minY
            b = c.parentBox
        }
        if let place, place.initialBlock, b == nil || block.parentBox == nil {
            let top = b.map { CGPoint(x: at.x + $0.layoutFrame.minX, y: at.y + $0.layoutFrame.minY) } ?? at
            return CGRect(x: -top.x, y: -top.y, width: place.viewportWidth, height: place.viewportHeight)
        }
        guard b != nil, !block.layoutFrame.isNull else { return nil }
        let s = block.owner?.style
        let w = { (p: NNProp) in CGFloat(s?[p].number ?? 0) }
        return CGRect(x: w(.borderLeftWidth) - at.x, y: w(.borderTopWidth) - at.y,
                      width: max(block.layoutFrame.width - w(.borderLeftWidth) - w(.borderRightWidth), 0),
                      height: max(block.layoutFrame.height - w(.borderTopWidth) - w(.borderBottomWidth), 0))
    }

    /// The static position of an absolute box met at `offset` in this text box's text, in its border box: the end of
    /// the text before it on its line, at the line's top; `block` (a block-level box): the next line's top when that
    /// line has content before it (its x is the container's content start, not this: the caller keeps Yoga's). nil
    /// before a layout.
    /// `end`: an inline-level box's right edge goes at the point (NNTextLayout.staticPoint: a right-to-left paragraph's).
    func staticPoint(_ offset: Int, block: Bool) -> (point: CGPoint, end: Bool)? {
        guard kind == .text, let text, let tv = view as? NNTextView, !layoutFrame.isNull else { return nil }
        let content = tv.contentRect
        guard let p = text.staticPoint(at: offset, in: content) else { return (CGPoint(x: content.minX, y: content.minY), false) }
        return block && p.before > 0.01 ? (CGPoint(x: p.lineStart, y: p.bottom), false) : (CGPoint(x: p.x, y: p.top), p.end)
    }

    /// A form control's baseline from its border box's top, as Chrome's: a field's, a select's or a button's text,
    /// centered in it; a textarea's first line, at the top of its content box (nil: a checkbox or a radio, whose
    /// baseline is its border box's bottom, Yoga's own; other boxes). Atomic inlines on their lines and `items-baseline`
    /// rows (nnBaselineBox) align with it.
    func controlBaseline(height: CGFloat) -> CGFloat? {
        guard isTextControl, let control = hostedView as? NNFormControl, let s = owner?.style else { return nil }
        guard owner?.tag == "textarea" else { return (height + 0.71 * CGFloat(s.fontSize)) / 2 }
        return CGFloat((s[.paddingTop].number ?? 0) + (s[.borderTopWidth].number ?? 0))
            + NNTextLayout.metrics(control.font, s.lineHeightPx.map { CGFloat($0) }).above
    }
    var isTextArea: Bool { kind == .hosted && !isAnonymous && owner?.tag == "textarea" }
    private var isTextControl: Bool { kind == .hosted && hostedView is NNFormControl && !(hostedView is NNCheckControl) }

    /// Text boxes, tables, form controls but checkboxes and radios, and inline-blocks alone on their lines have a baseline
    /// callback (nnBaselineBox); Yoga's own baseline of the others is their first child's, or their bottom edge.
    private func updateBaselineFunc() {
        let own = lineBox != nil || kind == .text || kind == .table || kind == .grid || isTextControl || (kind == .container && !sizeContainment.isEmpty)
        if own != YGNodeHasBaselineFunc(yoga) { YGNodeSetBaselineFunc(yoga, own ? nnBaselineBox : nil) }
    }

    /// A grid's first baseline from its border box's top at border-box size `width` × `height` (Grid §10.7): its first
    /// row's first baseline-aligned item's, else that row's first item's (nn_grid.cpp; the item's own baseline, NNGridCpp's
    /// measure callback). Nil: a subgrid engine grid (NNGridLayout: Yoga's bottom edge), no items, layout containment.
    func gridBaseline(width: CGFloat, height: CGFloat) -> CGFloat? {
        guard kind == .grid, let s = gridStyle, owner?.style?.containment.contains(.layout) != true else { return nil }
        let flow = items.filter { !$0.isOutOfFlow }
        guard !flow.isEmpty, NNGridEngine.usesCpp(s, items: flow, subgrid: subgridColumns) else { return nil }
        let e = { (edge: YGEdge) in CGFloat(YGNodeLayoutGetPadding(self.yoga, edge) + YGNodeLayoutGetBorder(self.yoga, edge)) }
        let content = CGSize(width: max(0, width - e(.left) - e(.right)), height: max(0, height - e(.top) - e(.bottom)))
        let grid = NNGridEngine.timed { NNGridCpp(style: s, items: flow, contentWidth: content.width, exact: true, contentHeight: content.height, layout: true, grid: yoga, baseline: true) }
        return grid.firstBaseline.map { e(.top) + $0 }
    }

    /// A size-contained container keeps its content's first baseline (size containment does not suppress it, CSS Contain
    /// 2 §3.1; Chrome 156: an `items-baseline` row aligns on the text inside, WPT contain-size-block-001): its content
    /// root's first in-flow child's, laid out at the box's content `width` (a `size`-contained box's measure does not lay
    /// its content out), below `top` (its top padding and border). Nil: none (layout containment: no baseline, Yoga's
    /// bottom edge; no content).
    func containedBaseline(top: Float, width: CGFloat) -> Float? {
        guard kind == .container, !sizeContainment.isEmpty, let root = contentRoot, owner?.style?.containment.contains(.layout) != true else { return nil }
        var top = top
        // a `size`-contained fieldset's content starts below its rendered legend (NNDocument.legendPadding), laid out
        // here as its layout will (WPT contain-size-fieldset-004)
        if sizeContainment.contains(.size), let s = owner?.style, let legend = items.first(where: \.isLegend) {
            _ = layoutLegend(legend, in: CGSize(width: width + edge(.left) + edge(.right), height: 0))
            top += NNDocument.legendInset(s, height: YGNodeLayoutGetHeight(legend.yoga), marginBottom: YGNodeLayoutGetMargin(legend.yoga, .bottom))
        }
        _ = layoutContentRoot(width: max(width, 0), height: nil)
        return nnChildBaseline(root).map { top + $0 }
    }

    /// A text box's first (or last) line's baseline, in its coordinates (after a layout).
    func textBaseline(last: Bool) -> CGFloat? {
        guard kind == .text, let text else { return nil }
        let insets = UIEdgeInsets(top: edge(.top), left: edge(.left), bottom: edge(.bottom), right: edge(.right))
        let width = layoutFrame.width - insets.left - insets.right
        return (last ? text.lastBaseline(width: width) : text.firstBaseline(width: width)).map { insets.top + $0 }
    }

    /// The baseline of the box's first line of text (its own text, else the first in-flow child box's: a flex or grid
    /// container's first item with one, CSS Align 3 §9.1), in its coordinates; nil without text.
    private func firstBaseline(_ insets: UIEdgeInsets) -> CGFloat? {
        if kind == .text, let text { return text.firstBaseline(width: layoutFrame.width - insets.left - insets.right).map { insets.top + $0 } }
        guard kind == .container || kind == .grid else { return nil }
        for item in items where !item.isOutOfFlow {
            let edges = UIEdgeInsets(top: item.edge(.top), left: item.edge(.left), bottom: item.edge(.bottom), right: item.edge(.right))
            // an inline-block alone on its line: where its line box's baseline is (its last line's for a block
            // container, CSS 2.1 §10.8.1), not its own first line (list-and-block-in-inline)
            if let b = item.lineBox != nil ? NNIntrinsic.lineBaseline(item) : item.firstBaseline(edges) { return item.layoutFrame.minY + b }
        }
        return nil
    }

    /// A grid item's right edge for its grid's scroll extent: its frame's, but at its area's edge when it passes that by
    /// less than a device pixel. The item is a Yoga root of its own, its size rounded to the pixel grid apart from its
    /// origin: under a fractional track the last column ends up to half a pixel past the content edge, which is no
    /// overflow (Chrome: scrollWidth == clientWidth) but was a sideways scroll range (tw-safe-alignment-skeptic).
    static func gridRight(_ item: NNBox, area: CGFloat) -> CGFloat {
        let right = item.layoutFrame.maxX
        return right > area && right - area < 1 / CGFloat(NNYoga.scale) ? area : right
    }

    /// Sets the frame (superview coordinates) without Yoga: table row groups and rows are placed by their table.
    func place(_ frame: CGRect) {
        let (o, z) = (frame.origin, frame.size)
        guard o.x.isFinite && o.y.isFinite && z.width.isFinite && z.height.isFinite else { return place(notFinite(frame)) }
        guard frame != layoutFrame else { return }
        layoutFrame = frame
        // bounds + center instead of frame: the layer may carry a transform
        view.bounds = CGRect(origin: .zero, size: frame.size)
        view.center = CGPoint(x: frame.midX + hostOffset.x + loopShift.x, y: frame.midY + hostOffset.y + loopShift.y)
        // under a parent's perspective or 3D context, the offset is in the matrix (NNTransform.context)
        if NNTransform.affectsChildren(parentBox?.view.style) { view.setNeedsLayout() }
    }

    /// Absolute boxes laid out against a `foreignBlock` so far: a table cell whose placement lays one out is not
    /// skipped when its size stays (NNTablePart.holdsForeign).
    static var foreignLayouts = 0
    #if DEBUG
    private static var reportedNotFinite = false
    #endif
    /// A frame a layout bug left NaN or infinite (a Yoga node no box laid out) with those values 0: Core Animation throws
    /// on such geometry (CALayerInvalidGeometry), which would end the app.
    private func notFinite(_ f: CGRect) -> CGRect {
        let (x, y, w, h) = (f.origin.x, f.origin.y, f.size.width, f.size.height)
        #if DEBUG
        if !Self.reportedNotFinite {
            Self.reportedNotFinite = true
            NSLog("next-native: a box of <%@ class=\"%@\"> was laid out at %@ (a layout bug); placed with 0 instead (reported once)",
                  owner?.tag ?? "?", owner?.className ?? "", "\(f)")
        }
        #endif
        return CGRect(x: x.isFinite ? x : 0, y: y.isFinite ? y : 0, width: w.isFinite ? w : 0, height: h.isFinite ? h : 0)
    }

    /// Absolutely positioned items of a grid take no grid area: they are placed by their insets against the container's
    /// padding box (shadcn's dialog close button, `absolute top-2 right-2` in a `grid` popup).
    var isOutOfFlow: Bool {
        if floatSide != nil || isLegend { return true } // a float: not in the block flow (its margins collapse with nothing)
        guard !isAnonymous, let p = owner?.style?[.position].keyword else { return false }
        return p == "absolute" || p == "fixed"
    }

    /// Laid out in its container's flow: not absolute or fixed, not `display: none`.
    var isInFlow: Bool { !isOutOfFlow && (isAnonymous || owner?.style?.display != "none") }

    /// The margin edge below this in-flow box in its container's flow, from the last layout: where an absolute or
    /// fixed box after it has its static position in block flow. A box the margins collapse through sits below the
    /// margins above it already: the strut of those adjoining up to it ends `strutBelow` below its top (Chrome: the last
    /// border edge plus the margin strut; WPT margin-collapse-012).
    var flowBottom: CGFloat {
        if collapsesThrough, !isAnonymous, lineBox == nil { return layoutFrame.maxY + strutBelow }
        let margin = isAnonymous || lineBox != nil ? nil : collapsedBottom?.value
        return layoutFrame.maxY + (margin ?? CGFloat(YGNodeLayoutGetMargin(yoga, .bottom)))
    }

    /// A fixed box in the fixed layer: the box it would be laid out in and the in-flow item before it there (its
    /// static position, NNPositioning.placeStatic).
    weak var staticParent: NNBox?
    weak var staticAfter: NNBox?
    /// A `position: fixed` box placed in the fixed layer (or the top layer); a fixed box placed in a container (its
    /// containing block: a transform or containment, NNDocument.fixedContainers; an overlay) paints as an absolute one
    /// there (NNStacking.note).
    var inFixedLayer = false
    /// A root laid out apart from the document (the fixed layer's, the top layer's, a presented overlay's) that places
    /// the floats in its items itself (NNFloats.Pass.run(layer:)): the document's float pass leaves them.
    var floatScope = false

    /// An absolutely positioned child of a grid container (Grid §9.1, §10.2): its containing block is the grid area its
    /// lines give (`lines`, either engine's; a side that is auto is the padding edge; an rtl grid: the padding box); percentages and both insets set (`inset-0`, `top-0 bottom-0`) size it against that area; on an axis with
    /// both insets auto it sits at its static position, aligned in that area as the area's sole item by `justify-self` /
    /// `align-self` (start, center, end; auto margins are 0 there, CSS 2.1 §10.3.7: Chrome; WPT positioned-grid-items-024).
    /// Its margins are outside its border box.
    /// A grid that is not its containing block (static, no transform or containment): its lines do not apply (§9.1);
    /// its insets resolve against the containing block's padding box (the nearest positioned ancestor's) and its static
    /// position is aligned in the grid's content box (§9.2; Chrome).
    private func absoluteOrigin(_ item: NNBox, in size: CGSize, grid gs: NNComputedStyle, lines: NNGridLines?, names: NNGridNames?) -> CGPoint {
        let b = { (e: YGEdge) in CGFloat(YGNodeLayoutGetBorder(self.yoga, e)) }
        let pad = CGRect(x: b(.left), y: b(.top), width: size.width - b(.left) - b(.right), height: size.height - b(.top) - b(.bottom))
        let s = item.isAnonymous ? nil : item.positionedStyle
        let isBlock = formsContainingBlock
        var cb = isBlock ? pad : containingBlockPaddingBox()
        if isBlock, let lines, let names, let s {
            let content = CGPoint(x: edge(.left), y: edge(.top))
            let (c0, c1) = names.lines(s, column: true), (r0, r1) = names.lines(s, column: false)
            var (x0, x1) = lines.edges(c0, c1, column: true)
            let (y0, y1) = lines.edges(r0, r1, column: false)
            // an rtl grid's columns run from the right: its lines mirrored in the content box (CSS Grid 2 §9.1; an auto
            // line is the padding edge on its own side, the start's right; WPT grid-abspos-staticpos-*-rtl-*)
            if gs.isRTL {
                let width = max(0, size.width - edge(.left) - edge(.right))
                (x0, x1) = (x1.map { width - $0 }, x0.map { width - $0 })
            }
            let minX = x0.map { content.x + $0 } ?? pad.minX, maxX = x1.map { content.x + $0 } ?? pad.maxX
            let minY = y0.map { content.y + $0 } ?? pad.minY, maxY = y1.map { content.y + $0 } ?? pad.maxY
            cb = CGRect(x: minX, y: minY, width: max(0, maxX - minX), height: max(0, maxY - minY))
        }
        let area = isBlock ? cb : CGRect(x: edge(.left), y: edge(.top), width: max(0, size.width - edge(.left) - edge(.right)),
                                         height: max(0, size.height - edge(.top) - edge(.bottom)))
        func px(_ v: NNStyleValue?, _ basis: CGFloat) -> CGFloat? {
            switch v {
            case .number(let n)?: return CGFloat(n)
            case .percent(let p)?: return CGFloat(p) / 100 * basis
            default: return nil
            }
        }
        let l = px(s?[.left], cb.width), r = px(s?[.right], cb.width), t = px(s?[.top], cb.height), bt = px(s?[.bottom], cb.height)
        func percent(_ p: NNProp) -> Bool { if case .percent? = s?[p] { return true }; return false }
        let stretchX = l != nil && r != nil && s?[.width].number == nil && !percent(.width)
        let stretchY = t != nil && bt != nil && s?[.height].number == nil && !percent(.height)
        let ownerW = stretchX ? cb.width - l! - r! : percent(.width) ? cb.width : nil
        let ownerH = stretchY ? cb.height - t! - bt! : percent(.height) ? cb.height : nil
        YGNodeCalculateLayout(item.yoga, ownerW.map { Float($0) } ?? .nan, ownerH.map { Float($0) } ?? .nan, .LTR)
        let w = CGFloat(YGNodeLayoutGetWidth(item.yoga)), h = CGFloat(YGNodeLayoutGetHeight(item.yoga))
        let margin = { (e: YGEdge) in CGFloat(YGNodeLayoutGetMargin(item.yoga, e)) } // auto: 0
        let (ml, mr, mt, mb) = (margin(.left), margin(.right), margin(.top), margin(.bottom))
        /// The static position on one axis: the margin box aligned in the area.
        func aligned(_ start: CGFloat, _ length: CGFloat, _ size: CGFloat, _ m0: CGFloat, _ m1: CGFloat, _ keyword: String, rtl: Bool) -> CGFloat {
            var at: CGFloat // 0 start, 0.5 center, 1 end
            switch keyword {
            case "center": at = 0.5
            case "end", "flex-end", "self-end", "last baseline": at = 1
            case "right": at = 1 // (physical: the area's x runs left to right in an rtl grid too; CSS Box Alignment 3 §4.1)
            case "left": at = 0
            default: at = 0
            }
            if rtl, keyword != "left", keyword != "right" { at = 1 - at }
            return start + m0 + (length - size - m0 - m1) * at
        }
        let justify = NNYoga.unsafe(s?[.justifySelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? gs[.justifyItems].keyword ?? "normal")
        let align = NNYoga.unsafe(s?[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? gs[.alignItems].keyword ?? "normal")
        let x = l.map { cb.minX + $0 + ml } ?? r.map { cb.maxX - $0 - mr - w }
            ?? aligned(area.minX, area.width, w, ml, mr, justify, rtl: gs.isRTL)
        let y = t.map { cb.minY + $0 + mt } ?? bt.map { cb.maxY - $0 - mb - h }
            ?? aligned(area.minY, area.height, h, mt, mb, align, rtl: false)
        return CGPoint(x: x - CGFloat(YGNodeLayoutGetLeft(item.yoga)), y: y - CGFloat(YGNodeLayoutGetTop(item.yoga)))
    }

    /// The padding box of this box's nearest ancestor that is the containing block of absolute descendants (positioned,
    /// transformed, contained: NNStacking.isContainingBlock; `fixed`: of fixed ones, transformed or contained), else
    /// the root's, in this box's coordinates (the ancestors are placed before their items).
    /// The padding box of the containing block of this box's absolute children, in this box's coordinates: its own when
    /// it is one (positioned, transformed, contained), else its nearest such ancestor's (`containingBlockPaddingBox`).
    func absoluteChildrenBlock() -> CGRect {
        guard !formsContainingBlock else {
            let b = { (e: YGEdge) in CGFloat(YGNodeLayoutGetBorder(self.yoga, e)) }, f = layoutFrame
            return CGRect(x: b(.left), y: b(.top), width: max(0, f.width - b(.left) - b(.right)), height: max(0, f.height - b(.top) - b(.bottom)))
        }
        return containingBlockPaddingBox()
    }

    /// The box is the containing block of its absolute descendants (NNStacking.isContainingBlock); the document's root not
    /// by a filter or `will-change: filter` (Filter Effects 1 §5: Yoga's mapping, `transformsBlock(s, root: true)`; Chrome).
    var formsContainingBlock: Bool {
        !isAnonymous && owner?.style.map { NNStacking.isContainingBlock($0, root: placement?.isRoot == true) } == true
    }

    func containingBlockPaddingBox(fixed: Bool = false) -> CGRect {
        var box = self, offset = CGPoint.zero
        while let p = box.parentBox {
            offset.x += box.layoutFrame.minX; offset.y += box.layoutFrame.minY
            box = p
            if fixed ? !p.isAnonymous && p.owner?.style.map(NNStacking.containsFixed) == true : p.formsContainingBlock { break }
        }
        let b = { (e: YGEdge) in CGFloat(YGNodeLayoutGetBorder(box.yoga, e)) }, f = box.layoutFrame
        // the document's static root: the initial containing block, the viewport's height (CSS 2.1 §10.1; Yoga's STEP 11)
        let document = NNGridEngine.document
        let initial = !fixed && (document?.env.height ?? 0) > 0 && box === document?.root?.box && !box.formsContainingBlock
        return CGRect(x: b(.left) - offset.x, y: b(.top) - offset.y, width: max(0, f.width - b(.left) - b(.right)),
                      height: initial ? CGFloat(document!.env.height) : max(0, f.height - b(.top) - b(.bottom)))
    }

    /// The bottom of what the box shows in its parent's coordinates, given its content's extent: a box that clips or
    /// scrolls (overflow other than visible) keeps its content inside it, so an absolute box overflowing an `overflow:
    /// hidden` card or a long list in an `overflow: auto` box does not make the page scroll (Android's twin).
    func overflowBottom(_ contentExtent: CGFloat) -> CGFloat {
        if contentExtent == layoutFrame.height || isAnonymous || owner?.style?.overflowVisible(.overflowY) == true {
            return layoutFrame.minY + contentExtent
        }
        return layoutFrame.maxY
    }

    /// A clip on the other axis still lets descendants extend the scroll range.
    private var overflowRight: CGFloat {
        let width = view.contentExtent.width
        guard width > layoutFrame.width, isAnonymous || owner?.style?.overflowVisible(.overflowX) == true else { return layoutFrame.maxX }
        // The intermediate box's end padding belongs to its own scroll range, not the overflowing line.
        return layoutFrame.minX + max(layoutFrame.width, width - edge(.right))
    }

    /// An absolutely positioned box's auto margins (CSS 2.1 §10.3.7, §10.6.4), which Yoga leaves at 0: on an axis with
    /// both insets set, the margins that are `auto` take what the containing block (its padding box: `absoluteBlock`) leaves,
    /// shared equally when both are (horizontally not below 0: the start margin is then 0). `absolute inset-0 m-auto`
    /// centres the box. The shift from where Yoga put it.
    /// `block`: the containing block's padding box when it is not this box's (an inline's, `layoutInInline`).
    /// An absolute item's containing block's padding box in this box's coordinates when this box is not it (CSS 2.1 §10.1:
    /// a positioned, transformed or contained ancestor's; the initial containing block, the viewport, when there is none):
    /// its insets and auto margins resolve against it, not this box (WPT fit-content-block-size-abspos: `top: 50%` and
    /// `margin: auto` of a box under a 0-tall body). nil: this box's own. Android: NNBox.absoluteBlock.
    private func absoluteBlock(_ item: NNBox) -> CGRect? {
        guard let place = item.placement, item.owner?.style?[.position].keyword == "absolute",
              !formsContainingBlock else { return nil }
        var r = absoluteChildrenBlock()
        if place.initialBlock { r.size = CGSize(width: place.viewportWidth, height: place.viewportHeight) }
        return r
    }

    private func autoMargins(_ item: NNBox, in size: CGSize, block: CGRect? = nil) -> CGPoint {
        guard let s = item.owner?.style else { return .zero }
        let auto = NNStyleValue.keyword("auto")
        let horizontal = s[.marginLeft] == auto || s[.marginRight] == auto, vertical = s[.marginTop] == auto || s[.marginBottom] == auto
        guard horizontal || vertical else { return .zero }
        let b = { (e: YGEdge) in CGFloat(YGNodeLayoutGetBorder(self.yoga, e)) }
        let pad = block ?? absoluteBlock(item) ?? CGRect(x: b(.left), y: b(.top), width: size.width - b(.left) - b(.right), height: size.height - b(.top) - b(.bottom))
        func px(_ v: NNStyleValue, _ basis: CGFloat) -> CGFloat? {
            switch v { case .number(let n): return CGFloat(n); case .percent(let p): return CGFloat(p) / 100 * basis; default: return nil }
        }
        func axis(_ start: NNProp, _ end: NNProp, _ ms: NNProp, _ me: NNProp, _ length: CGFloat, _ box: CGFloat, _ placed: CGFloat,
                  _ origin: CGFloat, clamp: Bool) -> CGFloat {
            guard let a = px(s[start], length), let z = px(s[end], length) else { return 0 }
            let autoStart = s[ms] == auto, autoEnd = s[me] == auto
            guard autoStart || autoEnd else { return 0 }
            let fixed = (autoStart ? 0 : px(s[ms], pad.width) ?? 0) + (autoEnd ? 0 : px(s[me], pad.width) ?? 0)
            let free = length - a - z - box - fixed
            let margin = autoStart && autoEnd ? (clamp ? max(free / 2, 0) : free / 2) : autoStart ? free : px(s[ms], pad.width) ?? 0
            return origin + a + margin - placed
        }
        let w = CGFloat(YGNodeLayoutGetWidth(item.yoga)), h = CGFloat(YGNodeLayoutGetHeight(item.yoga))
        return CGPoint(x: horizontal ? axis(.left, .right, .marginLeft, .marginRight, pad.width, w, CGFloat(YGNodeLayoutGetLeft(item.yoga)), pad.minX, clamp: true) : 0,
                       y: vertical ? axis(.top, .bottom, .marginTop, .marginBottom, pad.height, h, CGFloat(YGNodeLayoutGetTop(item.yoga)), pad.minY, clamp: false) : 0)
    }

    private func edge(_ e: YGEdge) -> CGFloat { CGFloat(YGNodeLayoutGetPadding(yoga, e) + YGNodeLayoutGetBorder(yoga, e)) }

    /// The content box of the last layout (a query container's size, DOM/NNDocument+Containers).
    var contentSize: CGSize {
        CGSize(width: max(0, layoutFrame.width - edge(.left) - edge(.right)), height: max(0, layoutFrame.height - edge(.top) - edge(.bottom)))
    }
}

/// The line box of an inline-block alone on its line (CSS 2.1 §10.8): the container's strut above and below the
/// baseline, the block's own top and bottom margins, the collapsed margins above the line (`gap`) and the block's
/// `vertical-align` (`align`); `last`: the block's baseline and the rest of its height below it when it was last aligned
/// (a sync applies that alignment again, so an unchanged box needs no second layout pass). A class, so that the other
/// boxes carry one reference.
final class NNLineBox {
    var above: CGFloat = 0, below: CGFloat = 0, top: CGFloat = 0, bottom: CGFloat = 0, gap: CGFloat = 0
    var align = Align.raise(0)
    var last: (baseline: CGFloat, rest: CGFloat)?

    /// `vertical-align` (CSS 2.1 §10.8.1, Blink's values as NNInlineContent.baselineShift): the box's baseline raised
    /// above the line's (baseline, sub, super, lengths, percentages), its margin box's middle at the parent's x-height
    /// above the baseline, its top at the parent's ascent above it (text-top) or its bottom at the descent below
    /// (text-bottom), or its margin box at the line box's top or bottom.
    enum Align: Equatable { case raise(CGFloat), middle(xHeight: CGFloat), textTop(ascent: CGFloat), textBottom(descent: CGFloat), top, bottom }

    /// The margins that put a box `baseline` below its top edge and `rest` above its bottom edge on this line:
    /// max(strut above − alignment point, margin-top) after the margins above the line, max(strut below − rest below
    /// that point, margin-bottom).
    func margins(baseline: CGFloat, rest: CGFloat) -> (top: Float, bottom: Float) {
        let p = point(baseline: baseline, rest: rest)
        return (Float(gap + max(above - p, top)), Float(max(below - (baseline + rest - p), bottom)))
    }

    /// The alignment point: where the line's baseline crosses a box `baseline` below its top edge and `rest` above its
    /// bottom edge, from its border-box top. The box's baseline unless `align` says otherwise; a box at the line box's
    /// top has the strut's baseline `above` below its margin box's top, one at the bottom `below` above its margin
    /// box's bottom (the line box as tall as the strut or the margin box; Chrome). An inline-block's baseline is its
    /// last line box's (CSS 2.1 §10.8.1): this point of the inline-block alone on that line, not that box's baseline.
    func point(baseline: CGFloat, rest: CGFloat) -> CGFloat {
        let h = baseline + rest
        switch align {
        case .raise(let r): return baseline + r
        case .middle(let x): return (top + h + bottom) / 2 + x / 2 - top
        case .textTop(let a): return a - top
        case .textBottom(let d): return h + bottom - d
        case .top: return above - top
        case .bottom: return h + bottom - below
        }
    }

    /// `vertical-align` of a box of style `s` (font `own`) on a line of a block of style `parent` (font `font`).
    static func align(_ s: NNComputedStyle, parent: NNComputedStyle, font: UIFont, own: UIFont) -> Align {
        // a percentage is of the box's line height, its font's normal one under `line-height: normal` (Blink's
        // ComputedLineHeight; the inline text's NNInlineContent.baselineShift and the Kotlin twin's verticalAlign)
        func basis() -> Double { s.lineHeightPx ?? { let m = NNTextLayout.metrics(own, nil); return Double(m.above + m.below) }() }
        switch s[.verticalAlign] {
        case .number(let n): return .raise(CGFloat(n))
        case .percent(let p): return .raise(CGFloat(p) / 100 * CGFloat(basis()))
        // `calc(50% + 25px)`, `calc(150% / 2 - 30px)` (CSS Values 4 §10.1): its percentages of the line height
        case .list(let l):
            return .raise(CGFloat(NNEnvLength.resolve(.list(l), basis: basis()) ?? 0))
        case .keyword(let k):
            let pf = CGFloat(parent.fontSize)
            switch k {
            case "sub": return .raise(-(pf / 5 + 1))
            case "super": return .raise(pf / 3 + 1)
            case "middle": return .middle(xHeight: font.xHeight)
            case "text-top": return .textTop(ascent: font.cssAscent)
            case "text-bottom": return .textBottom(descent: font.cssDescent)
            case "top": return .top
            case "bottom": return .bottom
            default: return .raise(0)
            }
        default: return .raise(0)
        }
    }
}

/// The columns a subgrid lays its items out on: the widths of the parent's columns it spans (its padding and border
/// taken off the edge ones) and the parent's column gap.
struct NNSubgridTracks: Equatable {
    var sizes: [CGFloat]
    var gap: CGFloat
}

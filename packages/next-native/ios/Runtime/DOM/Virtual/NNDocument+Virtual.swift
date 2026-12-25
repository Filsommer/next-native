// The document's side of virtual lists (NNVirtualList): detection while styles resolve, the visible rect the lists
// build rows for, the per-row sync they call, and scroll anchoring through the delegate.

import UIKit

struct NNVirtualState {
    /// Virtualization on (default) or off, e.g. as a measurement baseline: `-NNVirtualization NO` at launch, or the
    /// `NNVirtualization` user default.
    static let isEnabled = UserDefaults.standard.object(forKey: "NNVirtualization") == nil || UserDefaults.standard.bool(forKey: "NNVirtualization")
    /// Time per update for rows beyond the visible ones, a quarter of a frame (visible rows are always built).
    static let budget: CFTimeInterval = 0.25 / Double(max(UIScreen.main.maximumFramesPerSecond, 60))

    /// Lists synced by the last flush.
    var lists: [NNVirtualList] = []
    /// Rows built or recycled (while scrolling, outside a flush): box views' accessibility (NNBoxView+Accessibility)
    /// is kept per flush and per row change, since a pooled row's views show another element.
    var rowChanges = 0
    /// The part of the document on screen (the scroll view's bounds in `NNDocument.view` coordinates).
    var visibleRect: CGRect = .zero
    /// Last scroll direction: 1 down, -1 up (the window extends further that way).
    var direction = 1
    /// Rows are being built, freed or scrolled into place: those changes are part of the running update.
    var updating = false
    var fillScheduled = false
    /// Page viewport at the last text backing update.
    var lastTextViewport: CGRect = .null
    let textPrefetch = NNTextPrefetch()
}

extension NNDocument {
    /// Where the document is scrolled to (the scroll view's bounds in `view` coordinates). Virtual lists build the
    /// rows near it in the same frame and free the ones far from it. The same rect again (a layout pass that did not
    /// scroll: the screen lays out twice in the launch's first frame) leaves the rows beyond the visible ones to the
    /// scheduled fill (`scheduleVirtualFill`, after the frame), instead of spending the update's time budget (a quarter
    /// of a frame) before the first frame.
    public func setVisibleRect(_ rect: CGRect) {
        let unchanged = rect == virtual.visibleRect
        if rect.minY != virtual.visibleRect.minY { virtual.direction = rect.minY > virtual.visibleRect.minY ? 1 : -1 }
        virtual.visibleRect = rect
        if !unchanged {
            layoutAnimations.viewportMoved()
            updateTextVisibility(force: false)
        }
        guard !virtual.updating, !virtual.lists.isEmpty, !unchanged else { return }
        refreshVirtualLists()
    }

    /// Updates viewport culling and tall-text banding on NNTextViews belonging to this document.
    func updateTextVisibility(force: Bool) {
        let rect = virtual.visibleRect
        guard !rect.isEmpty else { return }
        let last = virtual.lastTextViewport
        if !force, rect.size == last.size, abs(rect.minX - last.minX) < 200, abs(rect.minY - last.minY) < 200 { return }
        virtual.lastTextViewport = rect
        updateTextVisibility(in: view)
    }

    /// A nested scroller moves its text without changing the page's visible rect.
    func updateTextVisibility(in host: UIView) {
        guard !virtual.visibleRect.isEmpty else { return }
        if let scroll = host as? NNOverflowScrollView {
            let offset = scroll.contentOffset
            if let last = scroll.lastTextCullOffset, abs(last.x - offset.x) < 200, abs(last.y - offset.y) < 200 { return }
            scroll.lastTextCullOffset = offset
        }
        for tv in NNTextView.live.allObjects where tv.isDescendant(of: host) {
            tv.updateTextVisibility(visibleInDoc: virtual.visibleRect, docView: view, prefetch: virtual.textPrefetch)
        }
    }

    /// A scroll view inside the document (an `overflow: auto` box) scrolled: lists inside it build the rows scrolled into
    /// view, and sticky boxes inside it stay in its visible part.
    func contentDidScroll(_ scrollView: UIScrollView) {
        defer { anchorsScrolled() } // anchors inside the scroller (DOM/NNAnchors)
        NNBackdropView.contentScrolled(scrollView) // CSS backdrops drawn from snapshots redraw what scrolled behind them
        NNBoxAnimations.scrolled() // scroll-driven animations follow the offset (DOM/NNAnimations)
        layoutAnimations.viewportMoved()
        updateTextVisibility(in: scrollView)
        let velocity = scrollView.panGestureRecognizer.velocity(in: scrollView).y
        if velocity != 0 { virtual.direction = velocity < 0 ? 1 : -1 }
        if !virtual.updating, !virtual.lists.isEmpty { refreshVirtualLists() }
        updateSticky()
    }

    /// Lets every list build the rows near the visible rect. `shift` is an anchoring correction still to be applied
    /// (the lists see the visible rect where it will be after it).
    func updateVirtualLists(shift: Double, budget: CFTimeInterval) -> NNVirtualList.Update {
        var result = NNVirtualList.Update()
        guard !virtual.lists.isEmpty else { return result }
        var rect = virtual.visibleRect.isEmpty ? CGRect(x: 0, y: 0, width: env.width, height: env.height) : virtual.visibleRect
        rect.origin.y += CGFloat(shift)
        virtual.updating = true
        defer { virtual.updating = false }
        for list in virtual.lists {
            let u = list.update(visible: rect.offsetBy(dx: 0, dy: CGFloat(result.shift)), direction: virtual.direction, budget: budget)
            result.heightChanged = result.heightChanged || u.heightChanged
            result.shift += u.shift
            result.complete = result.complete && u.complete
            if u.shift != 0 { anchoring.listShifts.append((list, u.shift)) } // (DOM/NNDocument+Anchoring)
        }
        return result
    }

    /// Scrolls by an anchoring correction (the delegate moves the scroll view; its callback must not update again).
    func applyVirtualShift(_ shift: Double) {
        guard shift != 0 else { return }
        virtual.updating = true
        delegate?.document(self, scrollBy: CGFloat(shift))
        virtual.updating = false
    }

    /// After a flush: the rows beyond the visible ones are built on the next run-loop turn, after the frame.
    func scheduleVirtualFill() {
        guard !virtual.lists.isEmpty, !virtual.fillScheduled else { return }
        virtual.fillScheduled = true
        DispatchQueue.main.async { [weak self] in
            self?.virtual.fillScheduled = false
            self?.refreshVirtualLists()
        }
    }

    private func refreshVirtualLists() {
        guard let box = root?.box else { return }
        let signpost = NNSignposts.poi.beginInterval("rows")
        defer { NNSignposts.poi.endInterval("rows", signpost) }
        if anchoring.before == nil { anchoring.listShifts.removeAll(keepingCapacity: true) } // (the layout below anchors them)
        let update = updateVirtualLists(shift: 0, budget: NNVirtualState.budget)
        if update.heightChanged { layout(box, shift: update.shift) } else { applyVirtualShift(update.shift) }
        // a row built here is a query container laid out for the first time: its dependents restyle (DOM/NNDocument+Containers)
        if updateQueryContainers() { flush() }
        if !update.complete { scheduleVirtualFill() }
        if flushDepth == 0 { anchorAfterLayout() }
    }

    /// While styles resolve: an element becomes a virtual list when its children form one, and stops being one when
    /// it no longer lays them out as a single column of blocks.
    /// `restyled`: the container's style changed in this pass, so a list that did not fit (or was dissolved) may fit
    /// again (`md:grid` back to a column after a rotation).
    func checkVirtual(_ el: NNElement, restyled: Bool = false) {
        guard let s = el.style else { return }
        if let list = el.virtual {
            if list.staysEnabled(el, styles: styles, css: s.native[NNVirtualList.property]?.lowercased()), list.fits(s, styles: styles, env: env) {
                if !list.logged { list.logged = true; NNVirtualList.log(el, list.rowCount, made: list.reason) }
                return
            }
            if !list.logged { NNVirtualList.unfit(el, list.rowCount, list.reason) }
            list.dissolve()
            el.virtual = nil
            el.listCheckedCount = el.listRows.count
            el.children.forEach(markSubtreeDirty)
            return
        }
        guard NNVirtualState.isEnabled, !["auto", "scroll"].contains(s[.overflowY].keyword ?? "visible") else { return } // (checkScrollBox)
        let count = el.listRows.count
        guard el.listCheckedCount != count || restyled else { return }
        el.listCheckedCount = count
        guard let reason = NNVirtualList.isList(el, s, styles: styles, env: env) else { return }
        let list = NNVirtualList(container: el, document: self, source: .elements)
        guard list.fits(s, styles: styles, env: env) else { return NNVirtualList.unfit(el, count, reason) }
        list.reason = reason
        list.logged = true
        NNVirtualList.log(el, count, made: reason)
        el.virtual = list
        // Rows laid out before (a short list that grew) keep no boxes: only the rows near the viewport get them back.
        func dropBoxes(_ e: NNElement) {
            e.box = nil
            e.children.forEach(dropBoxes)
        }
        el.children.forEach(dropBoxes)
    }

    /// Once the children's styles resolved: a scroll box's rows become a virtual list when a commit appends some and every
    /// row's height follows from its style, and the box's own items again when they do not (NNVirtualList.scrollRows).
    @inline(never)
    func checkScrollBox(_ el: NNElement, restyled changed: Bool) {
        guard let s = el.style else { return }
        if let list = el.virtual {
            guard list.scrollsItself, el.pseudoBefore != nil || el.pseudoAfter != nil || !list.rowsDefinite(in: self) else { return }
            if list.mismatched { el.keepsRows = true } // (the next page would find it a list again)
            list.dissolve()
            el.virtual = nil
            el.listCheckedCount = el.children.count
            markNeedsSync(el)
            return
        }
        guard NNVirtualState.isEnabled, ["auto", "scroll"].contains(s[.overflowY].keyword ?? "visible") else { return }
        let count = el.children.count
        guard el.listCheckedCount != count || changed else { return }
        el.listCheckedCount = count
        guard !el.keepsRows, el.pseudoBefore == nil, el.pseudoAfter == nil, let extents = NNVirtualList.scrollRows(el, in: self) else { return }
        // `--native-virtual-list: off` on the box or its rows keeps them all built
        if case .off(let why) = NNVirtualList.policy(el, styles: styles, list: s.native[NNVirtualList.property]?.lowercased(),
                                                     row: el.children.first.flatMap { NNVirtualList.declared($0, styles: styles, env: env) }) {
            return NNVirtualList.log(el, count, kept: why)
        }
        let list = NNVirtualList(scrollBox: el, document: self, extents: extents)
        guard list.fits(s, styles: styles, env: env) else { return }
        list.reason = "a scroll box's \(NNVirtualList.scrollThreshold)+ rows of definite height"
        list.logged = true
        NNVirtualList.log(el, count, made: list.reason)
        el.virtual = list
        el.box?.setVirtual(true)
    }

    /// JS asks where `el` is (a geometry read, scrollIntoView, focus, a fragment) and it is in a virtual list's row: the
    /// list measures every row above it and builds it (NNVirtualList.reveal), so the answer is a browser's (all rows laid
    /// out, whatever their heights) while the rows on screen stay where they are; a scroll box's list builds it (its
    /// places are exact). Lists in rows of other lists: the outer one first. `measure: false` (IntersectionObserver's
    /// batch): only a scroll box's row is built (rows of other lists out of the window cannot be in view). Rows are
    /// never built here otherwise: plain scrolling and launch do not come here.
    func buildRow(around el: NNElement, measure: Bool = true, measurePrefix: Bool = true) {
        var chain: [(list: NNVirtualList, row: NNElement)] = []
        var e: NNElement? = el
        while let cur = e {
            if let list = cur.listParent?.virtual { chain.append((list, cur)) }
            e = cur.parent
        }
        guard !chain.isEmpty else { return }
        for (list, row) in chain.reversed() {
            if list.scrollsItself {
                if row.box == nil { list.show(row) }
            } else if measure, virtual.lists.contains(where: { $0 === list }), let i = list.index(of: row) {
                apply(list.reveal(i, measurePrefix: measurePrefix))
            }
        }
        if updateQueryContainers() { flush() }
    }

    /// Keyboard navigation needs a styled row at the list's current estimate, without a geometry read.
    func tabRow(_ i: Int, in list: NNVirtualList) -> NNElement? {
        guard list.buildsChildren, virtual.lists.contains(where: { $0 === list }) else { return nil }
        if let row = list.element(at: i) { return row }
        apply(list.reveal(i, measurePrefix: false))
        if updateQueryContainers() { flush() }
        return list.element(at: i)
    }

    /// A fragment navigation to `id` that no element has, or a script's getElementById (`scriptElement`): the server list
    /// row that has it (not built) is built, and its element returned (NNRouter.scrollToFragment). `parse: false`: rows
    /// the parser left unparsed are not searched (a script's lookups that find nothing are common).
    func revealServerRow(withID id: String, parse: Bool = true) -> NNElement? {
        for list in virtual.lists where list.buildsChildren {
            guard let i = list.serverRow(withID: id, parse: parse) else { continue }
            apply(list.reveal(i))
            guard let row = list.element(at: i) else { return nil }
            var stack = [row]
            while let cur = stack.popLast() {
                if cur.props["id"]?.string == id { return cur }
                stack.append(contentsOf: cur.children.filter { !$0.isText })
            }
        }
        return nil
    }

    /// JS scrolls `scroller` (the page's scroll view, or an overflow box's) so that `bottom` (its content coordinates: the
    /// scrollport's far edge once there) shows: the rows of the lists it scrolls are measured up to there, so what shows
    /// is what a browser shows at that offset.
    func revealRows(to bottom: CGFloat, in scroller: UIScrollView) {
        for list in virtual.lists where !list.scrollsItself {
            guard let view = list.container?.box?.view, view.isDescendant(of: scroller), nearestScroller(of: view) === scroller,
                  let top = list.rowsTop(in: scroller), bottom > top else { continue }
            apply(list.reveal(offset: Double(bottom - top)))
        }
    }

    /// An IntersectionObserver whose root is the viewport reaches `top..<bottom` (window coordinates, past the screen by
    /// its rootMargin): the lists' rows there are built (NNFormsBridge.rects).
    func revealRows(band top: CGFloat, _ bottom: CGFloat) {
        for list in virtual.lists where !list.scrollsItself {
            guard let at = list.rowsTop(in: view.window ?? view) else { continue }
            apply(list.reveal(band: Double(top - at), Double(bottom - at)))
        }
    }

    private func nearestScroller(of view: UIView) -> UIScrollView? {
        var v = view.superview
        while let cur = v {
            if let s = cur as? UIScrollView, !(s is UITextView) { return s }
            v = cur.superview
        }
        return nil
    }

    /// Lays the document out again after a list measured rows on demand (its height changed), the page scrolled by what
    /// rows above the screen turned out to differ from their estimate.
    private func apply(_ update: NNVirtualList.Update) {
        guard let box = root?.box else { return }
        if update.heightChanged { layout(box, shift: update.shift) } else { applyVirtualShift(update.shift) }
    }

    /// Compute CSS for a potential keyboard stop without allocating layout boxes for hidden rows.
    func resolveRowStyles(_ row: NNElement, in container: NNElement, force: Bool) {
        guard let cs = container.style else { return }
        // a row built in a later flush than the list's first rows takes no starting style (NNDocument.lateRows)
        let wereLate = lateRows
        if styles.hasStarting, let list = container.virtual {
            if list.firstRound == nil { list.firstRound = round }
            lateRows = list.firstRound != round
        }
        defer { lateRows = wereLate }
        if container.virtual?.scrollsItself != true { // (its rows are styled by the flush)
            resolveStyles(row, parent: container.cascadeStyle, layoutParentDisplay: cs.display, force: force, containers: container.childContainers ?? NNContainers())
        }
    }

    /// Styles, boxes and Yoga styles of one list row, as `syncItems` handles a block-level child of `container`.
    /// Returns the row's box (nil: `display: none`).
    func syncRow(_ row: NNElement, in container: NNElement, force: Bool) -> NNBox? {
        invalidateMeasuredFrame()
        guard let cs = container.style else { return nil }
        resolveRowStyles(row, in: container, force: force)
        guard let s = row.style, s.display != "none" else { return nil }
        let box = ensureBox(row)
        // a list item's marker counts among all the rows (NNDocument.numberListItems for lists that are not virtual)
        if row.markerStyle != nil, let n = container.virtual?.ordinal(of: row), n != row.listOrdinal {
            row.listOrdinal = n
            box.needsSync = true
            box.textDirty = true
        }
        let (place, definite) = placement(of: s, in: cs, definiteWidth: true)
        if !box.isSynced(place, definiteWidth: definite) { sync(row, box, place: place, definiteWidth: definite) }
        return box
    }

    /// Builds one row of a lazily rendered server list into `container`, before `before`.
    func buildRow(_ node: NNNode, into container: NNElement, before: NNElement?) -> NNElement? {
        NNTreeRenderer(document: self, overrides: [:]).buildRow(node, into: container, before: before)
    }
}

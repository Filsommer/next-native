// Modal routes (SPEC §10.6): a parallel slot (`@modal`) that a soft navigation filled with
// an intercepting route (`@modal/(.)photos/[id]`) is shown in a native sheet over the page; the navigation is its
// history entry (NNRouter+Slots.swift). Zero new API: the app's routes, markup and CSS as they are.
//   * One sheet per slot while the slot shows an intercepting route, whatever it shows: a link inside it to another
//     photo swaps the slot's content inside the same sheet (cross-faded). The slot reverting (back, a catch-all page, a
//     hard navigation) takes the sheet down, its content frozen while it goes.
//   * Its content is the slot's: the page's own elements (islands, events, links navigate as on the web), laid out at
//     the sheet's width, the sheet as their viewport (`position: fixed` is placed in it); the slot's boundary is
//     `display: none` in the page meanwhile. It is presented by NNOverlayController, as an overlay's sheet (detents
//     from the content's height, large above 75 % of the screen, grabber, the card's background as the surface, else
//     body's, html's, the system background).
//   * The app's own wrapper is not a second modal: a Base UI Dialog/AlertDialog/Drawer open at the top of the slot is
//     absorbed (NNOverlays: its popup becomes the card), a hand-made full-viewport `position: fixed` root is read as the
//     backdrop (`display: contents`) and its single child as the card (unsurfaced as a popup under a sheet).
//   * A swipe down or a tap on the dimmed page goes back to the entry before the modal opened (`onDismiss`); while the
//     modal page has navigate listeners UIKit keeps the sheet and they answer first (`onDismissAttempt`); a
//     non-dismissible absorbed AlertDialog cannot be swiped away.
//   * `--native-presentation: inline` on the slot or on its content's root: no sheet, the web's markup in the page.
//   * A presented route's boundary (slot "$nn-present-<n>", NNRoutePresentation, SPEC §10.6a) is one too, whatever it
//     shows, in the style its entry asks for (`presentation`: formSheet detents, fullScreenModal, transparentModal); so
//     is a modal route's slot the config names (its page's `navigate` listeners are asked first, as a modal route's).
// Apps without parallel slots register nothing here (one check per created `nn-segment`).

import UIKit

final class NNRouteSheet {
    /// The slot's name and its boundary's depth (`modal@1`).
    let slot: String
    let depth: Int
    var key: String { "\(slot)@\(depth)" }
    weak var sheets: NNRouteSheets?
    /// The slot's boundary element (a navigation inside the slot replaces it).
    weak var element: NNElement?
    let root = NNBox(kind: .container, owner: nil)
    var controller: NNOverlayController?
    /// The absorbed overlay (a Base UI Dialog at the top of the slot), whose popup is the card.
    weak var absorbed: NNOverlay?
    /// The full-viewport fixed root read as the backdrop, and the card (its child).
    weak var backdrop: NNElement?
    weak var card: NNElement?
    /// The element whose sheet the user dismissed: not presented again (the router went back, or could not).
    weak var dismissedElement: NNElement?
    /// When the slot was filled while its islands had not mounted yet (the presentation waits for them).
    var filledAt: CFTimeInterval?
    /// The stack levels of its hand-made modal's backdrop and card (NNToastLayer.level), read before `adjust`.
    var levels: [String: Int] = [:]
    /// How it shows (the entry's: NNRouter answers `NNRouteSheets.presentationOf`); nil: a modal route's page sheet.
    var presentation: NNRoutePresentation?
    /// A sheet (a page sheet or a formSheet), not a full-screen or transparent container.
    var isSheet: Bool { presentation.map { $0.style == .formSheet } ?? true }

    init(slot: String, depth: Int, sheets: NNRouteSheets) {
        self.slot = slot
        self.depth = depth
        self.sheets = sheets
    }

    /// The card: the absorbed popup, the hand-made modal's, else the content's root.
    private var cardElement: NNElement? { absorbed?.popup ?? card ?? element.flatMap(NNRouteSheets.contentRoot) }
}

extension NNRouteSheet: NNPresentedContent {
    /// The slot's content at the sheet's width, the sheet as its viewport: the window's height a sheet can take (UIKit's
    /// large detent) is its `100dvh`. Zero while it has no box (its islands have not committed).
    func layout(width: CGFloat?, height: CGFloat?, in container: UIView) -> CGSize {
        guard let el = element, let document = sheets?.document, let width else { return .zero }
        if !isSheet { // a full-screen or transparent route: the container's size is its viewport, no sheet padding
            let viewport = CGSize(width: width, height: height ?? container.bounds.height)
            return document.layoutPresented(el, root: root, width: width, height: presentation?.style == .transparentModal ? viewport.height : nil,
                                            viewport: viewport, sheetCard: nil, in: container)
        }
        let window = document.view.window
        let maxHeight = (window?.bounds.height ?? UIScreen.main.bounds.height) - (window?.safeAreaInsets.top ?? 0) - 10
        return document.layoutPresented(el, root: root, width: width, height: nil, viewport: CGSize(width: width, height: maxHeight),
                                        sheetCard: .some(cardElement), in: container)
    }

    /// The card's CSS background, else body's, html's (nil: the system background); never glass.
    var surface: (glass: Bool, color: UIColor?) {
        if presentation?.style == .transparentModal { return (false, .clear) }
        if let s = cardElement?.style, let c = s[.backgroundColor].color.map(s.colorMatrix.apply), c.a > 0 { return (false, c.uiColor) }
        return (false, sheets?.document.canvasColor.flatMap { $0.a > 0 ? $0.uiColor : nil })
    }

    /// Not under a non-dismissible AlertDialog, not a full-screen or transparent route (SPEC §10.6a).
    var dismissible: Bool { isSheet && (absorbed?.dismissible ?? true) }

    /// Its backdrop's and card's highest stack level, or the absorbed overlay's parts', 0 without one.
    var stackLevel: Int { max(levels.values.max() ?? 0, absorbed?.stackLevel ?? 0) }

    func userDismissed(_ c: NNOverlayController, reason: String) {
        if controller === c { sheets?.userDismissed(self) }
    }

    var asksBeforeDismiss: Bool { dismissible && sheets?.asksBeforeDismiss?(element) == true }

    func dismissAttempted(_ c: NNOverlayController) {
        if controller === c, dismissible { sheets?.onDismissAttempt?(element) }
    }
}

final class NNRouteSheets {
    unowned let document: NNDocument
    /// Back to the entry before the slot boundary was filled (the router; a swipe down or a tap on the dimmed page).
    var onDismiss: ((_ element: NNElement?) -> Void)?
    /// The modal page's navigate listeners answer before a swipe or a tap on the dimmed page takes the sheet down (the
    /// router): UIKit keeps it and `onDismissAttempt` asks them (the router goes back itself if they let it).
    var asksBeforeDismiss: ((_ element: NNElement?) -> Bool)?
    var onDismissAttempt: ((_ element: NNElement?) -> Void)?
    /// How the sheet of the boundary `element` (its key `slot@depth`) shows: its entry's presentation (the router's).
    var presentationOf: ((_ key: String) -> NNRoutePresentation?)?
    private var slots: [Weak] = []
    private var sheets: [String: NNRouteSheet] = [:]
    private struct Weak { weak var element: NNElement? }
    /// What a sheet changes on an element, kept on the element itself (it goes with it): `inline` on a slot laid out in
    /// the page (`--native-presentation: inline`), `backdrop` and `card` on a hand-made modal's (`adjust`).
    private static let role = "$nn-route-sheet"
    /// How long a sheet waits for the islands at the top of its slot to mount before it is presented with their server
    /// children only.
    static let islandWait: CFTimeInterval = 0.3
    /// Set while the router goes back past several entries at once (a swipe down after photo 1 → photo 2): the slot's
    /// intermediate contents are not presented.
    var isHeld = false
    /// Cleared while a tab switch parks or restores a tab's modals: their sheets go and come back without animating, as
    /// a tab bar controller's tab's presentations do.
    var animates = true

    init(document: NNDocument) { self.document = document }

    // MARK: - Registry (NNDocument.createElement)

    func created(_ el: NNElement) {
        guard el.tag == NNSegments.tag, let slot = el.props["slot"]?.string, slot != "children" else { return }
        slots.append(Weak(element: el))
    }

    /// The parallel slots' boundaries in the document.
    func slotElements() -> [NNElement] {
        guard !slots.isEmpty else { return [] }
        slots.removeAll { $0.element == nil }
        guard let root = document.root else { return [] }
        return slots.compactMap(\.element).filter { $0.closest { $0 === root } != nil }
    }

    /// Whether a slot's boundary shows an intercepting route: a boundary of its `children` chain is one (a page and a
    /// default end the chain: their content, a dashboard's, is not walked).
    static func showsInterception(_ el: NNElement) -> Bool {
        // a presented route's boundary: whenever it shows something
        if let slot = el.props["slot"]?.string, NNRoutePresentation.isSlot(slot) { return el.children.contains { !$0.isText } }
        let ends = { (el: NNElement) in el.props["segment"]?.string == "__PAGE__" || el.props["segment"]?.string == "__DEFAULT__" }
        guard !ends(el) else { return false }
        for c in el.children where !c.isText {
            if c.tag == NNSegments.tag {
                if NNSegments.isInterception(c.props) { return true }
                if !NNSegments.isChildrenSlot(c.props) || ends(c) { continue }
            }
            if showsInterception(c) { return true }
        }
        return false
    }

    private static func key(_ el: NNElement) -> String? {
        guard let slot = el.props["slot"]?.string, let d = NNSegments.depth(el.props) else { return nil }
        return "\(slot)@\(d)"
    }

    /// A hand-made modal's card (`find`).
    static func isCard(_ el: NNElement) -> Bool { el.attributeOverrides[role] == "card" }

    private static func isInline(_ el: NNElement) -> Bool { el.attributeOverrides[role] == "inline" }

    /// The document has parallel slots (a navigation checks them only then).
    var hasSlots: Bool { !slots.isEmpty }

    /// A sheet is presented (or going): the page's back swipe does not start under it.
    var hasPresentation: Bool { sheets.values.contains { $0.controller != nil } }

    #if DEBUG
    /// For the agent tree: the sheets by slot key.
    var inspection: [[String: Any]] {
        sheets.values.map { s in
            var o: [String: Any] = ["slot": s.slot, "depth": s.depth, "presented": s.controller?.inspection ?? "no"]
            if let p = s.presentation { o["presentation"] = p.inspection }
            if let a = s.absorbed { o["absorbed"] = a.kind.rawValue }
            if s.backdrop != nil { o["backdrop"] = "fixed root" }
            return o
        }
    }
    #endif

    // MARK: - Styles (NNDocument.resolveStyles)

    /// `display` of a parallel slot's boundary: `none` while a sheet shows its content, else `contents`.
    func display(of el: NNElement) -> String {
        guard !slots.isEmpty, !NNSegments.isChildrenSlot(el.props), !Self.isInline(el), Self.showsInterception(el) else { return "contents" }
        return "none"
    }

    /// `env(safe-area-inset-*)` in the content of a full-screen or transparent route (SPEC §10.6a): the window's, which it
    /// covers, not the page's under it (a tab bar's height, the iPad's top tab bar): Halo's welcome over a tab page kept
    /// 83 pt clear of a bar it covers, 7 pt more than the screen held. A sheet's: none at the top (it is below the status
    /// bar) and the bottom (UIKit keeps its content clear of the home indicator). nil: the page's (no `viewportFit: 'cover'`).
    func safeArea(of el: NNElement) -> [Double]? {
        let page = document.env.safeArea
        guard !slots.isEmpty, page != [0, 0, 0, 0], !NNSegments.isChildrenSlot(el.props), !Self.isInline(el), let key = Self.key(el) else { return nil }
        let p = presentationOf?(key)
        if p.map({ $0.style == .formSheet }) ?? Self.showsInterception(el) { return [0, page[1], 0, page[3]] }
        guard p != nil, let window = document.overlays.host?.viewIfLoaded?.window else { return nil }
        var i = window.safeAreaInsets
        i.top = max(i.top, NNScreenController.windowControlsTop(window))
        return [i.top, i.right, i.bottom, i.left].map(Double.init)
    }

    /// What the sheet replaces in a hand-made modal's CSS: the full-viewport backdrop's box (its scrim, blur and
    /// centering: UIKit dims instead) and the card's floating surface.
    func adjust(_ el: NNElement, _ s: inout NNComputedStyle) {
        guard let role = el.attributeOverrides[Self.role], role == "backdrop" || role == "card" else { return }
        if let sheet = sheets.values.first(where: { $0.backdrop === el || $0.card === el }) { sheet.levels[role] = NNToastLayer.level(s) }
        if role == "backdrop" { s[.display] = .keyword("contents") } else { NNOverlays.unsurfaceCard(&s) }
    }

    // MARK: - Update (end of NNDocument.flush)

    /// After the styles: a filled slot whose content asks for `--native-presentation: inline` is laid out in the page
    /// (and back); a hand-made modal's backdrop and card are found. True when a style changes (the document flushes
    /// again).
    func decide() -> Bool {
        guard !slots.isEmpty else { return false }
        var changed = false
        for el in slotElements() {
            let filled = Self.showsInterception(el)
            let root = Self.contentRoot(of: el)
            let presented = el.props["slot"]?.string.map(NNRoutePresentation.isSlot) ?? false
            let wantsInline = filled && !presented && ((root?.props["data-native-overlay"]?.string ?? el.props["data-native-overlay"]?.string ?? (root ?? el).nativeStyle(NNPresentation.property)) == "inline")
            if wantsInline != Self.isInline(el) {
                el.attributeOverrides[Self.role] = wantsInline ? "inline" : nil
                document.markSubtreeDirty(el)
                changed = true
            }
            guard filled, !wantsInline, let key = Self.key(el) else { continue }
            let sheet = sheets[key] ?? NNRouteSheet(slot: el.props["slot"]?.string ?? "", depth: NNSegments.depth(el.props) ?? 0, sheets: self)
            sheets[key] = sheet
            sheet.presentation = presentationOf?(key)
            if find(sheet, root: sheet.isSheet ? root : nil) { changed = true } // (a full-screen or transparent route: its own CSS)
        }
        return changed
    }

    /// The content's root box: the first element below the slot's boundaries and islands.
    static func contentRoot(of el: NNElement) -> NNElement? {
        for c in el.children where !c.isText {
            if c.tag == NNSegments.tag || c.tag == "nn-island" || c.tag == "nn-slot" {
                if let found = contentRoot(of: c) { return found }
                continue
            }
            return c
        }
        return nil
    }

    /// The card of a hand-made modal: a content root fixed over the whole viewport (`fixed inset-0`) with one element
    /// child. True when that changed (its styles change).
    private func find(_ sheet: NNRouteSheet, root: NNElement?) -> Bool {
        var backdrop: NNElement?, card: NNElement?
        if let root, root.tag != "nn-overlay", let s = root.style, s[.position].keyword == "fixed", Self.coversViewport(s) {
            let kids = root.children.filter { !$0.isText }
            if kids.count == 1 { backdrop = root; card = kids[0] }
        }
        guard backdrop !== sheet.backdrop || card !== sheet.card else { return false }
        for (el, role) in [(sheet.backdrop, nil), (sheet.card, nil), (backdrop, "backdrop"), (card, "card")] as [(NNElement?, String?)] {
            el?.attributeOverrides[Self.role] = role
            el?.styleDirty = true
        }
        sheet.backdrop = backdrop
        sheet.card = card
        if let backdrop { document.markSubtreeDirty(backdrop) }
        return true
    }

    /// `inset: 0`, or a corner at 0 with the viewport's (or 100 %) width and height.
    private static func coversViewport(_ s: NNComputedStyle) -> Bool {
        let zero = { (p: NNProp) in s[p].number == 0 }
        if zero(.top), zero(.left), zero(.right), zero(.bottom) { return true }
        let full = { (p: NNProp) -> Bool in
            switch s[p] {
            case .percent(let v): return v >= 100
            case .viewport(let v, _): return v >= 100
            default: return false
            }
        }
        return (zero(.top) || zero(.bottom)) && (zero(.left) || zero(.right)) && full(.width) && full(.height)
    }

    /// Presents, updates and dismisses the sheets the slots ask for.
    func update() {
        guard !slots.isEmpty || !sheets.isEmpty else { return }
        var live: Set<String> = []
        for el in slotElements() where !Self.isInline(el) && Self.showsInterception(el) {
            guard let key = Self.key(el), let sheet = sheets[key] else { continue }
            live.insert(key)
            let changed = sheet.element !== el
            sheet.element = el
            sheet.absorbed = document.overlays.absorbed(in: el)
            sheet.presentation = presentationOf?(key)
            show(sheet, contentChanged: changed)
        }
        for (key, sheet) in sheets where !live.contains(key) {
            sheets[key] = nil
            sheet.backdrop?.attributeOverrides[Self.role] = nil
            sheet.card?.attributeOverrides[Self.role] = nil
            if let c = sheet.controller {
                sheet.controller = nil
                c.dismissShown(animated: animates)
            }
        }
    }

    private func show(_ sheet: NNRouteSheet, contentChanged: Bool) {
        if let c = sheet.controller {
            c.layoutContent()
            if contentChanged { c.unfreeze() }
            return
        }
        guard !isHeld, sheet.element !== sheet.dismissedElement, let host = document.overlays.host, host.viewIfLoaded?.window != nil,
              !NNOverlays.afterStackSettles(from: host, { [weak self] in self?.document.setNeedsFlush() }) else { return }
        var presenter: UIViewController = host
        while let next = presenter.presentedViewController, !next.isBeingDismissed {
            // a route sheet no slot owns any more (its dismissal was dropped by UIKit): it goes first
            if let orphan = next as? NNOverlayController, !(orphan.content is NNOverlay), !sheets.values.contains(where: { $0.controller === orphan }) {
                presenter.dismiss(animated: false) { [weak self] in self?.document.setNeedsFlush() }
                return
            }
            presenter = next
        }
        let c = NNOverlayController(content: sheet, document: document, mode: sheet.isSheet ? .sheet : .modal,
                                    regularWidth: document.overlays.regularWidth, route: sheet.presentation)
        // a slot that renders no box is no modal (yet: its islands commit their markup a moment after the swap, and the
        // flush that brings it presents the sheet with its content); the islands at its top (the app's <Modal> wrapper)
        // mount first, up to `islandWait`: their markup decides the card and an inline opt-out (before it, only their
        // server children show)
        guard c.prepare(width: presenter.view.window?.bounds.width ?? presenter.view.bounds.width) >= 1, let el = sheet.element else { return }
        let now = CACurrentMediaTime()
        if !islandsMounted(in: el), now - (sheet.filledAt ?? now) < Self.islandWait {
            if sheet.filledAt == nil { // their commit flushes the document again; at the latest, the wait's end does
                sheet.filledAt = now
                // (a little after it: the two clocks may disagree by a fraction of a millisecond)
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.islandWait + 0.05) { [weak self] in self?.document.setNeedsFlush() }
            }
            return
        }
        sheet.filledAt = nil
        sheet.controller = c
        c.timing = NNOverlayTiming.start("route-sheet", sheet.presentation?.style.rawValue ?? sheet.key)
        presenter.present(c, animated: animates)
        MainActor.assumeIsolated { NNFrameRate.during(c.transitionCoordinator) }
        #if DEBUG
        NSLog("next-native: @%@ (depth %d) presented as %@%@%@", sheet.slot, sheet.depth, sheet.presentation?.style.rawValue ?? "a sheet",
              sheet.absorbed.map { " (absorbed \($0.kind.rawValue))" } ?? "", sheet.backdrop != nil ? " (fixed root read as the backdrop)" : "")
        #endif
    }

    /// Whether the islands at the top of the slot's content have mounted (JS rendered their markup).
    private func islandsMounted(in el: NNElement) -> Bool {
        guard let screen = document.delegate as? NNScreenController else { return true }
        let islands = NNScreenController.islands(in: el)
        guard !islands.isEmpty else { return true }
        return MainActor.assumeIsolated { islands.allSatisfy { NNIslandsRuntime.shared.islandHandle($0, in: screen) != nil } }
    }

    /// The slot's content is about to leave the document (a navigation parks or frees `el`): a sheet showing it keeps
    /// a picture of it, for its dismissal or the cross-fade to the next content.
    func subtreeWillDisappear(_ el: NNElement) {
        for sheet in sheets.values {
            guard let c = sheet.controller, let shown = sheet.element, shown.closest({ $0 === el }) != nil else { continue }
            c.freezeContent()
        }
    }

    /// The user dismissed a sheet (swipe down, a tap on the dimmed page): back to the entry before the slot was filled.
    func userDismissed(_ sheet: NNRouteSheet) {
        sheet.controller = nil
        sheet.dismissedElement = sheet.element
        sheet.root.setItems([])
        onDismiss?(sheet.element)
        document.setNeedsFlush()
    }

    /// How many presentations are below the topmost presented route sheet (nil: none; NNOverlays.topmostDepth's twin).
    var topmostDepth: Int? {
        sheets.values.compactMap { sheet -> Int? in
            guard var vc = sheet.controller?.presentingViewController else { return nil }
            var n = 1
            while let p = vc.presentingViewController { n += 1; vc = p }
            return n
        }.max()
    }

    /// Takes the sheet presented last down as a swipe does (automation's `dismiss`, NNScreenTour): false when none shows.
    @discardableResult
    func dismissTopmost() -> Bool {
        guard let sheet = sheets.values.filter({ $0.controller?.presentingViewController != nil }).max(by: { $0.depth < $1.depth }),
              let c = sheet.controller, sheet.dismissible else { return false }
        if sheet.asksBeforeDismiss { onDismissAttempt?(sheet.element); return true }
        c.presentingViewController?.dismiss(animated: true) { [weak self, weak sheet] in
            guard let self, let sheet, sheet.controller === c else { return }
            self.userDismissed(sheet)
        }
        return true
    }
}

// The top layer (CSS Position 4 §3, HTML's <dialog> and Popover API, as Chrome): a modal dialog and a showing popover
// leave their place in the page and are laid out against the viewport in a layer of their own above every fixed box
// and stacking context (a viewport-sized root in the fixed layer, after its own: `positioning.fixedRoot`), in the order
// they were shown, each above its `::backdrop` box (the element's entries with the `backdrop` atom; taps on it are the
// element's, as on the web). While a modal dialog is open the page and its fixed boxes are inert: they take no touches
// and leave the accessibility tree, and the layer covers the whole screen (the screen hosts it in the window, above the
// system tab bar; `bleed`): its backdrop reaches under the status bar, the home indicator and the tab bar, as an
// installed web app's (viewport-fit=cover) and native modal presentations, while the dialog stays in the viewport. `:modal` and `:popover-open` are attributes no markup has, set here
// (`attributeOverrides`) so selectors and relations (`group-open:`) see them.
//
// Dialogs: show() / showModal() / close(returnValue) / requestClose(returnValue) (forms.js on host instances, and the
// invoker commands of `commandfor` buttons), the `open` attribute (React's `open` prop: a dialog shown without the top
// layer, no events), beforetoggle (synchronous; cancelable when opening) and toggle (a task, coalesced), the cancel event
// (cancelable) and the close event (a task), `<form method=dialog>`, Escape (iPad keyboards)
// and Android's back as close requests, `closedby` (any: a tap on the backdrop closes). Focus: showModal and
// showPopover focus an `autofocus` field inside, or leave the focused field; closing focuses the field that had focus.
// Popovers: `popover` auto/manual/hint, `popovertarget` + `popovertargetaction` buttons, showPopover / hidePopover /
// togglePopover, beforetoggle (cancelable when showing, synchronous) and toggle (a task, coalesced), light dismiss (a
// tap outside the open auto and hint popovers closes them; the tap still reaches its target), an auto popover closing
// the other auto popovers that are not its ancestors (through the DOM or their invokers).

import UIKit
import yoga

final class NNTopLayer {
    enum Kind: Equatable { case modal, popover(String) }

    struct Entry {
        weak var element: NNElement?
        let kind: Kind
        let backdrop: NNElement
        /// The button that showed a popover (its ancestor for light dismiss and nesting).
        weak var invoker: NNElement?
        /// The element focused before (focus goes back to it when the element leaves the top layer); a modal dialog's
        /// trigger when nothing was (DOM/NNFocus.dialogOpened).
        weak var previousFocus: NNElement?
        /// Closed or hidden (no longer `:modal` / `:popover-open`, the page no longer inert) but still in the layer: its
        /// `overlay` transitions (`transition: overlay .2s allow-discrete`, CSS Position 4 §3.2: the element and its
        /// ::backdrop stay in the top layer for the transition's time, so their exit shows there). `until`
        /// (CACurrentMediaTime): when it leaves; nil until its style after the close is resolved (`adjust`), which
        /// says whether `overlay` transitions at all.
        var closed = false
        var until: CFTimeInterval?
    }

    private weak var document: NNDocument?
    private(set) var entries: [Entry] = []
    /// Lays out the top layer's boxes against the viewport (as the fixed layer).
    let positioning = NNPositioning()
    /// A dialog's return value (the property), kept per dialog.
    private var returnValues: [ObjectIdentifier: String] = [:]

    init(document: NNDocument) { self.document = document }

    /// A modal dialog came or went (the screen moves the layer: NNScreenController.placeTopLayer).
    var onModalChanged: (() -> Void)?
    private var wasModal = false

    /// How far the screen reaches past the viewport while the layer is hosted over it (CSS px: top, right, bottom,
    /// left; set by the screen, zero otherwise): a modal dialog's backdrop on a viewport edge (the UA's `inset: 0`)
    /// extends to the screen's edge there. Kotlin: NNTopLayer.bleed.
    var bleed: [Double] = [0, 0, 0, 0] {
        didSet {
            guard bleed != oldValue, let document else { return }
            for e in entries where e.kind == .modal { if let el = e.element { el.styleDirty = true; document.contentChanged(el) } }
            document.setNeedsFlush()
        }
    }

    func isOpen(_ el: NNElement) -> Bool { entries.contains { $0.element === el && !$0.closed } }
    /// In the layer: open, or closed and leaving it (`Entry.closed`).
    func inLayer(_ el: NNElement) -> Bool { entries.contains { $0.element === el } }
    var hasModal: Bool { entries.contains { $0.kind == .modal && $0.element != nil && !$0.closed } }
    /// A modal dialog is in the layer, open or leaving it: the layer covers the screen (NNScreenController.placeTopLayer).
    var showsModal: Bool { entries.contains { $0.kind == .modal && $0.element != nil } }
    func entry(_ el: NNElement) -> Entry? { entries.first { $0.element === el && !$0.closed } }
    /// What VoiceOver reads through the layer's root (DOM/NNBoxView+Accessibility): the topmost open modal dialog and what
    /// was shown after it outside it, the page (inert) hidden; nothing without one: the page reaches a popover where it is
    /// in the DOM, as Chrome reads it (ui-sdk-real-core: MAIN read every shown popover twice, first and in its place).
    var readThroughRoot: [NNElement] {
        guard let m = entries.lastIndex(where: { $0.kind == .modal && $0.element != nil && !$0.closed }), let modal = entries[m].element else { return [] }
        return [modal] + entries[(m + 1)...].compactMap(\.element).filter { el in el.closest { $0 === modal } == nil }
    }
    /// The implicit anchor element of an open popover (CSS Anchor Positioning 1 §2.1): the button that showed it.
    func invoker(of el: NNElement) -> NNElement? { entry(el)?.invoker }
    func returnValue(_ el: NNElement) -> String { returnValues[ObjectIdentifier(el)] ?? "" }
    func setReturnValue(_ el: NNElement, _ v: String) { returnValues[ObjectIdentifier(el)] = v }

    /// The element's popover state (`auto`, `manual`, `hint`), nil without the attribute (an invalid value is manual).
    static func popoverState(_ el: NNElement) -> String? {
        guard let v = el.styleAttribute("popover") else { return nil }
        let k = v.lowercased()
        return k == "" || k == "auto" ? "auto" : k == "hint" ? "hint" : "manual"
    }

    // MARK: - Dialogs

    /// HTML's show(): open without the top layer. nil, or the DOMException name to throw.
    @discardableResult
    func show(_ dialog: NNElement) -> String? {
        guard let document else { return nil }
        if dialog.styleAttribute("open") != nil { return isOpen(dialog) ? "InvalidStateError" : nil }
        if beforeToggle(dialog, opening: true) || dialog.styleAttribute("open") != nil { return nil } // cancelled, or a listener opened it
        document.setProps(dialog, ["open": .bool(true)])
        document.queueToggle(dialog, open: true)
        return nil
    }

    /// A dialog's `beforetoggle` (HTML, Chrome 132+), synchronous: cancelable when opening (true: a listener cancelled).
    private func beforeToggle(_ dialog: NNElement, opening: Bool) -> Bool {
        let payload: [String: Any] = opening ? ["oldState": "closed", "newState": "open", "cancelable": true] : ["oldState": "open", "newState": "closed"]
        return document?.dispatchHere("beforeToggle", at: dialog, payload: payload).contains(.preventDefault) == true && opening
    }

    /// HTML's showModal(): open in the top layer, the page inert.
    @discardableResult
    func showModal(_ dialog: NNElement) -> String? {
        guard let document else { return nil }
        if dialog.styleAttribute("open") != nil { return isOpen(dialog) ? nil : "InvalidStateError" }
        guard NNDocument.of(dialog) === document else { return "InvalidStateError" }
        if Self.popoverState(dialog) != nil, isOpen(dialog) { return "InvalidStateError" }
        if beforeToggle(dialog, opening: true) || dialog.styleAttribute("open") != nil { return nil } // cancelled, or a listener opened it
        guard NNDocument.of(dialog) === document, !(Self.popoverState(dialog) != nil && isOpen(dialog)) else { return nil }
        // the open auto and hint popovers close first (HTML: hide all popovers until null)
        for e in entries.reversed() { if let el = e.element, case .popover(let k) = e.kind, k != "manual" { hidePopover(el, strict: false) } }
        document.setProps(dialog, ["open": .bool(true)])
        add(dialog, kind: .modal, invoker: nil)
        document.queueToggle(dialog, open: true)
        return nil
    }

    /// HTML's close(result): the open attribute removed, out of the top layer, the return value set, focus back, then
    /// the close event as a task.
    func close(_ dialog: NNElement, returnValue: String?) {
        guard let document, dialog.styleAttribute("open") != nil else { return }
        _ = beforeToggle(dialog, opening: false)
        guard dialog.styleAttribute("open") != nil else { return } // a listener closed it
        document.setProps(dialog, ["open": nil]) // (setProps → openRemoved takes a <dialog> out of the top layer)
        if isOpen(dialog) { remove(dialog) }
        if let returnValue { returnValues[ObjectIdentifier(dialog)] = returnValue }
        document.queueToggle(dialog, open: false)
        NNEventLoop.afterEvent { [weak document, weak dialog] in
            if let document, let dialog { document.dispatchHere("close", at: dialog) }
        }
    }

    /// HTML's requestClose(result) and a close request (Escape, Android's back): `cancel` (cancelable), then close.
    func requestClose(_ dialog: NNElement, returnValue: String?) {
        guard let document, dialog.styleAttribute("open") != nil else { return }
        if document.dispatchHere("cancel", at: dialog).contains(.preventDefault) { return }
        close(dialog, returnValue: returnValue)
    }

    /// The `open` attribute went away (React, removeAttribute): the dialog leaves the top layer without events.
    func openRemoved(_ dialog: NNElement) {
        if isOpen(dialog) { return remove(dialog) }
        // Closed while parked: no active entry to run remove/adjust on.
        if dialog.attributeOverrides.removeValue(forKey: ":modal") != nil { dialog.attributeOverrides[":in-top-layer"] = nil }
    }

    /// `<form method=dialog>` submitted: its dialog closes with the submitter's value.
    func submitDialogForm(_ form: NNElement, submitter: NNElement?) {
        guard let dialog = form.closest({ $0.tag == "dialog" }) else { return }
        close(dialog, returnValue: submitter?.props["value"].flatMap { $0.string ?? $0.number.map { String($0) } })
    }

    // MARK: - Popovers

    /// HTML's show popover. `strict`: an invalid state gives the exception's name (showPopover), else it is ignored
    /// (an invoker). `beforetoggle` may cancel.
    @discardableResult
    func showPopover(_ el: NNElement, invoker: NNElement? = nil, strict: Bool = true) -> String? {
        guard let document, let state = Self.popoverState(el) else { return strict ? "NotSupportedError" : nil }
        if isOpen(el) { return nil }
        guard NNDocument.of(el) === document, !(el.tag == "dialog" && el.styleAttribute("open") != nil) else { return strict ? "InvalidStateError" : nil }
        if document.dispatchHere("beforeToggle", at: el, payload: ["oldState": "closed", "newState": "open", "cancelable": true]).contains(.preventDefault) { return nil }
        guard !isOpen(el), Self.popoverState(el) == state else { return nil } // a handler showed it, or changed it
        if state == "auto" || state == "hint" {
            // the auto (and hint) popovers that are not its ancestors close; an auto popover closes every hint one
            let ancestors = popoverAncestors(el, invoker: invoker)
            for e in entries.reversed() {
                guard let other = e.element, case .popover(let k) = e.kind, !ancestors.contains(ObjectIdentifier(other)) else { continue }
                if k == "hint" || (state == "auto" && k == "auto") { hidePopover(other) }
            }
        }
        add(el, kind: .popover(state), invoker: invoker)
        document.queueToggle(el, open: true)
        return nil
    }

    @discardableResult
    func hidePopover(_ el: NNElement, strict: Bool = true) -> String? {
        guard let document, Self.popoverState(el) != nil else { return strict ? "NotSupportedError" : nil }
        guard isOpen(el) else { return nil }
        // the popovers shown from inside it close first
        for e in entries.reversed() where e.element !== el {
            if let other = e.element, case .popover = e.kind, popoverAncestors(other, invoker: e.invoker).contains(ObjectIdentifier(el)) { hidePopover(other) }
        }
        document.dispatchHere("beforeToggle", at: el, payload: ["oldState": "open", "newState": "closed"])
        guard isOpen(el) else { return nil }
        remove(el)
        document.queueToggle(el, open: false)
        return nil
    }

    /// togglePopover(force): whether it shows afterwards.
    func togglePopover(_ el: NNElement, force: Bool?, invoker: NNElement? = nil, strict: Bool = true) -> (showing: Bool, error: String?) {
        let error = (force ?? !isOpen(el)) ? showPopover(el, invoker: invoker, strict: strict) : hidePopover(el, strict: strict)
        return (isOpen(el), error)
    }

    /// The open popovers `el` is inside of (its DOM ancestors) or was shown from (an invoker inside one), transitively.
    private func popoverAncestors(_ el: NNElement, invoker: NNElement?) -> Set<ObjectIdentifier> {
        var out: Set<ObjectIdentifier> = []
        var queue: [NNElement] = [el.parent, invoker].compactMap { $0 }
        while let start = queue.popLast() {
            var e: NNElement? = start
            while let cur = e {
                if let entry = entry(cur), case .popover = entry.kind, out.insert(ObjectIdentifier(cur)).inserted, let inv = entry.invoker { queue.append(inv) }
                e = cur.parent
            }
        }
        return out
    }

    // MARK: - Invokers, light dismiss, close requests

    /// The default action of a click on a button with `popovertarget` or `commandfor`: true when it ran.
    func invoke(_ target: NNElement) -> Bool {
        guard let document, let button = target.closest({ $0.tag == "button" || $0.tag == "input" }) else { return false }
        let p = button.props
        let type = button.tag == "input" ? NNFormControl.inputType(button) : (p["type"]?.string ?? "submit").lowercased()
        // a submit or reset button of a form does that instead (HTML's button activation behavior)
        if ["submit", "reset", "image"].contains(type), NNForms.form(of: button, in: document) != nil { return false }
        if let id = (p["commandFor"] ?? p["commandfor"])?.string, let command = p["command"]?.string?.lowercased(),
           let el = document.element(withId: id) {
            switch command {
            case "show-modal" where el.tag == "dialog": showModal(el)
            case "close" where el.tag == "dialog": close(el, returnValue: p["value"]?.string)
            case "request-close" where el.tag == "dialog": requestClose(el, returnValue: p["value"]?.string)
            case "show-popover": showPopover(el, invoker: button, strict: false)
            case "hide-popover": hidePopover(el, strict: false)
            case "toggle-popover": _ = togglePopover(el, force: nil, invoker: button, strict: false)
            default: document.dispatchHere("command", at: el, payload: ["command": command, "source": button.id]) // custom `--x` commands
            }
            return true
        }
        guard let id = (p["popoverTarget"] ?? p["popovertarget"])?.string, let el = document.element(withId: id), Self.popoverState(el) != nil else { return false }
        switch ((p["popoverTargetAction"] ?? p["popovertargetaction"])?.string ?? "toggle").lowercased() {
        case "show": showPopover(el, invoker: button, strict: false)
        case "hide": hidePopover(el, strict: false)
        default: _ = togglePopover(el, force: nil, invoker: button, strict: false)
        }
        return true
    }

    /// A click (before its dispatch): auto and hint popovers outside the clicked element's popover ancestors close
    /// (the click goes on); a `closedby=any` modal dialog's backdrop closes it. A click on inert content (outside the
    /// topmost modal dialog) is dropped: true.
    func click(_ target: NNElement) -> Bool {
        if entries.contains(where: { if case .popover(let k) = $0.kind { return k != "manual" } else { return false } }) {
            var keep = popoverAncestors(target, invoker: nil)
            if isOpen(target) { keep.insert(ObjectIdentifier(target)) }
            // an invoker's own popover stays (its default action toggles it)
            // (React passes `popoverTarget` / `commandFor`; markup and lowercase JSX props pass `popovertarget` / `commandfor`)
            let targetId = { (e: NNElement) in (e.props["popoverTarget"] ?? e.props["popovertarget"] ?? e.props["commandFor"] ?? e.props["commandfor"])?.string }
            if let button = target.closest({ targetId($0) != nil }), let id = targetId(button), let el = document?.element(withId: id) { keep.insert(ObjectIdentifier(el)) }
            for e in entries.reversed() {
                guard let el = e.element, case .popover(let k) = e.kind, k != "manual", !keep.contains(ObjectIdentifier(el)) else { continue }
                hidePopover(el, strict: false)
            }
        }
        guard let modal = entries.last(where: { $0.kind == .modal && !$0.closed })?.element else { return false }
        if target.tag == "::backdrop", target.parent === modal {
            if modal.styleAttribute("closedby")?.lowercased() == "any" { requestClose(modal, returnValue: nil) }
            return false // the click goes on to the dialog
        }
        // inside the dialog or a top-layer element above it
        let index = entries.lastIndex { $0.element === modal } ?? 0
        let above = entries[index...].compactMap(\.element)
        return !above.contains { top in target.closest { $0 === top || $0.parent === top && $0.tag == "::backdrop" } != nil }
    }

    /// Escape on an iPad's keyboard, Android's back: the topmost modal dialog gets a close request, or the topmost auto
    /// popover hides. False when nothing took it.
    func closeRequest() -> Bool {
        for e in entries.reversed() where !e.closed {
            guard let el = e.element else { continue }
            switch e.kind {
            case .modal:
                if el.styleAttribute("closedby")?.lowercased() == "none" { return true }
                requestClose(el, returnValue: nil)
                return true
            case .popover(let k) where k != "manual":
                hidePopover(el, strict: false)
                return true
            default: continue
            }
        }
        return false
    }

    // MARK: - Scripts

    /// forms.js's `topLayer` op on a host instance: `{do, returnValue?, force?, open?}` → the state after it, and the
    /// DOMException to throw (`error`).
    func op(_ el: NNElement, _ args: [String: Any]) -> [String: Any] {
        guard let document else { return [:] }
        var error: String?
        let rv = args["returnValue"] as? String
        switch args["do"] as? String ?? "" {
        case "show": error = show(el)
        case "showModal": error = showModal(el)
        case "close": close(el, returnValue: rv)
        case "requestClose": requestClose(el, returnValue: rv)
        case "showPopover": error = showPopover(el, invoker: (args["source"] as? Int).flatMap(document.element))
        case "hidePopover": error = hidePopover(el)
        case "togglePopover": error = togglePopover(el, force: args["force"] as? Bool, invoker: (args["source"] as? Int).flatMap(document.element)).error
        case "setReturnValue": setReturnValue(el, rv ?? "")
        case "setOpen": // details.open = x, dialog.open = x: the attribute
            let open = args["open"] as? Bool ?? false
            if open != (el.styleAttribute("open") != nil) { document.setProps(el, ["open": open ? .bool(true) : nil]) }
        default: break
        }
        var out: [String: Any] = ["open": el.styleAttribute("open") != nil, "modal": entry(el)?.kind == .modal,
                                  "popoverOpen": entry(el).map { if case .popover = $0.kind { true } else { false } } ?? false,
                                  "returnValue": returnValue(el)]
        if let error { out["error"] = error }
        return out
    }

    // MARK: - The layer

    private func add(_ el: NNElement, kind: Kind, invoker: NNElement?) {
        guard let document else { return }
        // shown again while it leaves the layer: on top again, with the backdrop it has (its transitions reverse)
        let leaving = entries.firstIndex { $0.element === el }.map { entries.remove(at: $0).backdrop }
        let backdrop = leaving ?? NNElement(id: document.allocateNativeId(), tag: "::backdrop", props: [:], text: nil)
        backdrop.parent = el
        let focused = document.focusedElement ?? MainActor.assumeIsolated { Self.focusedField() }
        // focusing steps (DOM/NNFocus): a modal dialog's — an autofocus element, else its first focusable one — once it
        // is laid out (focus goes back to the element focused before, else its opener); a popover's autofocus field,
        // else the focused field outside loses it
        let back = kind == .modal ? NNFocus.dialogOpened(el, trigger: invoker, in: document) : focused
        entries.append(Entry(element: el, kind: kind, backdrop: backdrop, invoker: invoker, previousFocus: back))
        el.attributeOverrides[kind == .modal ? ":modal" : ":popover-open"] = ""
        // the UA's `dialog:-internal-dialog-in-top-layer` (as Chrome's sheet): until the dialog is out of the layer, so it
        // keeps its place while it leaves (`:modal` goes at close)
        if kind == .modal { el.attributeOverrides[":in-top-layer"] = "" }
        stateChanged(el, kind: kind)
        if kind == .modal { return }
        if let auto = Self.autofocusField(in: el), let c = NNForms.control(auto, in: document) { c.focus() }
        else if focused.map({ f in f.closest { $0 === el } == nil }) == true { NNForms.endEditing(document) }
    }

    private func remove(_ el: NNElement) {
        guard let document, let i = entries.firstIndex(where: { $0.element === el && !$0.closed }) else { return }
        // out of the layer once its style after this is resolved (`adjust`: at once, or when its `overlay` transition ends)
        entries[i].closed = true
        let e = entries[i]
        el.attributeOverrides[":modal"] = nil
        el.attributeOverrides[":popover-open"] = nil
        stateChanged(el, kind: e.kind)
        if e.kind == .modal { return NNFocus.dialogClosed(el, restoring: e.previousFocus, in: document) } // DOM/NNFocus
        if let f = e.previousFocus, NNDocument.of(f) === document, let c = NNForms.control(f, in: document) { c.focus() }
        else if let f = MainActor.assumeIsolated({ Self.focusedField() }), f.closest({ $0 === el }) != nil { NNForms.endEditing(document) }
    }

    private func stateChanged(_ el: NNElement, kind: Kind) {
        guard let document else { return }
        document.markTopLayerDirty(el, attribute: kind == .modal ? ":modal" : ":popover-open")
        document.contentChanged(el)
        document.setNeedsFlush()
        inertChanged()
    }

    /// The page and the fixed layer take no touches and leave the accessibility tree while a modal dialog is open.
    private func inertChanged() {
        guard let document else { return }
        let inert = hasModal
        for v in [document.view, document.positioning.fixedRoot.view] as [UIView] {
            v.isUserInteractionEnabled = !inert
            v.accessibilityElementsHidden = inert || v === document.view && document.overlays.pageHidden // a modal sheet open
        }
        positioning.fixedRoot.view.accessibilityViewIsModal = inert
        UIAccessibility.post(notification: .screenChanged, argument: nil)
        let shown = showsModal
        if shown != wasModal { wasModal = shown; onModalChanged?() }
    }

    /// The boxes of this flush's top-layer elements (in document order as synced) and their backdrops' boxes.
    private var collected: [ObjectIdentifier: (box: NNBox, backdrop: NNBox?)] = [:]

    /// Before a flush syncs the tree.
    func begin() {
        collected = [:]
        positioning.begin()
    }

    /// A top-layer element's box met while syncing (NNDocument.syncItems): its backdrop is synced with it.
    func collect(_ el: NNElement, _ box: NNBox, document: NNDocument) {
        var backdrop: NNBox?
        if let e = entries.first(where: { $0.element === el }), let s = e.backdrop.style, s.display != "none" {
            let b = document.ensureBox(e.backdrop)
            let place = NNYoga.Placement(viewportHeight: document.env.height, viewportWidth: document.env.width)
            if !b.isSynced(place, definiteWidth: true) { document.sync(e.backdrop, b, place: place, definiteWidth: true) }
            backdrop = b
        }
        collected[ObjectIdentifier(el)] = (box, backdrop)
    }

    /// After the fixed layer: the top layer's boxes in the order they were shown, each above its backdrop.
    func layout(viewport: CGSize, document view: UIView) {
        prune()
        var boxes: [NNBox] = []
        for e in entries {
            guard let el = e.element, let c = collected[ObjectIdentifier(el)] else { continue }
            if let b = c.backdrop { boxes.append(b) }
            boxes.append(c.box)
        }
        positioning.setFixed(boxes)
        let middle = boxes.compactMap { b in b.owner.flatMap { centered[ObjectIdentifier($0)] }.map { (b, $0) } }
        for (b, c) in middle { // from the start insets (a previous flush moved them)
            if let h = c.h { YGNodeStyleSetPosition(b.yoga, .left, Float(h.0)) }
            if let v = c.v { YGNodeStyleSetPosition(b.yoga, .top, Float(v.0)) }
        }
        positioning.layoutFixed(viewport: viewport, bleed: 0, document: view, floats: document?.floats)
        guard !middle.isEmpty else { return }
        for (b, c) in middle {
            let f = b.layoutFrame
            if let h = c.h { YGNodeStyleSetPosition(b.yoga, .left, Float(h.0 + max(0, (viewport.width - h.0 - h.1 - f.width) / 2))) }
            if let v = c.v { YGNodeStyleSetPosition(b.yoga, .top, Float(v.0 + max(0, (viewport.height - v.0 - v.1 - f.height) / 2))) }
        }
        positioning.layoutFixed(viewport: viewport, bleed: 0, document: view, floats: document?.floats)
    }

    /// Top-layer elements centred between their insets on an axis (`margin: auto`): (start, end) insets per axis.
    private var centered: [ObjectIdentifier: (h: (CGFloat, CGFloat)?, v: (CGFloat, CGFloat)?)] = [:]

    /// A parked route keeps its open dialogs, but they must not lock or cover the next page.
    func prune() {
        guard let document else { return }
        let before = entries.count
        entries.removeAll { e in
            guard let el = e.element else { return true }
            var root = el
            while let parent = root.parent { root = parent }
            if root === document.root { return false }
            centered[ObjectIdentifier(el)] = nil
            // Popovers are not restored. Leaving :popover-open behind unhides a box that hidePopover cannot close.
            if case .popover = e.kind {
                el.attributeOverrides[":popover-open"] = nil
                document.markTopLayerDirty(el, attribute: ":popover-open")
            }
            if root.parkedEnv != nil, e.kind == .modal, !e.closed { root.parkedDialogs.append(e) }
            return true
        }
        if entries.count != before { inertChanged() }
    }

    /// Restore before style resolution. Replaying showModal would refocus the field and fire events again.
    func restoreDialogs(_ root: NNElement) {
        let dialogs = root.parkedDialogs
        guard !dialogs.isEmpty else { return }
        root.parkedDialogs = []
        let before = entries.count
        for e in dialogs {
            guard let el = e.element, el.attributeOverrides[":modal"] != nil, el.closest({ $0 === root }) != nil else { continue }
            entries.append(e)
            el.styleDirty = true // recompute centring and backdrop insets for the current viewport
            document?.contentChanged(el)
        }
        if entries.count != before { inertChanged() }
    }

    /// While styling a top-layer element: it is positioned against the viewport (`static`/`relative` compute to
    /// `absolute`, laid out here as fixed), and its backdrop's style is resolved.
    func adjust(_ el: NNElement, _ s: inout NNComputedStyle, rules: NNRuleSet, document: NNDocument, containers: NNContainers) {
        guard let i = entries.firstIndex(where: { $0.element === el }) else { return }
        if entries[i].closed { // leaving: for as long as `overlay` transitions in the style it has now
            let now = CACurrentMediaTime()
            if entries[i].until == nil {
                let t = NNLayoutAnimations.discreteTransition("overlay", in: s)
                let until = now + (t.map { $0.delay + $0.duration } ?? 0)
                entries[i].until = until
                if t != nil {
                    document.after(until - now) { [weak document, weak el] in
                        guard let document, let el, document.topLayer.entries.contains(where: { $0.element === el && $0.closed }) else { return }
                        el.styleDirty = true
                        document.setNeedsFlush()
                    }
                }
            }
            if now >= (entries[i].until ?? now) - 0.004 {
                entries.remove(at: i).backdrop.box = nil
                centered[ObjectIdentifier(el)] = nil
                if el.attributeOverrides[":in-top-layer"] != nil { // styled without the UA's top-layer rule by the next flush
                    el.attributeOverrides[":in-top-layer"] = nil
                    el.rules = nil
                    el.styleDirty = true
                    document.setNeedsFlush()
                }
                if wasModal != showsModal { DispatchQueue.main.async { [weak self] in self?.inertChanged() } } // after this flush
                return
            }
            // no target meanwhile, nor its backdrop: taps reach the page from close() on (Chrome hit-tests neither)
            s[.pointerEvents] = .keyword("none")
        }
        let e = entries[i]
        if s[.position].keyword != "fixed" { s[.position] = .keyword("fixed") }
        // both insets around a fit-content size (the UA's dialog and popover): CSS shrinks the box to its content at the
        // start inset, or centres it between the insets when both margins are auto (CSS 2 §10.3.7, §10.6.4); Yoga
        // stretches it instead. Laid out from the start inset, then placed (layout below).
        let auto = NNStyleValue.keyword("auto"), fit = NNStyleValue.keyword("fit-content")
        var center: (h: (CGFloat, CGFloat)?, v: (CGFloat, CGFloat)?) = (nil, nil)
        if s[.width] == fit, let l = s[.left].number, let r = s[.right].number {
            s[.right] = auto
            if s[.marginLeft] == auto, s[.marginRight] == auto { center.h = (CGFloat(l), CGFloat(r)); s[.marginLeft] = .number(0); s[.marginRight] = .number(0) }
        }
        if s[.height] == fit, let top = s[.top].number, let b = s[.bottom].number {
            s[.bottom] = auto
            if s[.marginTop] == auto, s[.marginBottom] == auto { center.v = (CGFloat(top), CGFloat(b)); s[.marginTop] = .number(0); s[.marginBottom] = .number(0) }
        }
        centered[ObjectIdentifier(el)] = center.h == nil && center.v == nil ? nil : center
        var b = NNStyleResolver.compute(rules, table: document.styles, env: document.env, state: el.styleState, node: el, parent: s,
                                        layoutParentDisplay: "block", containers: containers, pseudo: .backdrop)
        // a backdrop first rendered: its `@starting-style` entries (`@starting-style { dialog[open]::backdrop {…} }`)
        var starting: (base: NNComputedStyle, with: NNComputedStyle)?
        if e.backdrop.style == nil, rules.hasStarting {
            var env = document.env
            env.starting = true
            starting = (b, NNStyleResolver.compute(rules, table: document.styles, env: env, state: el.styleState, node: el, parent: s,
                                                   layoutParentDisplay: "block", containers: containers, pseudo: .backdrop))
        }
        if b[.position].keyword != "fixed" { b[.position] = .keyword("fixed") }
        if b.display == "contents" || b.display.hasPrefix("inline") { b[.display] = .keyword("block") }
        if e.kind == .modal { // to the screen's edges where it is on the viewport's (`bleed`)
            for (i, p) in [NNProp.top, .right, .bottom, .left].enumerated() where bleed[i] > 0 && b[p].number == 0 { b[p] = .number(-bleed[i]) }
        }
        if e.closed { b[.pointerEvents] = .keyword("none") }
        if e.backdrop.style != b {
            if let start = starting.flatMap({ document.startingStyle(b, base: $0.base, with: $0.with, parent: s) }) {
                e.backdrop.startingStyle = start
                document.pendingStarts.append(e.backdrop)
            }
            e.backdrop.style = b
            document.restyled.insert(ObjectIdentifier(e.backdrop))
            e.backdrop.box?.placement = nil
            e.backdrop.box?.needsSync = true
        }
    }

    /// The fields that can take focus in a top-layer element: the `autofocus` one.
    private static func autofocusField(in el: NNElement) -> NNElement? {
        var stack = [el]
        while let cur = stack.popLast() {
            if cur !== el, cur.props["autoFocus"]?.bool == true || cur.props["autofocus"] != nil, ["input", "textarea", "select"].contains(cur.tag) { return cur }
            stack.append(contentsOf: cur.children.reversed().filter { !$0.isText })
        }
        return nil
    }

    /// The element of the field being edited, if any.
    @MainActor
    private static func focusedField() -> NNElement? {
        var v = UIResponder.nnCurrentFirstResponder as? UIView
        while let cur = v, !(cur is NNFormControl) { v = cur.superview }
        return (v as? NNFormControl)?.element
    }
}

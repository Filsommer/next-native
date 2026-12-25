// Keyboard focus on the native DOM (SPEC §17.4): the document's focused element (a
// text field with the keyboard, or a button, link, checkbox… focused by Tab, `focus()` or a dialog), Chrome's sequential
// focus order (tabindex > 0 ascending, then tabindex 0 and the focusable elements in tree order; tabindex=-1 only
// programmatically; a modal dialog keeps Tab inside), Enter/Space activation as the web's, and `:focus`,
// `:focus-visible`, `:focus-within`. Taps do not focus (as Safari on iOS): `:focus-visible` comes from the keyboard,
// and script focus is visible unless the last input was a touch (Chrome's rule). Focus moves VoiceOver to the element
// (NNBoxView+Accessibility). Kotlin twin: dom/NNFocus.kt (lockstep).

import UIKit

enum NNFocus {
    /// `tabindex` by HTML's rules for parsing integers (nil: none, not an integer or out of the 32-bit range: Chrome's
    /// `tabIndex` of `tabindex="1e20"` is no attribute; `"5abc"` is 5).
    static func tabIndex(_ el: NNElement) -> Int? { NNCounters.htmlInteger(el.props["tabIndex"]) }

    /// Focusable by default (HTML's focusable areas without tabindex).
    private static func focusableByDefault(_ el: NNElement) -> Bool {
        switch el.tag {
        case "a", "area": return el.href != nil
        case "button", "select", "textarea": return true
        case "input": return NNFormControl.inputType(el) != "hidden"
        case "summary": return el.parent?.tag == "details" && el.parent?.children.first(where: { $0.tag == "summary" }) === el
        default: return el.props["contentEditable"].map { $0.bool ?? ($0.string != "false") } == true
        }
    }

    /// `focus()` focuses it: focusable by default or any tabindex, not disabled, rendered.
    static func isFocusable(_ el: NNElement, includingUnbuiltRows: Bool = false) -> Bool {
        guard !el.isText, focusableByDefault(el) || tabIndex(el) != nil else { return false }
        if ["button", "input", "select", "textarea"].contains(el.tag), NNForms.isDisabled(el) { return false }
        return isRendered(el, includingUnbuiltRows: includingUnbuiltRows)
    }

    /// Virtual rows retain their controls before they have styles. Resolve the candidate's actual
    /// visibility before taking focus. Include it here so its scroller does not become an extra stop.
    static func isTabbable(_ el: NNElement) -> Bool { isFocusable(el, includingUnbuiltRows: true) && (tabIndex(el) ?? 0) >= 0 }

    /// A recycled row keeps its last style. Refresh edits before they can hide a stop or suppress its scroller.
    private static func refreshRecycledStyle(_ el: NNElement, in document: NNDocument) {
        guard el.styleDirty, el.style != nil, el.box == nil,
              let row = el.closest({ $0.listParent?.virtual != nil }), let container = row.listParent else { return }
        document.resolveRowStyles(row, in: container, force: false)
    }

    private static func radioName(_ el: NNElement) -> String? {
        guard el.tag == "input", NNFormControl.inputType(el) == "radio",
              let name = el.props["name"]?.string, !name.isEmpty else { return nil }
        return name
    }

    /// The first eligible radio reached from the current stop can take focus in a fresh group.
    /// Later visits return to the checked member, then the last focused member. A scroller
    /// with no remaining stops can itself take focus. Share the search across all scrollers.
    private final class RadioStops {
        private struct Group {
            var checked: NNElement?
            var remembered: NNElement?
        }
        let root: NNElement?
        let excluding: Set<ObjectIdentifier>
        private var groups: [String: Group]?
        private var formIds: [String: Int] = [:]

        init(root: NNElement? = nil, excluding: Set<ObjectIdentifier> = []) {
            self.root = root
            self.excluding = excluding
        }

        private func key(_ el: NNElement, _ name: String, in document: NNDocument) -> String {
            // Explicit form owners otherwise require a document walk for every peer.
            let id = el.props["form"]?.string
            if let id, let owner = formIds[id] { return "\(owner)/\(name)" }
            let owner = NNForms.form(of: el, in: document)?.id ?? 0
            if let id { formIds[id] = owner }
            return "\(owner)/\(name)"
        }

        private func collect(in document: NNDocument) -> [String: Group] {
            var choices: [String: Group] = [:]
            guard let scope = root ?? NNFocus.scope(document) ?? document.root else { return choices }
            func walk(_ e: NNElement) {
                if e.isText { return }
                if let name = radioName(e),
                   NNForms.control(e, in: document)?.checked ?? e.props["checked"]?.bool ?? e.props["defaultChecked"]?.bool ?? false,
                   !excluding.contains(ObjectIdentifier(e)) {
                    refreshRecycledStyle(e, in: document)
                    if isTabbable(e) { choices[key(e, name, in: document), default: Group()].checked = e }
                }
                e.children.forEach(walk)
            }
            walk(scope)
            for (ref, group) in document.focusedRadios.values {
                if let e = ref.element, let name = radioName(e), e.closest({ $0 === scope }) != nil,
                   key(e, name, in: document) == group { choices[group, default: Group()].remembered = e }
            }
            return choices
        }

        func admits(_ el: NNElement, in document: NNDocument) -> Bool {
            guard let name = radioName(el) else { return true }
            if groups == nil { groups = collect(in: document) }
            guard groups?.isEmpty == false else { return true }
            let id = key(el, name, in: document)
            guard var group = groups?[id] else { return true }
            // Only style an unseen checked peer when it would displace a different stop.
            if let checked = group.checked, checked !== el, checked.box == nil, checked.style == nil || checked.styleDirty,
               let row = checked.closest({ $0.listParent?.virtual != nil }), let container = row.listParent {
                document.resolveRowStyles(row, in: container, force: false)
                if !isTabbable(checked) { group.checked = nil; groups?[id] = group }
            }
            guard let chosen = group.checked ?? group.remembered else { return true }
            return chosen === el
        }
    }

    /// Chrome's keyboard-focusable scrollers (Chrome 130+): an `overflow: auto | scroll` box without tabindex that has
    /// something to scroll and no keyboard-focusable element inside is a Tab stop (a chat list, a photo carousel), and the
    /// arrow and page keys then scroll it (NNFormsBridge.keyScroll). As Chrome 157 (a11y-android-presented-screens-skeptic
    /// §4): a `tabindex=-1` descendant does not count, an inner scroller that is a stop does (the outer one is none).
    static func isScrollerStop(_ el: NNElement, in document: NNDocument) -> Bool {
        let radios = RadioStops()
        return isScrollerStop(el, in: document, radios: radios)
    }

    private static func isScrollerStop(_ el: NNElement, in document: NNDocument, radios: RadioStops) -> Bool {
        guard let s = el.style else { return false }
        let x = s[.overflowX].keyword, y = s[.overflowY].keyword
        let sx = x == "auto" || x == "scroll", sy = y == "auto" || y == "scroll"
        guard sx || sy, el.box != nil, el.tag != "html", el.tag != "body", tabIndex(el) == nil, isRendered(el) else { return false }
        let scrolls = MainActor.assumeIsolated { () -> Bool in
            let g = NNFormsBridge.geometry(el, in: document)
            func d(_ k: String) -> Double { (g[k] as? Double) ?? Double((g[k] as? CGFloat) ?? 0) }
            return sx && d("scrollWidth") > d("clientWidth") + 0.5 || sy && d("scrollHeight") > d("clientHeight") + 0.5
        }
        guard scrolls else { return false }
        func focusableIn(_ e: NNElement) -> Bool {
            e.children.contains { c in
                refreshRecycledStyle(c, in: document)
                return !c.isText && ((isTabbable(c) && radios.admits(c, in: document)) || c.tag == "nn-web"
                    || isScrollerStop(c, in: document, radios: radios) || focusableIn(c))
            }
        }
        return !focusableIn(el)
    }

    /// Rendered and not inert: no `display: none` / `hidden` / `inert` / `visibility: hidden` on it or an ancestor, not
    /// in a closed <details> (its summary excepted), no ancestor leaving with its `display` held. A route sheet's slot
    /// boundary (`display: none` in the page, Presentation/NNRouteSheet) counts as shown: its content is the sheet's.
    static func isRendered(_ el: NNElement, includingUnbuiltRows: Bool = false) -> Bool {
        if let v = el.style?[.visibility].keyword, v == "hidden" || v == "collapse" { return false }
        var e: NNElement? = el
        while let cur = e {
            if cur.tag == "nn-overlay" { return isOpenOverlay(cur) } // its parts are laid out in their own presentation
            if cur.tag == NNSegments.tag, cur !== el, cur.style?.display == "none", !cur.isHidden { e = cur.parent; continue } // (a route sheet's)
            if cur.style == nil && !(includingUnbuiltRows && cur.closest({ $0.listParent?.virtual != nil }) != nil) { return false }
            if cur.isHidden || cur.style?.display == "none" || cur.props["inert"].map({ $0.bool != false }) == true { return false }
            if cur.displayHold != nil { return false } // leaving: inert while its `display` is held (NNDocument.inertScope)
            if let p = cur.parent, NNDocument.isClosedDetails(p), cur.tag != "summary" { return false }
            e = cur.parent
        }
        return true
    }

    /// An overlay of the Base UI / Radix shims (Presentation/NNOverlays) is open: its parts are shown, in the page or
    /// presented (a sheet's `nn-overlay` itself has `display: none` in the page).
    static func isOpenOverlay(_ el: NNElement) -> Bool { !el.overlaySuppressed && el.props["open"]?.bool == true }

    /// Not walked for focus: text, hidden, `display: none` (an overlay: closed).
    private static func skipped(_ el: NNElement) -> Bool {
        el.isText || el.isHidden || (el.tag == "nn-overlay" ? !isOpenOverlay(el) : el.style?.display == "none")
    }

    /// An open modal Dialog, AlertDialog or Drawer of the Base UI / Radix shims (their `nn-overlay`).
    static func isModalOverlay(_ el: NNElement) -> Bool {
        el.tag == "nn-overlay" && isOpenOverlay(el) && ["dialog", "alert-dialog", "drawer"].contains(el.props["kind"]?.string ?? "")
            && el.props["modal"]?.bool != false
    }

    /// What Tab moves within: the topmost modal <dialog>, else the last open modal of the shims or `aria-modal` dialog
    /// that holds the keyboard focus in tree order, else the page. (An `aria-modal` dialog is modal only while focus is in
    /// it, as WebKit's AXObjectCache::updateCurrentModalNode: a dialog an app opens without moving focus leaves the page
    /// readable, as in Safari and Chrome; Chrome with renderer accessibility prunes once focus is inside too; juno-a11y-audit.)
    static func scope(_ document: NNDocument) -> NNElement? {
        if let modal = document.topLayer.entries.last(where: { $0.kind == .modal && $0.element != nil && !$0.closed })?.element { return modal }
        var found: NNElement?
        func walk(_ el: NNElement) {
            guard !skipped(el) || isRouteSheetSlot(el) else { return }
            if isModalOverlay(el) || ["dialog", "alertdialog"].contains(el.props["role"]?.string ?? (el.tag == "dialog" ? "dialog" : ""))
                && NNAccessibility.isTrue(el.props["aria-modal"]) && document.focusedElement?.closest({ $0 === el }) != nil {
                found = el // the last one in tree order: the innermost / latest
            }
            el.children.forEach(walk)
        }
        if let root = document.root { walk(root) }
        return found
    }

    /// A parallel slot's boundary hidden in the page while a route sheet shows its content (Presentation/NNRouteSheet): a
    /// Dialog at its top is the sheet's card and is modal there (Android NNFocus.isRouteSheetSlot).
    static func isRouteSheetSlot(_ el: NNElement) -> Bool {
        el.tag == NNSegments.tag && !NNSegments.isChildrenSlot(el.props) && el.style?.display == "none"
    }

    /// The open modal dialog, once per flush: the page behind it is out of the accessibility tree (as WebKit prunes it
    /// for a focused `aria-modal` dialog; VoiceOver's `accessibilityViewIsModal` only hides a view's siblings) and out of Tab's reach.
    static func modal(_ document: NNDocument) -> NNElement? {
        if document.modalCache.flush != document.flushes { document.modalCache = (document.flushes, NNWeakElement(element: scope(document))) }
        return document.modalCache.element.element
    }

    /// Neither inside the open modal nor around it.
    static func outsideModal(_ el: NNElement, in document: NNDocument) -> Bool {
        guard let m = modal(document) else { return false }
        return el.closest({ $0 === m }) == nil && m.closest({ $0 === el }) == nil
    }

    /// The sequential focus order of the scope (HTML §6.6.3, as Chrome orders it): tabindex > 0 ascending (ties in
    /// tree order), then tabindex 0 and the focusable elements in tree order.
    /// Include fresh group members for movement from either side or between members.
    static func order(_ document: NNDocument, scope: NNElement? = nil, excluding: Set<ObjectIdentifier> = []) -> [NNElement] {
        let root = scope ?? self.scope(document) ?? document.root
        let radios = RadioStops(root: root, excluding: excluding)
        var positive: [(Int, NNElement)] = [], normal: [NNElement] = []
        func add(_ el: NNElement) {
            if !excluding.isEmpty && excluding.contains(ObjectIdentifier(el)) { return }
            guard radios.admits(el, in: document) else { return }
            let t = tabIndex(el) ?? 0
            if t > 0 { positive.append((t, el)) } else { normal.append(el) }
        }
        func walk(_ el: NNElement) {
            refreshRecycledStyle(el, in: document)
            guard !skipped(el), el.props["inert"].map({ $0.bool != false }) != true else {
                normal += systemTabItems(el, in: document) // the system tab bar's items at its markup's place
                return
            }
            if el.tag == "nn-web", MainActor.assumeIsolated({ island(el, in: document).map { $0.takesTab && (!el.isAbsentWebIsland || $0.overlayDrawn) } ?? false }) {
                normal.append(el) // a web island: its page's own order at its place (enterIsland); with nothing in flow, while its portals show
            } else if isTabbable(el) || isScrollerStop(el, in: document, radios: radios) {
                add(el)
            }
            if let p = el.parent, NNDocument.isClosedDetails(p), el.tag != "summary" { return }
            if NNDocument.isClosedDetails(el) { el.children.first { $0.tag == "summary" }.map(walk); return }
            el.children.forEach(walk)
        }
        if let root { walk(root) }
        return positive.enumerated().sorted { ($0.element.0, $0.offset) < ($1.element.0, $1.offset) }.map(\.element.1) + normal
    }

    /// The items of the system tab bar (Navigation/NNSystemTabBar, NNTabBarHost) when `el` is the markup tab bar it
    /// stands in for (hidden): Tab stops at the markup's place, as Chrome's links of that bar; the router shows their
    /// focus on the bar and Return / Space do what a tap on the item does.
    static func systemTabItems(_ el: NNElement, in document: NNDocument) -> [NNElement] {
        guard el.isHidden, document.systemTabBars, el.props["data-nn-primitive"]?.string == "tab-bar",
              el.usesSystemTabs else { return [] }
        var out: [NNElement] = []
        func walk(_ e: NNElement) {
            for c in e.children where !c.isText {
                if c.props["data-nn-tab"] != nil || c.props["data-nn-tab-action"] != nil { out.append(c) } else { walk(c) }
            }
        }
        walk(el)
        return out
    }

    static func isSystemTabItem(_ el: NNElement, in document: NNDocument) -> Bool {
        guard el.props["data-nn-tab"] != nil || el.props["data-nn-tab-action"] != nil,
              let bar = el.closest({ $0.props["data-nn-primitive"]?.string == "tab-bar" }) else { return false }
        return systemTabItems(bar, in: document).contains { $0 === el }
    }

    // MARK: - Moving focus

    /// A hidden candidate can change the stop for its radio group or scroller. Resolve a run of
    /// candidates before rebuilding the order so a long run of hidden buttons costs one walk.
    private static func nextStop(after current: NNElement?, forward: Bool, in document: NNDocument) -> NNElement? {
        var rejected = Set<ObjectIdentifier>()
        while true {
            let list = order(document, excluding: rejected)
            guard !list.isEmpty else { return nil }
            let start: Int
            if let current, let i = list.firstIndex(where: { $0 === current }) {
                start = (i + (forward ? 1 : list.count - 1)) % list.count
            } else if let current, let i = list.firstIndex(where: { follows($0, current) }) {
                start = forward ? i : (i + list.count - 1) % list.count
            } else { start = forward ? 0 : list.count - 1 }
            let count = rejected.count
            for offset in 0..<list.count {
                let el = list[(start + (forward ? offset : list.count - offset)) % list.count]
                guard el.style == nil, let row = el.closest({ $0.listParent?.virtual != nil }), let container = row.listParent else { break }
                document.resolveRowStyles(row, in: container, force: false)
                if isFocusable(el) { break }
                rejected.insert(ObjectIdentifier(el))
            }
            if rejected.count == count { return list[start] }
        }
    }

    /// Missing server rows between the current stop and its mounted neighbor can change where
    /// Tab goes. Only a wrap or a move through positive tabindex can require a global search.
    final class PendingTab {
        private let root, modal, focused, current: NNElement?
        private let forward, fromIsland: Bool
        private let searches: [NNVirtualList.TabSearch]
        private var position = 0
        var queued: [Bool] = []

        init?(_ document: NNDocument, after current: NNElement?, forward: Bool, fromIsland: Bool) {
            let lists = document.virtual.lists.filter { $0.buildsChildren }
            guard !lists.isEmpty else { return nil }
            let modal = scope(document)
            let stops = order(document, scope: modal)
            let i = current.flatMap { c in stops.firstIndex { $0 === c } }
            // A scroller loses its fallback stop when its first positive descendant
            // appears. Keep looking through these scrollers for a stable neighbor.
            let step = forward ? 1 : -1
            var adjacent: NNElement?
            if let i {
                var j = i + step
                while stops.indices.contains(j) {
                    let el = stops[j]
                    if isTabbable(el) || !lists.contains(where: { $0.container?.closest { $0 === el } != nil }) {
                        adjacent = el
                        break
                    }
                    j += step
                }
            }
            let priority = current.flatMap(tabIndex) ?? 0
            let global = priority > 0 || adjacent == nil || (adjacent.flatMap(tabIndex) ?? 0) > 0
            // A tentative last scroller can still contain an ordinary stop before wrap.
            let tentative = priority == 0 && adjacent == nil && i.map { stops.indices.contains($0 + step) } == true
            var jobs: [NNVirtualList.TabSearch] = []
            for list in lists {
                guard let container = list.container, isRendered(container),
                      modal == nil || container.closest({ $0 === modal }) != nil else { continue }
                let row = current?.closest { $0.listParent?.virtual === list }
                if !global, let current, let adjacent {
                    if let row {
                        if adjacent.closest({ $0 === row }) != nil { continue }
                    } else {
                        if current !== container && follows(container, current) != forward { continue }
                        if adjacent.closest({ $0 === container }) == nil && container.closest({ $0 === adjacent }) == nil
                            && follows(adjacent, container) != forward { continue }
                    }
                }
                let after = current.map { follows(container, $0) } ?? forward
                let ordinaryFirst = tentative && row == nil && after == forward
                jobs.append(NNVirtualList.TabSearch(list, from: row.flatMap(list.index), forward: forward,
                    priority: global && !ordinaryFirst ? priority : nil, after: after))
            }
            guard !jobs.isEmpty else { return nil }
            searches = jobs
            self.forward = forward
            self.fromIsland = fromIsland
            self.current = current
            root = document.root
            focused = document.focusedElement
            self.modal = modal
        }

        func advance(_ document: NNDocument) -> Bool {
            let deadline = CACurrentMediaTime() + NNVirtualState.budget
            while position < searches.count {
                if !searches[position].advance(in: document, until: deadline) {
                    document.pendingTab = self
                    DispatchQueue.main.async { [weak self, weak document] in
                        guard let self, let document, document.pendingTab === self else { return }
                        document.pendingTab = nil
                        guard self.valid(in: document) else { return }
                        _ = self.advance(document)
                    }
                    return true
                }
                position += 1
            }
            for search in searches { search.prepare(in: document) }
            let moved = finishMove(document, current: current, forward: forward, fromIsland: fromIsland)
            for direction in queued {
                guard root === document.root else { break }
                move(document, forward: direction)
            }
            return moved
        }

        func valid(in document: NNDocument) -> Bool {
            guard !document.pointerInput, root === document.root, focused === document.focusedElement,
                  current === startingPoint(document), modal === scope(document) else { return false }
            return searches.allSatisfy { job in
                guard let container = job.list.container, isRendered(container) else { return false }
                return document.virtual.lists.contains { $0 === job.list }
            }
        }
    }

    private static func startingPoint(_ document: NNDocument) -> NNElement? {
        document.focusedElement ?? document.focusStart.flatMap { s in
            sequence(first: s, next: \.parent).reduce(s) { $1 } === document.root ? s : nil
        }
    }

    /// Tab / Shift-Tab: the next (previous) element of the order after the focused one, wrapping around (an app has no
    /// browser UI to move to); with nothing focused, after (before) the starting point: the element pressed or focused
    /// last (Chrome: a tap on text, then Tab, goes to the next focusable element after it). False when nothing in the
    /// scope can take focus.
    /// `fromIsland`: Tab went on past a web island's page (leftIsland), part of the same key's pass.
    @discardableResult
    static func move(_ document: NNDocument, forward: Bool, fromIsland: Bool = false) -> Bool {
        if let pending = document.pendingTab {
            if pending.valid(in: document) { pending.queued.append(forward); return true }
            document.pendingTab = nil
        }
        document.pointerInput = false
        if !fromIsland { document.tabPassIsland = nil }
        if let view = MainActor.assumeIsolated({ NNWebIslands.shared.focusedIsland }), let el = view.islandElement, NNDocument.of(el) === document,
           !outsideModal(el, in: document) { // (behind an open modal: Tab stays in the modal, below)
            MainActor.assumeIsolated { view.focusTab(forward: forward) } // focus is in a web island's page: its next stop or out
            return true
        }

        let current = startingPoint(document)
        if !document.virtual.lists.isEmpty, let pending = PendingTab(document, after: current, forward: forward, fromIsland: fromIsland) {
            return pending.advance(document)
        }
        return finishMove(document, current: current, forward: forward, fromIsland: fromIsland)
    }

    private static func finishMove(_ document: NNDocument, current: NNElement?, forward: Bool, fromIsland: Bool) -> Bool {
        guard let next = nextStop(after: current, forward: forward, in: document) else { return false }
        if next.tag == "nn-web", let view = MainActor.assumeIsolated({ island(next, in: document) }) { // into the island's page
            // back at the island this Tab entered first: no stop in the scope takes focus (pages without a tabbable
            // element), and Tab ends as Chrome's does (else tabOut -> leftIsland -> move would go round forever)
            if fromIsland, next === document.tabPassIsland { return false }
            if document.tabPassIsland == nil { document.tabPassIsland = next }
            if let f = document.focusedElement { if let c = NNForms.control(f, in: document), c.isField { blurField(c) } else { set(nil, visible: false, in: document) } }
            document.focusStart = next
            MainActor.assumeIsolated { view.focusEnter(forward: forward) }
            return true
        }
        return focus(next, in: document, visible: true)
    }

    @MainActor
    private static func island(_ el: NNElement, in document: NNDocument) -> NNWebIslandView? { document.hostedView(for: el) as? NNWebIslandView }

    /// The island's page took focus (a tap in it, Tab into it): native focus leaves, Tab goes on from the island.
    static func islandFocused(_ el: NNElement, in document: NNDocument) {
        if let f = document.focusedElement, !(NNForms.control(f, in: document)?.isField ?? false) { set(nil, visible: false, in: document) }
        document.focusStart = el
    }

    /// Tab went past the island page's last (first) stop: the next (previous) native stop after (before) the island.
    static func leftIsland(_ el: NNElement, forward: Bool, in document: NNDocument) {
        document.focusStart = el
        if document.focusedElement == nil { move(document, forward: forward, fromIsland: true) }
    }

    /// Focuses `el`: a text field takes the keyboard (UIKit's first responder: its own focus path sets the states);
    /// anything else gets `:focus` (and `:focus-visible` when `visible`, by default as Chrome decides for script focus).
    @discardableResult
    static func focus(_ el: NNElement, in document: NNDocument, visible: Bool? = nil, scroll: Bool = true,
                      returningFromDialog: Bool = false) -> Bool {
        let virtual = !document.virtual.lists.isEmpty && el.closest({ $0.listParent?.virtual != nil }) != nil
        if virtual && el.box == nil { document.buildRow(around: el, measurePrefix: false) }
        guard isFocusable(el) || isSystemTabItem(el, in: document) || isScrollerStop(el, in: document) else { return false }
        if let c = NNForms.control(el, in: document), c.focus() {
            // A blur handler can redirect focus. Reveal only the winning target.
            if document.focusedElement === el {
                MainActor.assumeIsolated {
                    if virtual && scroll { NNFormsBridge.scrollIntoView(el, in: document, block: "nearest", smooth: false, rowPrepared: true) }
                    announce(el, in: document, returningFromDialog: returningFromDialog)
                }
            }
            return true
        }
        let show = visible ?? (!document.pointerInput || document.focusVisible)
        if document.focusedElement !== el, let old = document.focusedElement, let c = NNForms.control(old, in: document), c.isField {
            blurField(c) // the field's own blur clears its states
        }
        set(el, visible: show, in: document)
        MainActor.assumeIsolated {
            if scroll && document.focusedElement === el { NNFormsBridge.scrollIntoView(el, in: document, block: "nearest", smooth: false, rowPrepared: virtual) }
            NNScreenController.of(document)?.takeKeyboardFocus()
            announce(el, in: document, returningFromDialog: returningFromDialog)
        }
        return true
    }

    /// `blur()`, a tap elsewhere: the focused element (not a text field: UIKit ends its editing) loses focus.
    static func blur(_ document: NNDocument, _ el: NNElement? = nil) {
        guard let cur = document.focusedElement, el == nil || el === cur else { return }
        if let c = NNForms.control(cur, in: document), c.isField { blurField(c); return }
        set(nil, visible: false, in: document)
    }

    /// A text field's own focus change (NNForms.focusChanged): it becomes the focused element, an element focused
    /// before it loses focus first.
    static func fieldFocusChanged(_ el: NNElement, _ focused: Bool, in document: NNDocument) {
        if focused {
            if let old = document.focusedElement, old !== el, !(NNForms.control(old, in: document)?.isField ?? false) { set(nil, visible: false, in: document) }
            document.focusedElement = el
            document.focusStart = el
            document.focusVisible = true
        } else if document.focusedElement === el {
            document.focusedElement = nil
            document.focusVisible = false
        }
    }

    /// A text field loses focus: the keyboard goes (its own end of editing clears its states).
    private static func blurField(_ c: NNFormControl) { c.blur() }

    /// The states and events of a non-field focus change: blur/focusout on the old element, focus/focusin on the new.
    private static func set(_ el: NNElement?, visible: Bool, in document: NNDocument) {
        let old = document.focusedElement
        if old === el {
            if let el, document.focusVisible != visible { document.focusVisible = visible; document.setState(.focusVisible, visible, of: el) }
            return
        }
        if let old {
            states(old, false, visible: false, in: document)
            NNEventLoop.focusEvent { [weak document, weak old] in if let document, let old { document.dispatch("blur", at: old) } }
        }
        document.focusedElement = el
        document.focusVisible = el != nil && visible
        if (old.map { isSystemTabItem($0, in: document) } ?? false) || (el.map { isSystemTabItem($0, in: document) } ?? false) {
            MainActor.assumeIsolated { (NNScreenController.of(document)?.navigator as? NNRouter)?.systemTabFocused(el.flatMap { isSystemTabItem($0, in: document) ? $0 : nil }) }
        }
        if let el {
            document.focusStart = el
            if let name = radioName(el) {
                let key = "\(NNForms.form(of: el, in: document)?.id ?? 0)/\(name)"
                if let old = document.focusedRadios.first(where: { $0.value.group == key })?.key {
                    document.focusedRadios.removeValue(forKey: old)
                }
                document.focusedRadios[ObjectIdentifier(el)] = (NNWeakElement(element: el), key)
            }
            MainActor.assumeIsolated { NNWebIslands.shared.nativeClick() } // one page: an island page's focused element blurs
            states(el, true, visible: visible, in: document)
            NNEventLoop.focusEvent { [weak document, weak el] in if let document, let el { document.dispatch("focus", at: el) } }
        }
    }

    private static func states(_ el: NNElement, _ on: Bool, visible: Bool, in document: NNDocument) {
        document.setState(.focus, on, of: el)
        document.setState(.focusVisible, on && visible, of: el)
        var a = el.parent
        while let cur = a { document.setState(.focusWithin, on, of: cur); a = cur.parent }
    }

    /// Whether `a` comes after `b` in tree order.
    private static func follows(_ a: NNElement, _ b: NNElement) -> Bool {
        func path(_ e: NNElement) -> [NNElement] { Array(sequence(first: e, next: \.parent).reversed()) }
        let pa = path(a), pb = path(b)
        var i = 0
        while i < pa.count, i < pb.count, pa[i] === pb[i] { i += 1 }
        if i == pb.count { return i < pa.count } // a is inside b
        if i == pa.count { return false } // b is inside a
        guard let parent = pa[i].parent else { return false }
        return (parent.children.firstIndex { $0 === pa[i] } ?? 0) > (parent.children.firstIndex { $0 === pb[i] } ?? 0)
    }

    // MARK: - Keys

    /// A hardware key while a non-field element has focus (the screen's key commands): keyDown at it (cancelable),
    /// then the web's default action: Enter clicks a link, a button or a summary; Space clicks a button, a checkbox,
    /// a radio or a summary (Chrome on keyup; here on the press); the arrow, Home, End and page keys move a radio
    /// group's check or step a range (`arrowDefault`), and reach the page's own widgets (tabs, menus, sliders with a
    /// roving focus) as keyDown. True when the key was used.
    static func key(_ key: String, shift: Bool = false, in document: NNDocument) -> Bool {
        document.pointerInput = false
        if document.focusedElement == nil, let view = MainActor.assumeIsolated({ NNFocusKeys.keyIsland(document) }) {
            MainActor.assumeIsolated { view.focusKey(key, shift: shift) } // a web island page's focused button, radio…: focus.js `key`
            return true
        }
        guard let el = document.focusedElement, !(NNForms.control(el, in: document)?.isField ?? false) else { return false }
        let r = document.dispatch("keyDown", at: el, payload: ["key": key, "code": key == " " ? "Space" : key, "shiftKey": shift])
        if r.contains(.preventDefault) { return true }
        if key == "Enter" || key == " ", isSystemTabItem(el, in: document) { // what a tap on the bar's item does
            return MainActor.assumeIsolated { (NNScreenController.of(document)?.navigator as? NNRouter)?.systemTabActivate(el) ?? false }
        }
        let type = el.tag == "input" ? NNFormControl.inputType(el) : ""
        let button = el.tag == "button" || ["button", "submit", "reset", "image"].contains(type)
        switch key {
        case "Enter":
            guard (el.tag == "a" && el.href != nil) || button || el.tag == "summary" else { return r.contains(.handled) }
        case " ": // on anything else (a link, a tabindex box) the page scrolls, as Chrome's
            guard button || el.tag == "summary" || type == "checkbox" || type == "radio" else {
                return MainActor.assumeIsolated { NNFormsBridge.keyScroll(shift ? "PageUp" : "PageDown", from: el, in: document) } || r.contains(.handled)
            }
        default: // unused: the scroll container around it scrolls (Chrome, when keydown is not prevented)
            return arrowDefault(el, key, in: document) || MainActor.assumeIsolated { NNFormsBridge.keyScroll(key, from: el, in: document) } || r.contains(.handled)
        }
        document.click(el)
        // a click's default action may end editing (a checkbox's: NNForms.toggle), which resigns the screen too: it takes
        // the keyboard back while a non-field element keeps focus, or the next key is lost
        if let f = document.focusedElement, !(NNForms.control(f, in: document)?.isField ?? false) {
            MainActor.assumeIsolated { NNScreenController.of(document)?.takeKeyboardFocus() }
        }
        return true
    }

    /// The web's key name of a key command's input (" ", "Enter", an arrow…).
    static func keyName(_ input: String?) -> String {
        input == " " ? " " : stepKeys.first { $0.input == input }?.key ?? "Enter"
    }

    /// Keys besides Return and Space that the focused element takes (the screen's key commands; UIKit's input names).
    static let stepKeys: [(input: String, key: String)] = [(UIKeyCommand.inputUpArrow, "ArrowUp"), (UIKeyCommand.inputDownArrow, "ArrowDown"),
        (UIKeyCommand.inputLeftArrow, "ArrowLeft"), (UIKeyCommand.inputRightArrow, "ArrowRight"), (UIKeyCommand.inputHome, "Home"),
        (UIKeyCommand.inputEnd, "End"), (UIKeyCommand.inputPageUp, "PageUp"), (UIKeyCommand.inputPageDown, "PageDown")]

    /// The arrow, Home, End and page keys' default actions (Chrome): a select picks the next / previous option; a radio checks the next / previous enabled radio
    /// of its group, wrapping (focused, then clicked: `click`, `input`, `change`); a range steps (NNRangeControl.stepKey).
    private static func arrowDefault(_ el: NNElement, _ key: String, in document: NNDocument) -> Bool {
        if el.tag == "select" { return (NNForms.control(el, in: document) as? NNSelectControl)?.stepKey(key) ?? false } // the next option
        guard el.tag == "input" else { return false }
        switch NNFormControl.inputType(el) {
        case "range": return (NNForms.control(el, in: document) as? NNRangeControl)?.stepKey(key) ?? false
        case "radio":
            let forward = key == "ArrowDown" || key == "ArrowRight"
            guard forward || key == "ArrowUp" || key == "ArrowLeft", let name = el.props["name"]?.string, !name.isEmpty,
                  let root = scope(document) ?? document.root else { return false }
            let form = NNForms.form(of: el, in: document)
            var group: [NNElement] = []
            func walk(_ e: NNElement) {
                guard !skipped(e), e.props["inert"].map({ $0.bool != false }) != true else { return }
                if e === el || (e.tag == "input" && NNFormControl.inputType(e) == "radio" && e.props["name"]?.string == name
                    && NNForms.form(of: e, in: document) === form && !NNForms.isDisabled(e)) { group.append(e) }
                e.children.forEach(walk)
            }
            walk(root)
            guard group.count > 1, let i = group.firstIndex(where: { $0 === el }) else { return false }
            let next = group[(i + (forward ? 1 : group.count - 1)) % group.count]
            _ = focus(next, in: document)
            document.click(next)
            return true
        default: return false
        }
    }

    /// An assistive technology's increment / decrement (VoiceOver's swipe up / down, TalkBack's scroll actions) on a
    /// slider or spin button: a native range steps; an ARIA one gets an arrow key's keydown and keyup, as WebKit and
    /// Chrome send them (Right / Left; Up / Down for a vertical slider or a spin button).
    @discardableResult
    static func step(_ el: NNElement, up: Bool, in document: NNDocument) -> Bool {
        if el.tag == "input" { return (NNForms.control(el, in: document) as? NNRangeControl)?.stepKey(up ? "ArrowUp" : "ArrowDown") ?? false }
        let vertical = el.props["aria-orientation"]?.string == "vertical" || NNAccessibility.role(el) == "spinbutton"
        let key = vertical ? (up ? "ArrowUp" : "ArrowDown") : (up ? "ArrowRight" : "ArrowLeft")
        _ = document.dispatch("keyDown", at: el, payload: ["key": key, "code": key])
        _ = document.dispatch("keyUp", at: el, payload: ["key": key, "code": key])
        return true
    }

    // MARK: - Dialogs

    /// The dialog focusing steps (HTML §6.6.4, as Chrome): an `autofocus` element inside, else the first focusable one
    /// in tree order (tabindex=-1 included), else the dialog itself when it is focusable; nil leaves focus alone.
    static func dialogTarget(_ dialog: NNElement) -> NNElement? {
        var first: NNElement?
        var stack = Array(dialog.children.reversed())
        while let cur = stack.popLast() {
            guard !cur.isText else { continue }
            if isFocusable(cur) {
                if cur.props["autoFocus"]?.bool == true || cur.props["autofocus"] != nil { return cur }
                if first == nil { first = cur }
            }
            stack.append(contentsOf: cur.children.reversed())
        }
        return first ?? (isFocusable(dialog) ? dialog : nil)
    }

    /// A dialog opened (showModal, a Base UI / Radix Dialog / AlertDialog / Drawer): focus moves into it after the
    /// flush that lays it out. VoiceOver can activate a different trigger without moving DOM focus. Only a click on
    /// this overlay's trigger takes precedence over existing focus. Consume it once, even on keyboard dismissal.
    static func dialogOpened(_ dialog: NNElement, popupFirst: Bool = false, trigger: NNElement? = nil, in document: NNDocument) -> NNElement? {
        document.pendingDialog = (NNWeakElement(element: dialog), popupFirst, 0)
        let clicked = document.lastClicked
        document.lastClicked = nil
        if dialog.tag == "nn-overlay", let id = dialog.props["for"]?.string,
           let opener = clicked?.closest({ $0.props["$nnTrigger"]?.string == id && isFocusable($0) }) { return opener }
        if let f = document.focusedElement, f.closest({ $0 === dialog }) == nil { return f }
        return trigger ?? clicked?.closest { isFocusable($0) }
    }

    /// End of a flush (NNDocument.flush): a dialog that opened takes focus — the popup itself when opened by a touch
    /// and focusable (Base UI's rule), else an `autofocus` element, else its first focusable one; none: the focus
    /// outside is dropped and VoiceOver moves to the dialog.
    static func flushed(_ document: NNDocument) {
        if let opener = document.dialogReturn {
            document.dialogReturn = nil
            if document.pendingDialog == nil {
                MainActor.assumeIsolated { returnAfterDismissal(opener, in: document) }
            }
        }
        guard let pending = document.pendingDialog else { return }
        document.pendingDialog = nil
        guard let opened = pending.element.element else { return }
        let dialog = popupPart(opened)
        guard isRendered(dialog) else { // not laid out yet (a presentation's content): a later flush
            if pending.tries < 4 { document.pendingDialog = (pending.element, pending.popup, pending.tries + 1) }
            return
        }
        let initial = pending.popup ? dialog.props["$nnInitialFocus"]?.string : nil
        // UIKit cannot make a field first responder until the presentation joins its window.
        if initial != nil, dialog.boxView?.window == nil, pending.tries < 4 {
            document.pendingDialog = (pending.element, true, pending.tries + 1)
            DispatchQueue.main.async { [weak document] in document?.setNeedsFlush() }
            return
        }
        let target = pending.popup && initial == nil && document.pointerInput && isFocusable(dialog) ? dialog : dialogTarget(dialog)
        // an overlay's (the shims' Dialog / Drawer): no scroll, as their focus managers focus with preventScroll; a
        // sheet scrolled before it is presented (by the safe area) took the drags UIKit's tracking needed to raise its
        // detent (vaul-drawer-native-fix). showModal's scrolls, as Chrome's.
        if let target, focus(target, in: document, scroll: !pending.popup) {
            // Base UI leaves the caret at the end. UI SDK selects the existing text.
            if let initial, target === document.focusedElement, target.tag == "input", !NNAccessibility.isTrue(target.props["aria-expanded"]),
               let field = NNForms.control(target, in: document) as? NNTextControl, !field.value.isEmpty {
                if initial == "select" { field.selectOnDialogOpen() }
                else { field.setSelection(field.value.utf16.count, field.value.utf16.count) }
            }
            return
        }
        if let f = document.focusedElement, f.closest({ $0 === dialog }) == nil { blur(document) }
        MainActor.assumeIsolated { announce(dialog, in: document) }
    }

    /// A Dialog, AlertDialog or Drawer of the Base UI / Radix shims opened or closed (its `nn-overlay`'s `open`): focus
    /// moves into its popup — the popup itself when a touch opened it, as Base UI on touch input — and back to where it
    /// was (or the trigger) on close, as their focus managers do.
    static func overlayOpenChanged(_ overlay: NNElement, in document: NNDocument) {
        guard ["dialog", "alert-dialog", "drawer"].contains(overlay.props["kind"]?.string ?? "") else { return }
        let key = ObjectIdentifier(overlay)
        if isOpenOverlay(overlay) {
            document.focusReturns[key] = NNWeakElement(element: dialogOpened(overlay, popupFirst: true, in: document))
        } else {
            dialogClosed(overlay, restoring: document.focusReturns.removeValue(forKey: key)?.element, in: document)
        }
    }

    /// The popup part of a shim's overlay (the dialog), else the element.
    private static func popupPart(_ el: NNElement) -> NNElement {
        guard el.tag == "nn-overlay" else { return el }
        var stack = Array(el.children.reversed())
        while let cur = stack.popLast() {
            if cur.props["$nnPart"]?.string == "popup" { return cur }
            stack.append(contentsOf: cur.children.reversed().filter { !$0.isText })
        }
        return el
    }

    /// A dialog closed: focus goes back to `previous` (when it can still take it), else leaves the dialog.
    static func dialogClosed(_ dialog: NNElement, restoring previous: NNElement?, in document: NNDocument) {
        if document.pendingDialog?.element.element === dialog { document.pendingDialog = nil }
        if let previous, NNDocument.of(previous) === document, focus(previous, in: document, scroll: false, returningFromDialog: true) { return }
        if let f = document.focusedElement, f.closest({ $0 === dialog }) != nil { blur(document) }
    }

    // MARK: - Tests

    /// An element as the automation `focus` method names it: its test id or id, else its tag and text.
    static func label(_ el: NNElement) -> String {
        if let id = el.props["data-testid"]?.string ?? el.props["id"]?.string { return "#" + id }
        let text = NNAccessibility.collapse(el.textContent)
        return el.tag + (text.isEmpty ? "" : " \"" + String(text.prefix(30)) + "\"")
    }

    /// The focused element, its states and the Tab order (automation `focus`; Kotlin prints the same).
    static func describe(_ document: NNDocument) -> [String: Any] {
        var out: [String: Any] = ["order": order(document).map(label),
                                  "assistive": MainActor.assumeIsolated { UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning },
                                  "live": document.liveRegions.values.compactMap { r in r.element.element.map { label($0) + ": " + r.text } }.sorted()]
        if let el = document.focusedElement {
            out["active"] = label(el)
            out["focus"] = el.state.contains(.focus)
            out["focusVisible"] = el.state.contains(.focusVisible)
            var within = 0, a = el.parent
            while let cur = a { if cur.state.contains(.focusWithin) { within += 1 }; a = cur.parent }
            out["within"] = within
        }
        return out
    }

    // MARK: - Assistive technologies

    /// VoiceOver (and Switch Control) move to the focused element, as they follow focus in Safari.
    @MainActor
    static func announce(_ el: NNElement, in document: NNDocument, returningFromDialog: Bool = false) {
        guard UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning else { return }
        if returningFromDialog { document.dialogReturn = el; return }
        DispatchQueue.main.async { // after the flush that applies the focus styles
            if let target = NNAXElement.object(for: el, in: document) { UIAccessibility.post(notification: .layoutChanged, argument: target) }
        }
    }

    /// Before dismissal UIKit still confines VoiceOver to the presentation. Resolve the opener's
    /// current view after the transition, unless another focus change has superseded the return.
    @MainActor
    private static func returnAfterDismissal(_ el: NNElement, in document: NNDocument) {
        let post = { [weak document, weak el] in
            DispatchQueue.main.async {
                guard let document, let el, document.focusedElement === el, document.inTree(el),
                      let target = NNAXElement.object(for: el, in: document) else { return }
                UIAccessibility.post(notification: .screenChanged, argument: target)
            }
        }
        if let host = document.overlays.host, NNOverlays.afterStackSettles(from: host, post) { return }
        post()
    }
}

/// The hardware keyboard's focus keys (Render/NNScreenController, Presentation/NNOverlayController).
@MainActor
enum NNFocusKeys {
    /// iPads (and Macs) always; elsewhere once something has focus (a tapped field: its hardware Tab reaches the
    /// screen's commands, and the screen then takes the keyboard for the elements after it). Becoming first responder
    /// sets up the hardware keyboard's input, so phones skip it until then (and no keyboard framework is linked).
    static func isAvailable(_ document: NNDocument?) -> Bool {
        NNPointer.isAvailable || document?.focusedElement != nil || NNWebIslands.shared.focusedIsland != nil
    }

    /// The web island of `document` whose page has a focused element that is not a field (its keys come through the
    /// screen's commands: NNWebIslandView.focusKey); a field of the page takes its keys from WebKit.
    static func keyIsland(_ document: NNDocument) -> NNWebIslandView? {
        guard let view = NNWebIslands.shared.focusedIsland, view.takesKeys, let el = view.islandElement, NNDocument.of(el) === document else { return nil }
        return view
    }

    /// Return can arrive without a matching key command, including the numeric keypad's Enter.
    static func unclaimedKey(_ usage: UIKeyboardHIDUsage) -> String? {
        switch usage {
        case .keyboardReturnOrEnter, .keyboardReturn, .keypadEnter: return "Enter"
        case .keyboardHome: return "Home"
        case .keyboardEnd: return "End"
        case .keyboardPageUp: return "PageUp"
        case .keyboardPageDown: return "PageDown"
        default: return nil
        }
    }

    /// A press no key command took reaches the first responder (the screen, an overlay): Return and navigation keys by
    /// their HID usage, as their commands would. True when it was used.
    static func pressed(_ presses: Set<UIPress>, _ document: NNDocument?) -> Bool {
        guard let document, let key = presses.first?.key, let f = document.focusedElement, !(NNForms.control(f, in: document)?.isField ?? false) else { return false }
        #if DEBUG
        NSLog("next-native: key press without a command: usage %ld, input %@, flags %ld", key.keyCode.rawValue, key.charactersIgnoringModifiers, key.modifierFlags.rawValue)
        #endif
        guard let name = unclaimedKey(key.keyCode), key.modifierFlags.isDisjoint(with: [.shift, .control, .alternate, .command]) else { return false }
        return NNFocus.key(name, in: document)
    }

    /// Tab and Shift-Tab before UIKit's own (a field's Tab, the focus system's); Return ("\r", and "\n" as XCUITest
    /// types it), Space and Shift-Space while a non-field element has focus, also one of a web island's page.
    static func commands(_ document: NNDocument?, tab: Selector, key: Selector) -> [UIKeyCommand] {
        guard let document else { return [] }
        var out = [UIKeyCommand(input: "\t", modifierFlags: [], action: tab), UIKeyCommand(input: "\t", modifierFlags: .shift, action: tab)]
        if document.focusedElement.map({ !(NNForms.control($0, in: document)?.isField ?? false) }) ?? (keyIsland(document) != nil) {
            out += (["\r", "\n", " "] + NNFocus.stepKeys.map(\.input)).map { UIKeyCommand(input: $0, modifierFlags: [], action: key) }
            out.append(UIKeyCommand(input: " ", modifierFlags: .shift, action: key)) // Shift-Space: a page up (NNFocus.key)
        }
        for c in out { c.wantsPriorityOverSystemBehavior = true }
        return out
    }
}

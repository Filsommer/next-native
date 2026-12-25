// Modal routes (SPEC §10.6), the router's side: Next's intercepting routes and parallel
// slots as the browser's router applies them.
//   * A soft navigation (a link, router.push/replace, forward) to a path an intercepting route catches from the current
//     entry's `nextUrl` (what Next sends as `Next-Url`: a page's path; after a modal route, its host layout's) opens a
//     `.modal` entry (checked before the "route below goes back" shortcut):
//     its slot's boundary (`@modal`, at the interception host's depth + 1) gets the interception route's content (the
//     bundle's `/(.)photos/1` prerender, a prefetch keyed by `nextUrl`, or the server's answer to `Next-Url`); the page
//     under it is not touched, re-rendered or re-requested. The slot shows in a sheet (Presentation/NNRouteSheet).
//   * Going back restores the slot (the sheet goes down, or shows the previous photo); forward opens it again.
//   * A normal entry opened while a slot shows a modal keeps the slot where its payload has no page for it
//     (`__DEFAULT__`: the modal stays over the new page, as on the web); a slot page (the docs' `[...catchAll]` returning
//     null) or a hard navigation's default replaces it, parked for going back (`slotSwaps`).
//   * Hard navigations (cold launch, deep links) are never intercepted: the full page, the slot's `default.tsx`.
//   * Swiping the sheet down goes back to the entry before the slot was filled, in the stack that has its entry.
//   * App tab mechanics: a modal in a slot outside the tabs' content (the tab bar's layout) belongs to the tab it was
//     opened in: a tab switch parks its content with that tab's stack (the sheet goes down) and brings it back with it.
// Apps without intercepting routes pay one empty-array check per navigation.

import UIKit

extension NNRouter {
    /// The intercepting route that catches a soft navigation to `route` from `page`, when its slot is in the document
    /// (the host layout is on screen); nil: a normal navigation. Interceptions outside a slot (an interception directory
    /// in the `children` chain) render through the `children` chain as the server sends them.
    func interception(_ route: String, from page: NNPage) -> NNRouteTable.Interception? {
        guard let table = bundle?.routeTable, table.hasIntercepts, let i = table.intercept(route, nextUrl: page.nextUrl),
              i.slot != "children", screen?.segment(at: i.depth, slot: i.slot) != nil else { return nil }
        return i
    }

    /// The intercepting route outside a slot (an interception directory in the `children` chain:
    /// `app/templates/(..)showcase/[...slug]`) that catches a soft navigation to `route` from `page` (next-conformance-2).
    /// As Next's router: a normal entry with the URL of the link, whose content is the interception route's tree (the
    /// server's answer to `Next-Url`, its segments `Interception.segments`) in place of the page, through the `children`
    /// chain; its `nextUrl` is the host's path (computeChangedPath stops at the interception segment), refreshes send
    /// the `Next-Url` it was opened with. Nil: no such rule, or a slot's (`interception(_:from:)`).
    func interceptionInPlace(_ route: String, from page: NNPage) -> NNRouteTable.Interception? {
        guard let table = bundle?.routeTable, table.hasIntercepts, let i = table.intercept(route, nextUrl: page.nextUrl),
              i.slot == "children", i.segments != nil else { return nil }
        return i
    }

    /// A modal route's payload (the interception route's tree, from any source): its slot's content replaces what the
    /// slot shows; its `children` chain (the host's `__DEFAULT__`) is the page under it, which stays.
    func renderSlot(_ page: NNPage, _ payload: NNRoutePayload) {
        guard let screen else { return }
        guard screen.canSwap(depth: page.depth, slot: page.slot, payload: payload) else {
            return NSLog("next-native: %@: no @%@ content in the payload (the server did not intercept)", page.route, page.slot)
        }
        screen.swapSegment(depth: page.depth, slot: page.slot, payload: payload, disposal: .replace, keepFields: true)
        page.slotContent = screen.segment(at: page.depth, slot: page.slot) // (its slot segment hooks ask again: didMount)
    }

    /// After a normal entry's content went in: the parallel slots its payload renders above that content, where the
    /// document shows a modal route. A soft navigation keeps one its payload has no page for (`__DEFAULT__`); a slot page
    /// (a catch-all) or a hard navigation's default replaces it, parked for going back, as a slot whose page follows the
    /// route (`slotsFollow`).
    func swapSlots(_ page: NNPage, _ payload: NNRoutePayload) {
        guard let screen, page.depth > 0, !page.isModal, page.slotsFollow || screen.document.routeSheets.hasSlots else { return }
        for (slot, depth, node) in NNSegments.slots(in: payload.tree, above: page.depth) {
            guard case .element(_, _, let props, _) = node, let current = screen.segment(at: depth, slot: slot) else { continue }
            let swapped = page.slotSwaps.contains { $0.slot == slot && $0.depth == depth }
            guard swapped || NNRouteSheets.showsInterception(current) || page.slotsFollow else { continue }
            if props["segment"]?.string == "__DEFAULT__", !page.isHard { continue }
            if swapped {
                screen.swapSegment(depth: depth, slot: slot, payload: payload, disposal: .replace)
            } else if let parked = screen.swapSegment(depth: depth, slot: slot, payload: payload, disposal: .park,
                                                      parkedRoute: pages.dropLast().last?.route) {
                page.slotSwaps.append((slot, depth, parked))
            }
        }
    }

    /// `router.refresh()`: Next empties its back/forward cache (refresh-reducer's invalidateBfCache), so the content the
    /// entries keep for back shows with new bfcacheIds when gone back to (a keyed form empty, its other state kept); what
    /// shows keeps its ids. Android NNNavigator.renewKept.
    func renewKept() {
        guard let screen else { return }
        for page in pages { if let below = page.below { NNIslandsRuntime.shared.renewBfcache(screen, under: below) } }
    }

    /// `router.refresh()` or a Server Action that revalidated, run in the modal route's entry on top: the page under the
    /// modal entries loads again at once and renders under them, their slots kept, as Next refetches the slot's inactive
    /// segments then (the page under shows the new data while the modal stays open). The modal entries below the top
    /// reload when shown again (`refresh` marks them).
    func refreshUnder(_ page: NNPage) {
        guard page.isModal, page === top, let under = pages.last(where: { !$0.isModal }), under.isMounted else { return }
        refresh(under)
    }

    /// Whether `page` is the page under the modal route's entries on top (`refreshUnder` renders it there).
    func isUnderTopModals(_ page: NNPage) -> Bool {
        guard !page.isModal, page !== top, let i = pages.lastIndex(where: { $0 === page }) else { return false }
        return pages[(i + 1)...].allSatisfy(\.isModal)
    }

    /// What `page`'s screen shows (Q20 for modal routes, NNDeployments.switchNow): the path of its page (a modal route's
    /// entry: of the page under it) and the intercepting routes of the modal entries in its stack up to it (a modal stays
    /// over the pages opened from it; one a slot page took down counts too).
    func shownPages(_ page: NNPage) -> (path: String, modals: [String]) {
        let path = page.isModal ? page.segments.map { $0.path(upTo: $0.segments.count) } ?? page.route : page.route
        var modals: [String] = []
        for stack in [pages] + (tabs?.stacks.values.map(\.pages) ?? []) {
            guard let i = stack.firstIndex(where: { $0 === page }) else { continue }
            modals += stack[...i].compactMap { $0.interception?.page }
        }
        return (path, modals)
    }

    /// Next's `nextUrl` after a modal route's swap (`computeChangedPath`): the path of the layout whose slot it fills,
    /// or of a deeper layout on the `children` chain whose slot still shows a modal (photo 1 opened from Ada's modal over
    /// People: `/gallery/people`; Next's walk reaches the chain's deeper slots first).
    func modalNextUrl(_ i: NNRouteTable.Interception, under page: NNPage) -> String {
        guard let segments = page.segments else { return page.nextUrl }
        let deeper = screen?.filledSlots().map { $0.depth - 1 }.max() ?? 0
        return segments.path(upTo: max(i.depth - 1, deeper))
    }

    /// Next's `nextUrl` for a modal route's entry shown again by going back or forward (restore-reducer:
    /// `extractPathFromFlightRouterState` of the restored tree): the path of its `children` chain, the page under it;
    /// `previousNextUrl` is dropped. The host layout's path is only the navigation's that opened it.
    func restoredNextUrl(_ page: NNPage) {
        guard page.isModal, let segments = page.segments else { return }
        page.nextUrl = segments.path(upTo: segments.segments.count)
        page.referringNextUrl = nil
    }

    /// The sheet showing the slot boundary `element` was swiped down (or the dimmed page tapped): back to the entry before
    /// the slot was filled, past the run of modal entries showing it (a photo opened from another inside the sheet) and
    /// the entries above them (pages changed under the sheet). Nothing when its entry is not in the shown stack.
    func dismissModal(_ element: NNElement?) {
        guard let first = modalDismissTarget(element) else { return }
        finishTransition()
        popHoldingSheets(to: first)
    }

    /// The entries `dismissModal` keeps (nil: none goes).
    private func modalDismissTarget(_ element: NNElement?) -> Int? {
        guard let element, let last = pages.lastIndex(where: { $0.isModal && $0.slotContent === element }) else { return nil }
        var first = last
        while first > 1, let below = pages[first].below, pages[first - 1].isModal, pages[first - 1].slotContent === below { first -= 1 }
        return first >= 1 ? first : nil
    }

    /// A swipe down or a tap on the dimmed page asks the top entry's navigate listeners first (UIKit keeps the sheet:
    /// `modalDismissAttempted`).
    func modalAsks(_ element: NNElement?) -> Bool {
        top?.navigateListeners.isEmpty == false && modalDismissTarget(element) != nil
    }

    /// The user tried to take the sheet of `element` down (a drag, a tap on the dimmed page, the automation's
    /// `dismiss`): a UI traversal back past its entries, which the listeners answer first as the back swipe's
    /// (`dismissModal` if they let it go); without the activation it goes on (a drag's lift is none: a second drag
    /// leaves), after the listeners heard of it (a task queued behind the event's: the pop unmounts them).
    func modalDismissAttempted(_ element: NNElement?) {
        guard let first = modalDismissTarget(element) else { return }
        let go: () -> Void = { [weak self] in self?.dismissModal(element) }
        if !guardTraversal(first - pages.count, user: true, url: pages[first - 1].url, go) { NNEventLoop.afterEvent(go) }
    }

    /// App tab mechanics, before the shown tab's stack is parked: the modals its entries opened in slots outside the
    /// tabs' content (the tab bar's layout, depth ≤ `depth`) leave with it: their content is parked (the sheet goes down)
    /// and the slot is left empty. Returned for the stack (`restoreTabSlots` when the tab shows again).
    func parkTabSlots(depth: Int, outer: Int) -> [(slot: String, depth: Int, content: NNElement)] {
        guard let screen, screen.document.routeSheets.hasSlots else { return [] }
        let own = pages.dropFirst(outer).filter(\.isModal)
        let sheets = screen.document.routeSheets
        sheets.animates = false
        defer { sheets.animates = true }
        return screen.filledSlots().compactMap { s in
            guard s.depth <= depth, own.contains(where: { $0.slot == s.slot && $0.depth == s.depth }),
                  let parked = screen.swapSegment(depth: s.depth, slot: s.slot, payload: .empty(segments: nil, depth: s.depth, slot: s.slot),
                                                  disposal: .park, parkedRoute: top?.route) else { return nil }
            return (s.slot, s.depth, parked)
        }
    }

    /// The tab's modals come back with it (`parkTabSlots`).
    func restoreTabSlots(_ slots: [(slot: String, depth: Int, content: NNElement)]) {
        guard let screen, !slots.isEmpty else { return }
        screen.document.routeSheets.animates = false
        defer { screen.document.routeSheets.animates = true }
        for s in slots { screen.restoreSegment(s.content, depth: s.depth, slot: s.slot, payload: nil, disposal: .free) }
    }

    /// Pops to the first `count` entries, the route sheets held meanwhile: an intermediate entry's slot content (photo 1
    /// under photo 2) is never presented on the way.
    func popHoldingSheets(to count: Int) {
        let sheets = screen?.document.routeSheets
        sheets?.isHeld = true
        NNIslandsRuntime.shared.passOver(true)
        while pages.count > count, let top { pop(top, keep: false, notify: pages.count == count + 1) }
        NNIslandsRuntime.shared.passOver(false)
        sheets?.isHeld = false
        screen?.document.setNeedsFlush()
    }

    #if DEBUG
    /// The agent tree's history entry.
    func historyInfo(_ page: NNPage) -> [String: Any] {
        var o: [String: Any] = ["route": page.route, "entry": page.entry.rawValue, "depth": page.depth]
        if page.isModal {
            o["slot"] = page.slot
            o["nextUrl"] = page.nextUrl
            if let i = page.interception { o["interception"] = i.destination }
        }
        if !page.slotSwaps.isEmpty { o["slots"] = page.slotSwaps.map { "@\($0.slot)@\($0.depth)" } }
        return o
    }
    #endif
}

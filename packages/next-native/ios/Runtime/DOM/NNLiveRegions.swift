// Live regions (SPEC §17.5): `aria-live="polite|assertive"`, `role="status|log"`
// (polite), `role="alert"` (assertive) and <output> (status) announce their changes, as Chrome and Safari make screen
// readers say them. After a flush that followed a mutation, while VoiceOver or Switch Control runs (or a test asks), the
// outermost regions' parts (each child's text, name from content) are compared with what each had last: the parts that
// are new are announced (aria-relevant's default "additions text": a status line's new text, a log's or a toaster's new
// item, wherever it was inserted, a repeated text too: parts are counted), an `aria-atomic` region's whole text when it changed. A region that appears says
// nothing (a screen reader hears regions that exist), except an alert with text and the sonner shim's toaster (mounted
// with its first toast; sonner's own region is always there). While `aria-busy` is true on a region or around it, its
// changes wait: it keeps what it had before, and when the attribute clears what changed since is said at once (Chrome;
//). Kotlin twin: dom/NNLiveRegions.kt (lockstep).

import UIKit

enum NNLiveRegions {
    /// `polite`, `assertive`, or nil (not a live region, or `aria-live="off"`).
    static func politeness(_ el: NNElement) -> String? {
        if let live = el.props["aria-live"]?.string?.lowercased() { return live == "polite" || live == "assertive" ? live : nil }
        let role = el.props["role"]?.string?.split(separator: " ").first.map { String($0).lowercased() } ?? (el.tag == "output" ? "status" : "")
        switch role {
        case "status", "log": return "polite"
        case "alert": return "assertive"
        default: return nil
        }
    }

    /// Tests turn announcements on without VoiceOver (automation `focus`).
    nonisolated(unsafe) static var forced = false
    /// What was announced (debug builds: automation `focus` reads it).
    nonisolated(unsafe) static var log: [String] = []

    @MainActor
    static var isEnabled: Bool { forced || UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning }

    /// End of a flush: the regions' changes since the last check, announced.
    static func update(_ document: NNDocument) {
        guard document.mutations != document.liveMutations, MainActor.assumeIsolated({ isEnabled }), let root = document.root else { return }
        let first = document.liveMutations == -1
        document.liveMutations = document.mutations
        var seen: [ObjectIdentifier: (element: NNWeakElement, text: String)] = [:]
        func walk(_ el: NNElement, around: Bool) {
            guard !el.isText else { return }
            let busy = around || NNAccessibility.isTrue(el.props["aria-busy"])
            if let politeness = politeness(el) {
                let text = parts(el, in: document).joined(separator: "\n")
                let key = ObjectIdentifier(el)
                let old = document.liveRegions[key]?.text
                // held: compared with what it had before, once not busy
                if busy { seen[key] = (NNWeakElement(element: el), old ?? text); return }
                seen[key] = (NNWeakElement(element: el), text)
                if let said = announcement(old: old, new: text, atomic: NNAccessibility.isTrue(el.props["aria-atomic"]),
                                           alert: politeness == "assertive" && el.props["aria-live"] == nil || el.tag == "nn-toaster", first: first) {
                    announce(said, assertive: politeness == "assertive")
                }
                return // the outermost region speaks for what is inside it
            }
            el.children.forEach { walk($0, around: busy) }
        }
        walk(root, around: false)
        document.liveRegions = seen
    }

    /// A region's parts: each rendered child's text (a text run, an element's name from content), in order.
    static func parts(_ el: NNElement, in document: NNDocument) -> [String] {
        // a toaster's own box is `display: none` (its cards are laid out by Presentation/NNToast): its cards count
        guard el.tag == "nn-toaster" || !NNAccessibility.isExcluded(el) else { return [] }
        let toaster = el.tag == "nn-toaster" // its cards are laid out apart (no page styles): their text
        return el.flowChildren.compactMap { c in
            if toaster { let t = NNAccessibility.collapse(c.textContent); return t.isEmpty ? nil : t }
            if !c.isText, NNAccessibility.isExcluded(c) { return nil }
            let t = NNAccessibility.collapse(c.isText ? c.text ?? "" : NNAccessibility.textAlternative(c, in: document, referenced: false))
            return t.isEmpty ? nil : t
        }
    }

    /// What a region's change says (parts joined by newlines): nothing when unchanged or empty; the new parts, or the
    /// whole text of an atomic region.
    static func announcement(old: String?, new: String, atomic: Bool, alert: Bool, first: Bool) -> String? {
        guard !new.isEmpty, old != new else { return nil }
        let whole = new.replacingOccurrences(of: "\n", with: " ")
        guard let old else { return alert && !first ? whole : nil } // a new region: only an alert speaks
        if atomic { return whole }
        // counted, not a set: a second "Copied" toast or a log's repeated line is an addition too (Chrome announces each node)
        var had = old.split(separator: "\n").reduce(into: [Substring: Int]()) { $0[$1, default: 0] += 1 }
        let added = new.split(separator: "\n").filter { part in
            guard let n = had[part], n > 0 else { return true }
            had[part] = n - 1; return false
        }
        return added.isEmpty ? nil : added.joined(separator: " ")
    }

    /// VoiceOver says it: polite ones queue after current speech, assertive ones interrupt it.
    static func announce(_ text: String, assertive: Bool) {
        #if DEBUG
        log.append((assertive ? "assertive: " : "polite: ") + text)
        #endif
        let s = NSAttributedString(string: text, attributes: [.accessibilitySpeechQueueAnnouncement: !assertive])
        MainActor.assumeIsolated { UIAccessibility.post(notification: .announcement, argument: s) }
    }
}

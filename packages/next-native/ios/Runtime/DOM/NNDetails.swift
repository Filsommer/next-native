// <details> / <summary> (HTML §4.11.1, as Chrome): a closed details shows its summary only (Chrome's ::details-content
// slot is `content-visibility: hidden`: the body is not rendered, laid out, hit or read), a tap on the summary toggles
// `open` (the click's default action; preventDefault cancels it, a link or button inside the summary takes the click),
// every change of `open` (a tap, React, a script) queues one `toggle` event (ToggleEvent oldState/newState, a task of
// its own, coalesced: two changes before it runs fire one event from the first old state), and a details opening with a
// `name` closes the other open details of that name. React sees the attribute: native sets the `open` prop, which the
// host instance reads (`details.open`) and React's later commits leave alone unless they change it themselves.

import Foundation
import QuartzCore

extension NNDocument {
    /// `details` without the `open` attribute.
    static func isClosedDetails(_ el: NNElement) -> Bool { el.tag == "details" && el.styleAttribute("open") == nil }

    /// The details' summary: its first `summary` child (through native wrappers, as the DOM sees them), else the UA's.
    static func summary(of details: NNElement) -> NNElement? { details.styleChildElements.first { $0.tag == "summary" } ?? details.defaultSummary }

    /// A details without a summary child shows the UA's (HTML §4.11.1 and Chrome: an anonymous `<summary>` reading
    /// "Details", styled as a summary child of it, first in its layout: NNElement.flowChildren); kept current as the
    /// details restyles.
    func syncDefaultSummary(_ details: NNElement, style s: NNComputedStyle, containers: NNContainers, restyled detailsRestyled: Bool) {
        let needed = s.display != "none" && !details.styleChildElements.contains { $0.tag == "summary" }
        guard needed else {
            if details.defaultSummary != nil { details.defaultSummary = nil; details.box?.textDirty = true; markNeedsSync(details) }
            return
        }
        let summary = details.defaultSummary ?? {
            let e = NNElement(id: allocateNativeId(), tag: "summary", props: [:], text: nil)
            let label = NNElement(id: allocateNativeId(), tag: NNElement.textTag, props: [:], text: "Details")
            e.parent = details
            label.parent = e
            e.children = [label]
            details.defaultSummary = e
            details.box?.textDirty = true
            markNeedsSync(details)
            return e
        }()
        guard detailsRestyled || summary.style == nil else { return }
        let rules = styles.rules(tag: "summary", className: "", parentClassName: details.className, ancestorClasses: details.childAncestorClasses)
        let st = NNStyleResolver.compute(rules, table: styles, env: env, state: summary.styleState, node: summary, parent: s, containers: containers)
        summary.rules = rules
        let marker = resolveMarkerStyle(summary, rules: rules, style: st, containers: containers)
        guard summary.style != st || marker else { return }
        summary.style = st
        restyled.insert(ObjectIdentifier(summary))
        summary.box?.textDirty = true
        markNeedsSync(summary)
    }

    /// An element in a closed details' body: a child (as the DOM sees it) other than its summary; or a child of a
    /// `content-visibility: hidden` element (CSS Contain 2 §4: its contents are skipped, not rendered, laid out, hit or
    /// read; Chrome's ::details-content is that slot). Displayed as none.
    static func inClosedDetails(_ el: NNElement) -> Bool {
        guard !NNElement.wrapperTags.contains(el.tag), let p = el.styleParentElement else { return false }
        if p.style?.hidesContents == true { return true }
        return isClosedDetails(p) && summary(of: p) !== el
    }

    /// Whether an element's own text is skipped too: a closed details (or its ::details-content box), or
    /// `content-visibility: hidden`.
    static func skipsContents(_ el: NNElement) -> Bool {
        isClosedDetails(el) || el.style?.hidesContents == true || (el.tag == detailsContentTag && el.parent.map(isClosedDetails) == true)
    }

    /// The tag of a details' `::details-content` box (NNElement.detailsContent).
    static let detailsContentTag = "::details-content"

    /// The element whose box lays `el` out: its DOM parent, except for the body of a details with a `::details-content`
    /// box (every child but its summary), laid out in that box. The walks for "the box `el`'s inline content is in"
    /// (textOwner, frames(of:)) go through it. The Kotlin twin: NNDetails.kt layoutParent.
    static func layoutParent(of el: NNElement) -> NNElement? {
        guard let p = el.parent else { return nil }
        if let content = p.detailsContent, content !== el, !holds(el, summary: summary(of: p)) { return content } // (the box's own: the details)
        return p
    }

    /// The nearest element at or above `el` (through layoutParent) that has a box: the box its inline content is laid
    /// out in.
    static func boxOwner(of el: NNElement) -> NNElement? {
        var e: NNElement? = el
        while let cur = e, cur.box == nil { e = layoutParent(of: cur) }
        return e
    }

    /// Whether a child of a details is its summary, or a native wrapper holding it (laid out before the
    /// ::details-content box, not in it).
    static func holds(_ c: NNElement, summary s: NNElement?) -> Bool {
        guard let s, !c.isText else { return false }
        return c === s || (NNElement.wrapperTags.contains(c.tag) && c.styleChildElements.contains { $0 === s })
    }

    /// The details' `::details-content` box (CSS Pseudo-Elements 4 §3.4; Chrome's slot, `display: block`): its body is
    /// laid out in it and inherits from it. Only while an entry of its rules styles it (an accordion animating its
    /// `height` from 0 to auto, a padded body; NNRuleSet.generates): the common details keeps its body as its own
    /// children. `display` is the UA's block unless an entry sets another; its transitions run as an element's.
    /// True when it changed (its body restyles).
    @discardableResult
    func syncDetailsContent(_ details: NNElement, rules: NNRuleSet, style s: NNComputedStyle, layoutParentDisplay: String?,
                            containers: NNContainers) -> Bool {
        // an entry that matches: `generates` holds every pseudo of the tag's entries, matched or not (one tag-level
        // `.menu details::details-content` rule, daisyUI 5's, is in every details' rules)
        let state = details.styleState.union(.detailsContent)
        guard s.display != "none", rules.generates.contains(.detailsContent),
              rules.entries.contains(where: { $0.condition.pseudo == .detailsContent && $0.condition.matches(env, state, containers)
                  && $0.selector?.matches(details) != false }) else {
            guard let old = details.detailsContent else { return false }
            old.box = nil
            details.detailsContent = nil
            details.box?.textDirty = true
            markNeedsSync(details)
            return true
        }
        var st = NNStyleResolver.compute(rules, table: styles, env: env, state: details.styleState, node: details, parent: s,
                                         layoutParentDisplay: s.display == "contents" ? layoutParentDisplay : s.display,
                                         containers: containers, pseudo: .detailsContent)
        if st[.display].keyword == nil || st.display == "inline" { st[.display] = .keyword("block") } // the UA's (no entry sets one)
        var created = false
        let p = details.detailsContent ?? {
            let e = NNElement(id: allocateNativeId(), tag: Self.detailsContentTag, props: [:], text: nil)
            e.parent = details
            details.detailsContent = e
            created = true
            return e
        }()
        var painted = st
        if !layoutAnimations.isEmpty { painted = layoutAnimations.paintStyle(p, st, parent: s, env: env) }
        let changed = p.style != painted || (!layoutAnimations.isEmpty && layoutAnimations.paintTargetChanged(p, st))
        guard created || changed else { return false }
        if changed {
            layoutAnimations.restyle(p, old: p.box?.placement != nil ? p.style : nil, new: st, table: styles, now: CACurrentMediaTime())
            painted = layoutAnimations.isEmpty ? st : layoutAnimations.paintStyle(p, st, parent: s, env: env)
            p.style = painted
            restyled.insert(ObjectIdentifier(p))
            p.box?.placement = nil
            p.box?.textDirty = true
            p.box?.needsSync = true
        }
        details.box?.textDirty = true
        markNeedsSync(details)
        return true
    }

    /// The default action of a click whose target is in a summary: the details toggles. False when the summary is no
    /// details' summary, or the click lands on interactive content inside it (a link, a button, a field: theirs).
    func activateSummary(_ target: NNElement) -> Bool {
        guard let hit = target.closest({ ["summary", "button", "input", "select", "textarea", "label"].contains($0.tag) || ($0.tag == "a" && $0.href != nil) }),
              hit.tag == "summary", let details = hit.styleParentElement, details.tag == "details", Self.summary(of: details) === hit else { return false }
        setProps(details, ["open": Self.isClosedDetails(details) ? .bool(true) : nil])
        return true
    }

    /// `open` changed on a details (setProps): its body restyles, a `toggle` task is queued (coalesced) and, opening
    /// with a name, the other details of the group close.
    func detailsOpenChanged(_ details: NNElement) {
        let open = !Self.isClosedDetails(details)
        for c in details.styleChildElements { c.styleDirty = true }
        if details.detailsContent != nil { details.styleDirty = true } // `[open]::details-content` entries
        queueToggle(details, open: open)
        guard open, let name = details.props["name"]?.string, !name.isEmpty, let root else { return }
        var stack = [root]
        while let el = stack.popLast() {
            if el.tag == "details", el !== details, el.props["name"]?.string == name, !Self.isClosedDetails(el) { setProps(el, ["open": nil]) }
            stack.append(contentsOf: el.children.lazy.filter { !$0.isText })
        }
    }

    /// Fires `toggle` at `el` (not bubbling) once the current task is done: the old state of the first change since the
    /// last event, the state at that time as the new one (HTML's toggle task tracker).
    func queueToggle(_ el: NNElement, open: Bool, event: String = "toggle") {
        let key = ObjectIdentifier(el)
        if pendingToggles[key] != nil { return } // the queued event reads the state when it runs
        pendingToggles[key] = open ? "closed" : "open"
        NNEventLoop.afterEvent { [weak self, weak el] in
            guard let self, let el, let old = self.pendingToggles.removeValue(forKey: key) else { return }
            let now = el.tag == "details" ? (Self.isClosedDetails(el) ? "closed" : "open") : (self.topLayer.isOpen(el) || (el.tag == "dialog" && el.styleAttribute("open") != nil) ? "open" : "closed") // show(): open, not in the layer
            self.dispatchHere(event, at: el, payload: ["oldState": old, "newState": now])
        }
    }

    /// Dispatches a non-bubbling event at `el` only (toggle, close, cancel…); the result tells whether it was prevented.
    @discardableResult
    public func dispatchHere(_ event: String, at el: NNElement, payload: [String: Any] = [:]) -> NNEventResult {
        var shared = payload
        shared["$nnTarget"] = el.id
        return delegate?.document(self, dispatch: event, to: el, payload: shared) ?? []
    }
}

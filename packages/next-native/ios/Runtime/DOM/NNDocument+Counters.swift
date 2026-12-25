// CSS counters over the document (Style/NNCounters.swift has the algorithm's steps): after a style pass, in tree order.

import Foundation

extension NNDocument {
    /// Counters for the whole document, after a style pass (see the file's header).
    func updateCounters() {
        guard usesCounters, let root else { return }
        var preceding: [NNCounter] = []
        countElement(root, parentId: nil, parent: [], sibling: nil, preceding: &preceding)
    }

    /// The element's counters set, nil when it has no box (it is then not a sibling counters come from).
    @discardableResult
    private func countElement(_ el: NNElement, parentId: ObjectIdentifier?, parent: [NNCounter], sibling: [NNCounter]?,
                              preceding: inout [NNCounter]) -> [NNCounter]? {
        guard !el.isText, let s = el.style, s.display != "none" else { return nil }
        if s.display == "contents" { // no box: its children count as its parent's (Blink walks the layout tree)
            var last = sibling
            if let b = el.pseudoBefore, let cs = countPseudo(b, parentId: parentId ?? ObjectIdentifier(el), parent: parent, sibling: last, preceding: &preceding) { last = cs }
            for c in el.styleChildElements {
                if let cs = countElement(c, parentId: parentId, parent: parent, sibling: last, preceding: &preceding) { last = cs }
            }
            if let a = el.pseudoAfter, let cs = countPseudo(a, parentId: parentId ?? ObjectIdentifier(el), parent: parent, sibling: last, preceding: &preceding) { last = cs }
            return last
        }
        var set = NNCounters.inherit(parent: parent, sibling: sibling, preceding: preceding)
        let id = ObjectIdentifier(el)
        NNCounters.apply(s, list: listCounter(el, s), creator: id, parent: parentId, to: &set)
        if s.listItem, let item = set.last(where: { $0.name == "list-item" }), el.listOrdinal != item.value {
            el.listOrdinal = item.value
            el.box?.needsSync = true
            el.box?.textDirty = true
            if el.box == nil { textOwner(of: el)?.textDirty = true; markNeedsSync(el) } // an inline list item: its line
        }
        // a ::marker content reading counters: the item's (the marker is its first child, before ::before)
        if s.listItem, let m = el.markerStyle, NNCounters.reads(m[.content]),
           el.markerCounters.map({ $0.map { "\($0.name)=\($0.value)" } }) != set.map({ "\($0.name)=\($0.value)" }) {
            el.markerCounters = set
            el.box?.needsSync = true
            el.box?.textDirty = true
        }
        preceding = set
        var inner = set // style containment: the subtree reads the counters but changes new ones (NNCounter.sealed)
        if s.styleContained { for i in inner.indices { inner[i].sealed = true } }
        var last: [NNCounter]?
        if let b = el.pseudoBefore { last = countPseudo(b, parentId: id, parent: inner, sibling: nil, preceding: &preceding) }
        for c in el.styleChildElements {
            if let cs = countElement(c, parentId: id, parent: inner, sibling: last, preceding: &preceding) { last = cs }
        }
        if let a = el.pseudoAfter { countPseudo(a, parentId: id, parent: inner, sibling: last, preceding: &preceding) }
        return set
    }

    @discardableResult
    private func countPseudo(_ p: NNElement, parentId: ObjectIdentifier, parent: [NNCounter], sibling: [NNCounter]?,
                             preceding: inout [NNCounter]) -> [NNCounter]? {
        guard let s = p.style, let el = p.parent else { return nil }
        var set = NNCounters.inherit(parent: parent, sibling: sibling, preceding: preceding)
        let id = ObjectIdentifier(p)
        NNCounters.apply(s, list: s.listItem ? listCounter(p, s) : (nil, nil, nil), creator: id, parent: parentId, to: &set)
        if s.listItem, let item = set.last(where: { $0.name == "list-item" }), p.listOrdinal != item.value { // a ::before list item's marker
            p.listOrdinal = item.value
            p.box?.needsSync = true
            p.box?.textDirty = true
        }
        if NNCounters.reads(s[.content]) {
            // a counter() of a name the element does not have instantiates it at 0 (CSS Lists 3 §4.4.2)
            for case .list(let f) in s[.content].list ?? [] where f.count >= 2 && (f[0].keyword == "counter" || f[0].keyword == "counters") {
                if let name = f[1].keyword, !set.contains(where: { $0.name == name }) {
                    NNCounters.instantiate(name, 0, creator: id, parent: parentId, in: &set)
                }
            }
            p.markerCounters = set // its counters, the instantiated ones too (updateQuotes; Android's order)
            let text = NNGeneratedContent.text(s[.content], element: el, style: s, counters: set, depth: p.quoteDepth ?? 0)
            if NNGeneratedContent.hasImages(s[.content]) { // text runs and images
                if setGeneratedChildren(p, NNGeneratedContent.segments(s[.content], element: el, style: s, counters: set, depth: p.quoteDepth ?? 0), style: s) {
                    el.box?.textDirty = true
                    textOwner(of: el)?.textDirty = true
                    markNeedsSync(el)
                }
            } else if p.children.first?.text != text {
                p.children = text.isEmpty ? [] : [{
                    let node = NNElement(id: allocateNativeId(), tag: NNElement.textTag, props: [:], text: text)
                    node.parent = p
                    return node
                }()]
                p.box?.textDirty = true
                el.box?.textDirty = true
                textOwner(of: el)?.textDirty = true
                markNeedsSync(el)
            }
        }
        preceding = set
        return set
    }

    /// The quote depth of every ::before/::after and `<q>` (CSS Generated Content 3 §2.2: one depth across the document,
    /// in tree order), after a style pass in a document whose generated content uses quotes; a pseudo-element whose
    /// depth changed gets its text again (with its counters' values when it reads counters).
    func updateQuotes() {
        guard usesQuotes, let root else { return }
        var depth = 0
        quoteWalk(root, &depth)
    }

    private func quoteWalk(_ el: NNElement, _ depth: inout Int) {
        guard !el.isText, let s = el.style, s.display != "none" else { return }
        let q = el.tag == "q"
        if q { el.quoteDepth = depth } // its marks' depth (NNInlineContent)
        let outer = depth
        if let b = el.pseudoBefore { quotePseudo(b, &depth) } else if q { depth += 1 } // the UA's q::before
        for c in el.styleChildElements { quoteWalk(c, &depth) }
        if let a = el.pseudoAfter { quotePseudo(a, &depth) } else if q { depth = max(0, depth - 1) }
        if s.styleContained { depth = outer } // style containment: its quotes change no depth outside it (CSS Contain 2 §3.3)
    }

    private func quotePseudo(_ p: NNElement, _ depth: inout Int) {
        guard let s = p.style, let el = p.parent else { return }
        let content = s[.content]
        let before = depth
        depth = NNGeneratedContent.quoteDepth(after: content, from: depth)
        guard (p.quoteDepth ?? 0) != before else { return }
        p.quoteDepth = before
        guard NNGeneratedContent.readsQuotes(content) else { return }
        let counters = usesCounters && NNCounters.reads(content) ? p.markerCounters : nil
        if setGeneratedChildren(p, NNGeneratedContent.segments(content, element: el, style: s, counters: counters, depth: before), style: s) {
            el.box?.textDirty = true
            textOwner(of: el)?.textDirty = true
            markNeedsSync(el)
        }
    }

    /// The implicit list-item changes: an HTML list resets it (`<ol start>`, counting down from the number of items it
    /// owns when `reversed`), a list item increments it (by -1 when its list owner is a reversed `ol`) and `<li value>`
    /// sets it.
    private func listCounter(_ el: NNElement, _ s: NNComputedStyle) -> (reset: Int?, increment: Int?, set: Int?) {
        var out: (reset: Int?, increment: Int?, set: Int?) = (nil, nil, nil)
        if NNListMarker.isList(el) {
            let reversed = NNListMarker.start(list: el, items: 0).reversed
            let (start, _) = NNListMarker.start(list: el, items: reversed ? NNListMarker.ownedItems(el) : 0)
            out.reset = reversed ? start + 1 : start - 1
        }
        if s.listItem {
            out.increment = NNListMarker.owner(of: el).map { NNListMarker.start(list: $0, items: 0).reversed } == true ? -1 : 1
            out.set = NNListMarker.int(el.props["value"])
        }
        return out
    }
}

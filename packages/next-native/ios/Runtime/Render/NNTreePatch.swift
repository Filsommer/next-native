// A re-render of what a screen shows (a refresh, a Server Action's revalidated tree, a streamed snapshot of the same page)
// applied as a patch, as React reconciles: the new payload is built into a detached element tree, then compared with the
// mounted one, children paired by key as React pairs them (a pending boundary's fallback never with its content). What
// is the same stays as it is (elements, boxes, views: a typed field, an opened <details>, an inner
// scroller's offset, a running animation); an element whose server props changed gets those changes only (a prop the
// user or a script set and the server did not change stays: `renderedProps`); a subtree that differs is replaced.
// An island with new data props updates in place. Changed server content needs a new placeholder to adopt the
// mounted island (including its slot holders). JS-owned children
// (positive ids: portal content in a server element) are not the server's: never compared, never removed.
// Kotlin: dom/NNTreePatch.kt (the same rules; its differences: it refuses a patch that removes a mounted island or
// changes an override, which the full render then parks and adopts, where this one hands them over itself).

import Foundation

final class NNTreePatch {
    private let document: NNDocument
    /// An island (or a subtree holding islands, an override) is about to leave the document: its JS content is parked
    /// for the new placeholders to adopt (NNIslandsRuntime `willReplace`).
    private let handOver: (NNElement) -> Void
    /// Outermost placeholders to mount or update after the patch.
    private(set) var addedIslands: [NNElement] = []
    private(set) var kept = 0, replaced = 0, restyled = 0
    /// Why `patch` returned false (the caller renders the new tree in full).
    private(set) var refusal: String?

    private enum Change {
        case replace(NNElement, NNElement)
        /// Children between a common head and tail that differ in number: those of `parent` become `new`, before `before`.
        case range(parent: NNElement, old: [NNElement], new: [NNElement], before: NNElement?)
        case props(NNElement, NNElement)
        /// The same client component with other props or server children.
        case island(NNElement, NNElement)
    }
    private var changes: [Change] = []

    init(document: NNDocument, handOver: @escaping (NNElement) -> Void) {
        self.document = document
        self.handOver = handOver
    }

    /// Patches the tree under `old` (mounted) to `new` (built by NNTreeRenderer into the same document, detached). False
    /// when it cannot: nothing changed then. Either way what is left of `new` is the caller's to free.
    func patch(_ old: NNElement, _ new: NNElement) -> Bool {
        guard sameKind(old, new) else { refusal = "another root"; return false }
        plan(old, new)
        for c in changes {
            switch c {
            case .props(let o, let n):
                document.setProps(o, Self.changes(Self.rendered(o), n.props))
                o.renderedProps = o.props == n.props ? nil : n.props // what the user / a script set stays theirs
                restyled += 1
            case .island(let o, let n) where Self.updatesInPlace(o, n):
                document.setIsland(n.island, for: o)
                addedIslands.append(o)
                keepIsland(o, n)
            case .island(let o, let n), .replace(let o, let n):
                guard let parent = o.parent else { continue }
                if Self.hasJS(o) { handOver(o) }
                document.insert(n, into: parent, before: o)
                document.remove(o)
                addedIslands += Self.islands(in: n)
                replaced += 1
            case .range(let parent, let olds, let news, let before):
                for o in olds where Self.hasJS(o) { handOver(o) }
                for n in news {
                    document.insert(n, into: parent, before: before)
                    addedIslands += Self.islands(in: n)
                }
                for o in olds { document.remove(o) }
                replaced += 1
            }
        }
        return true
    }

    private func keepIsland(_ old: NNElement, _ new: NNElement) {
        #if DEBUG
        // NNTreeRenderer keeps request-scoped inspector slots on the placeholder, outside the JS props.
        // A new payload can change or drop them even when the component data is identical.
        let key = FlightDebugSlots.key
        old.props[key] = new.props[key]
        old.renderedProps?[key] = new.props[key]
        #endif
        kept += 1
    }

    private func plan(_ old: NNElement, _ new: NNElement) {
        // equal (sameKind): JS or a lazily built list owns the inside
        if old.island != nil { keepIsland(old, new); return }
        if old.virtual?.buildsChildren == true || old.isText { kept += 1; return }
        if let s = new.suspense, old.suspense?.shown == nil { document.setSuspense(s, for: old) } // (its fallback as rendered now)
        if Self.rendered(old) != new.props { changes.append(.props(old, new)) } else { kept += 1 }
        let oc = old.children.filter { $0.id < 0 }, nc = new.children
        if oc.count == nc.count, zip(oc, nc).allSatisfy({ $0.key == $1.key }) {
            for (o, n) in zip(oc, nc) {
                if sameKind(o, n) { plan(o, n) }
                else if sameIsland(o, n) { changes.append(.island(o, n)) }
                else { changes.append(.replace(o, n)) }
            }
            return
        }
        if oc.contains(where: { $0.key != nil }) || nc.contains(where: { $0.key != nil }) { return planKeyed(old, oc, nc) }
        // another number of children (a Suspense hole: a fallback of one element became content of three): the common
        // head and tail stay, the middle is replaced
        var head = 0
        while head < oc.count, head < nc.count, sameKind(oc[head], nc[head]) { head += 1 }
        var tail = 0
        while tail < oc.count - head, tail < nc.count - head, sameKind(oc[oc.count - 1 - tail], nc[nc.count - 1 - tail]) { tail += 1 }
        for i in 0..<head { plan(oc[i], nc[i]) }
        for k in 0..<tail { plan(oc[oc.count - 1 - k], nc[nc.count - 1 - k]) }
        changes.append(.range(parent: old, old: Array(oc[head..<(oc.count - tail)]), new: Array(nc[head..<(nc.count - tail)]),
                              before: tail > 0 ? oc[oc.count - tail] : nil))
    }

    /// Keyed children (React pairs them by key; a pending boundary's fallback is keyed apart from its content): each new
    /// child stays the old child of its key (an unkeyed one the next old unkeyed one) while they come in order; what lies
    /// between them is replaced. A new first, middle or last item is inserted, the others stay as they are; an item
    /// that moved before others is built anew (its state lost, not given to another item: docs/LIMITS.md).
    private func planKeyed(_ parent: NNElement, _ oc: [NNElement], _ nc: [NNElement]) {
        var at: [String: Int] = [:]
        for (i, o) in oc.enumerated() { if let k = o.key { at[k] = i } }
        var o0 = 0, n0 = 0
        for (j, n) in nc.enumerated() {
            guard let i = n.key.map({ at[$0] }) ?? (o0 < oc.count && oc[o0].key == nil ? o0 : nil), i >= o0,
                  sameKind(oc[i], n) || sameIsland(oc[i], n) else { continue }
            if o0 < i || n0 < j { changes.append(.range(parent: parent, old: Array(oc[o0..<i]), new: Array(nc[n0..<j]), before: oc[i])) }
            if sameKind(oc[i], n) { plan(oc[i], n) } else { changes.append(.island(oc[i], n)) }
            o0 = i + 1; n0 = j + 1
        }
        if o0 < oc.count || n0 < nc.count { changes.append(.range(parent: parent, old: Array(oc[o0...]), new: Array(nc[n0...]), before: nil)) }
    }

    /// The same client component and key, even when props or server children changed.
    private func sameIsland(_ a: NNElement, _ b: NNElement) -> Bool {
        a.island != nil && b.island != nil && a.tag == b.tag && a.key == b.key && a.island?.client == b.island?.client
    }

    /// Keep a mounted client tree attached across a data refresh. Parking it until JS adoption gives the
    /// intervening layout an empty placeholder and UIKit clamps the scroll offset to that shorter page.
    /// Server elements (including those passed as props) need the usual slot handoff.
    private static func updatesInPlace(_ old: NNElement, _ new: NNElement) -> Bool {
        guard old.tag == "nn-island", let a = old.island, let b = new.island,
              a.children.isEmpty, b.children.isEmpty, let first = old.children.first, first.id > 0 else { return false }
        func hasNodes(_ value: NNValue) -> Bool {
            switch value {
            case .nodes: return true
            case .array(let array): return array.contains(where: hasNodes)
            case .object(let object): return object.contains { hasNodes($0.value) }
            default: return false
            }
        }
        return !a.props.contains { hasNodes($0.value) } && !b.props.contains { hasNodes($0.value) }
    }

    /// Can `old` stay and become `new` by a props update (or as it is)? Keys must be equal, text and islands too, lazily
    /// built lists must hold the same rows.
    private func sameKind(_ a: NNElement, _ b: NNElement) -> Bool {
        guard a.tag == b.tag, a.isText == b.isText, a.key == b.key else { return false }
        if a.isText { return a.text == b.text }
        guard a.isClientLink == b.isClientLink, a.isHidden == b.isHidden, (a.suspense == nil) == (b.suspense == nil),
              (a.island == nil) == (b.island == nil) else { return false }
        if let ia = a.island, let ib = b.island, ia.client != ib.client || ia.props != ib.props || ia.children != ib.children { return false }
        // Layout can virtualize existing elements (including an island's rows) only in the mounted tree.
        // Compare those children normally. Only server-backed lists own the subtree (Kotlin hasServerRows).
        let builds = a.virtual?.buildsChildren == true
        guard builds == (b.virtual?.buildsChildren == true) else { return false }
        if builds, let va = a.virtual, let vb = b.virtual {
            guard let ra = va.serverChildren, let rb = vb.serverChildren, ra.count <= Self.maxComparedRows,
                  Self.rendered(a) == b.props, ra == rb else { return false }
        }
        return true
    }

    /// The props the server last rendered on `el`: what a patch compares (setProps keeps them once anything else
    /// changes the element: the user opening a <details>, a script's class).
    static func rendered(_ el: NNElement) -> NNObject { el.renderedProps ?? el.props }

    private static func changes(_ old: NNObject, _ new: NNObject) -> [String: NNValue?] {
        var out: [String: NNValue?] = [:]
        for (k, v) in new where old[k] != v { out[k] = .some(v) }
        for k in old.keys where new[k] == nil { out[k] = .some(nil) }
        return out
    }

    /// Islands, overrides or JS content (portals) under `el`: what `handOver` keeps for the new tree.
    private static func hasJS(_ el: NNElement) -> Bool {
        el.island != nil || el.children.contains { $0.id > 0 || hasJS($0) }
    }

    /// The outermost islands under `el` (itself included; an override's server children are hidden, not islands).
    private static func islands(in el: NNElement) -> [NNElement] {
        el.tag == "nn-island" ? [el] : el.tag == "nn-override" ? [] : el.children.flatMap(islands)
    }

    /// The key of the elements a pending boundary's fallback rendered (NNTreeRenderer): never paired with its content's.
    /// Kotlin: FALLBACK_KEY.
    static let fallbackKey = "\u{1}fallback "

    /// Rows compared node by node at most (a longer list that changed is replaced whole). Kotlin: MAX_COMPARED_ROWS.
    static let maxComparedRows = 2000
}

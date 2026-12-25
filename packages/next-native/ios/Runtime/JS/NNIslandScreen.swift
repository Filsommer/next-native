// The islands of one screen: the op stream applied to the screen's document, island props
// with server-children slots (§6.2), and the bookkeeping that lets a re-render (hot reload, RSC refetch) update
// islands in place and a JS reload put the server children back.
//
// Server children of an island move into a native holder (`nn-slot`, negative id) passed to JS as
// `{"$nnSlot": holderId, "islands": [...nested islands]}`; when JS creates `<nn-slot slot={holderId}>`, the holder
// moves inside it. Two or more React children that render something get a holder each, passed as an array of slots
// keyed as the server keyed them (`Children.toArray` sees each child, as on the web). Holders survive JS removing their slot (they are parked), so a later slot or a reload can show them.

import Foundation

final class NNIslandScreen {
    /// A top-level island mounted in JS.
    struct Mounted {
        let handle: Int
        /// The placeholder id JS renders into; after a re-render it is an alias of the new placeholder.
        let rootId: Int
        /// Its component (`componentRef`): what adopts it.
        let component: String
        var placeholder: NNElement
        /// JS-rendered children kept alive between `park()` and `adopt(into:)`.
        var parkedChildren: [NNElement] = []
        /// What it rendered when parked: its JS children and its server children's holders (wherever JS put them: a
        /// portal into `#modal-root`), and those of the islands nested there, recursively. The islands nested there
        /// are the only ones its adopter's may take over.
        var parkedRoots: [NNElement] = []
        /// Its own server children's holders when parked: route segments parked from them follow it to its adopter's.
        var ownHolders: [NNElement] = []
        /// The `park()` that parked it (its generation).
        var parkedBy = 0
    }

    struct Mark { let slots: Int; let containers: Int }

    /// The screen root's id in JS (`__nnMountIsland(…, screenId)`, `__nn.commit(ops, rootId)`).
    let id: Int
    private(set) weak var controller: NNScreenController?
    /// False until the launch screen's first frame is on screen: its islands mount after it.
    var frameShown: Bool
    /// Top-level placeholders waiting to mount.
    var pending: [NNElement] = []
    /// Islands whose first render waits under a kept server boundary (their JS ids, islands.js `islandHeld`): those
    /// boundaries show their fallback (Render/NNSuspense).
    var suspended: Set<Int> = []
    /// Fallbacks a re-render took out while islands under their boundary wait (NNIslandsRuntime.willReplace).
    var stashedFallbacks: [(ids: Set<Int>, holder: NNElement)] = []
    /// Its islands asked next/navigation's slot segment hooks (NNIslandsRuntime.slotSegments): each render re-sends the
    /// route state, so they ask again.
    var asksSlots = false
    let overrides = NNOverridePool()

    /// Top-level placeholders of the current render.
    private var placeholders: [NNElement] = []
    private var mounted: [Mounted] = []
    private var parked: [Mounted] = []
    /// Every placeholder JS renders into (top-level and nested) and the holders of their server children.
    private var containers: [NNElement] = []
    private var slots: [(placeholder: NNElement, holder: NNElement)] = []
    /// First placeholder id → current placeholder (JS keeps rendering into the id it mounted with).
    private var aliases: [Int: NNElement] = [:]
    /// Islands nested in server children (portals in JS, keyed and contained by the id they first mounted with): a
    /// re-render (a Server Action's refresh, an RSC refetch) gives them new placeholders, which take over that id and
    /// the JS content, so React updates them in place and their state (an open sheet) survives.
    private var nested: [(jsId: Int, component: String, element: NNElement)] = []
    private var nestedTaken: Set<Int> = []
    /// How each nested island was described to JS (`slot`), so describing its parent's children again (a route segment
    /// swapped inside them) leaves it as it is.
    private var nestedProps: [ObjectIdentifier: [String: Any]] = [:]
    /// Set while the props of a top-level island that will be adopted are built: only then do its nested islands
    /// keep their React state (a fresh parent mounts fresh portals).
    var reusesNested = false { didSet { if !reusesNested { adoptedRoots = nil } } }
    /// While `reusesNested`: the parked content of the island the one described adopts (`Mounted.parkedRoots`). Its
    /// nested islands take over only the ones nested there: another island of the same module still mounted (a page a
    /// navigation keeps for going back, an earlier opening of the same modal) keeps its own (flight-dev-leftovers: taking
    /// one moved its stale content in beside the island's own, and that island's portal rendered there too).
    private var adoptedRoots: [NNElement]?
    /// Route segments a navigation parked from inside an island's server children (a client layout component around
    /// `{children}`, an app's Providers): their islands stay in that island's children (`slot`), so React keeps them
    /// mounted and they come back with their state; they see the route they had (`frozenKeys`).
    private var parkedInHolders: [(holder: NNElement, root: NNElement)] = []
    /// Set while a refetched route segment inside an island's server children is described: its new nested islands
    /// take over the ids and JS content of the replaced content's (`nestedId`), as a whole re-render's do.
    var reuseRoot: NNElement?

    /// Set while an island's server children are described: the keys around the islands nested there, of the islands
    /// between them and the top-level one (empty directly in the top-level one's children), before their own `componentRef`.
    private var enclosingKeys: String?

    /// The first parked island of `placeholder`'s component (the ref is built once, not per parked island: a reordered list).
    private func parkedIndex(for placeholder: NNElement) -> Int? {
        guard !parked.isEmpty else { return nil }
        let component = Self.componentRef(placeholder)
        return parked.firstIndex { $0.component == component }
    }

    /// Whether `adopt(into:)` will find a parked island for `placeholder`.
    func willAdopt(_ placeholder: NNElement) -> Bool { parkedIndex(for: placeholder) != nil }
    /// What each JS `nn-slot` lent the one element its holder shows (asChild over server children: Model/NNSlotProps):
    /// the props, the child, and the child's own values of the keys they changed (given back when the slot lets go).
    private var loans: [ObjectIdentifier: Loan] = [:]
    private struct Loan { weak var slot: NNElement?; var props: NNObject; weak var child: NNElement?; var saved: [String: NNValue?] }
    /// Detached element that keeps parked holders and JS children alive.
    private lazy var parking: NNElement? = document?.createElement("nn-slot")

    init(id: Int, controller: NNScreenController, frameShown: Bool) {
        self.id = id
        self.controller = controller
        self.frameShown = frameShown
    }

    var document: NNDocument? { controller?.document }
    var mark: Mark { Mark(slots: slots.count, containers: containers.count) }

    // MARK: - Renders

    /// A tree or a route segment's subtree was mounted: `islands` are its top-level placeholders. The bookkeeping of
    /// subtrees that were freed meanwhile is dropped; parked subtrees (kept for going back) keep theirs.
    func beginRender(_ islands: [NNElement]) {
        if let document {
            let alive = { (el: NNElement) in document.element(el.id) === el }
            placeholders.removeAll { !alive($0) }
            pending.removeAll { !alive($0) }
            containers.removeAll { !alive($0) }
            slots.removeAll { !alive($0.placeholder) || !alive($0.holder) }
            nested.removeAll { !alive($0.element) }
            nestedProps = nestedProps.filter { id, _ in nested.contains { ObjectIdentifier($0.element) == id } }
            for (key, loan) in loans where loan.slot.map(alive) != true { giveBack(loan); loans[key] = nil }
        }
        // A data-only patch can queue an existing placeholder again, even before a held mount runs.
        if !islands.isEmpty {
            let known = Set(placeholders.map(\.id)), queued = Set(pending.map(\.id))
            placeholders += islands.filter { !known.contains($0.id) }
            pending += islands.filter { !queued.contains($0.id) }
        }
        nestedTaken = []
        rehomePortals()
    }

    /// Before the tree under `root` (nil: every tree) is replaced: keeps the JS-rendered children of each of its islands
    /// alive for `adopt(into:)`, and the portal content in its page elements for `rehomePortals`. Islands elsewhere (a
    /// parked page, the layouts around a swapped segment) stay mounted. Returns its generation (`takeParked(by:)`).
    @discardableResult
    func park(under root: NNElement? = nil) -> Int {
        let inside = { (el: NNElement) in root.map { r in el.closest { $0 === r } != nil } ?? true }
        pending.removeAll(where: inside)
        parkGeneration += 1
        guard let document, let parking else { return parkGeneration }
        var kept: [Mounted] = []
        for var m in mounted {
            guard inside(m.placeholder) else { kept.append(m); continue }
            m.parkedChildren = m.placeholder.children.filter { $0.id > 0 }
            m.ownHolders = slots.filter { $0.placeholder === m.placeholder }.map(\.holder)
            m.parkedRoots = withNestedHolders(m.parkedChildren + m.ownHolders)
            m.parkedChildren.forEach { document.append($0, to: parking) }
            m.parkedBy = parkGeneration
            parked.append(m)
        }
        mounted = kept
        // portal content in a page element of that tree (`#modal-root`): kept for the element the new tree renders
        // (`target`: `:body` / `:root` too, the document's own <body> / <html>: `createPortal(banner, document.body)` from a
        // layout's island, Vela EAP's cookie banner, was not parked, and a re-render dropped it for good: React never puts
        // portal content back. vela-eap-rerun)
        for htmlId in Set(targets.values) {
            guard let el = target(htmlId), inside(el) else { continue }
            let content = el.children.filter { $0.id > 0 }
            content.forEach { document.append($0, to: parking) }
            if !content.isEmpty { portalsParked.append((htmlId, content)) }
        }
        return parkGeneration
    }
    private var parkGeneration = 0

    /// Portal content parked by `park` goes into the element with its id in the new tree (`beginRender`): React keeps
    /// rendering into it, as on the web, where a refresh re-renders the layout's `#modal-root` in place. Content whose
    /// element the new tree has not stays parked (a page without it: on the web it is gone with its container).
    private func rehomePortals() {
        // a client root layout's <html> / <body> attributes onto the new tree's root / body (a re-render built them from
        // the server's props only)
        for (name, props) in singletonProps {
            guard let el = target(name), let document else { continue }
            let changed = props.filter { k, v in el.props[k] != v }
            if !changed.isEmpty { document.setProps(el, changed) }
        }
        guard let document, !portalsParked.isEmpty else { return }
        portalsParked.removeAll { p in
            guard let el = target(p.htmlId) else { return false }
            p.content.forEach { document.append($0, to: el) }
            return true
        }
    }

    /// Forgets the islands under `root` (it is about to be freed); returns the handles JS unmounts.
    func unmount(under root: NNElement) -> [Int] {
        let inside = { (el: NNElement) in el.closest { $0 === root } != nil }
        let handles = mounted.filter { inside($0.placeholder) }.map(\.handle)
        mounted.removeAll { inside($0.placeholder) }
        pending.removeAll(where: inside)
        return handles
    }

    /// Check mount identity before running JS. A queued update can gain or lose children before it runs.
    var mountedIds: Set<Int> { Set(mounted.map { $0.placeholder.id }) }

    /// A mounted island's props again, its server children taken from the holder they live in now (a route segment
    /// swapped inside them): nested islands described before keep their id and props (and React state) with their own
    /// children described again, new ones are described like in `islandProps`. Nil when `el` is not a mounted top-level
    /// island, or has no holders and this is a segment swap rather than a data update.
    func refreshedProps(_ el: NNElement, dataUpdate: Bool = false) -> (handle: Int, props: NNOrderedMap<Any>)? {
        let holders = holders(of: el)
        guard let m = mounted.first(where: { $0.placeholder === el || aliases[$0.rootId] === el }), dataUpdate || !holders.isEmpty else { return nil }
        let outer = enclose(el)
        defer { enclosingKeys = outer }
        var props = (el.island?.props ?? [:]).mapValues(json)
        if !holders.isEmpty { props["children"] = children(holders, of: el) }
        return (m.handle, props)
    }

    /// The top-level mounted island whose server children (or a nested island's) contain `el`: the one to describe
    /// again when a route segment swaps there.
    func owningIsland(of el: NNElement) -> NNElement? {
        var island = el.closest { $0.tag == "nn-island" }
        while let cur = island {
            if mounted.contains(where: { $0.placeholder === cur || aliases[$0.rootId] === cur }) { return cur }
            island = cur.parent?.closest { $0.tag == "nn-island" }
        }
        return nil
    }

    /// A navigation parks `root` (still in the document): when it sits in an island's server children, its islands stay
    /// described there. Returns the keys `__nnFreezeRoute` takes for the outermost islands under `root`: top-level
    /// handles and nested ones (`"n<id>"`).
    func parking(_ root: NNElement) -> [Any] {
        if let holder = root.parent?.closest({ el in slots.contains { $0.holder === el } }) {
            parkedInHolders.removeAll { $0.root === root }
            parkedInHolders.append((holder, root))
        }
        return frozenKeys(under: root)
    }

    /// `root` is in the document again (going back) or freed: it is no longer described from its parking place. Returns
    /// the island that described it (to describe again when freed) and the freeze keys under it.
    func unparking(_ root: NNElement) -> (owner: NNElement?, keys: [Any]) {
        let entry = parkedInHolders.first { $0.root === root }
        parkedInHolders.removeAll { $0.root === root }
        let owner = entry.flatMap { e in slots.last { $0.holder === e.holder }?.placeholder }.flatMap(owningIsland)
        return (owner, frozenKeys(under: root))
    }

    /// The freeze keys of the islands under `root` (NNIslandsRuntime.freezeRoute).
    func freezeKeys(under root: NNElement) -> [Any] { frozenKeys(under: root) }

    private func frozenKeys(under root: NNElement) -> [Any] {
        Self.islands(in: root).compactMap { el -> Any? in
            if let m = mounted.first(where: { $0.placeholder === el }) { return m.handle }
            if let at = nestedProps[ObjectIdentifier(el)]?["at"] as? Int { return "n\(at)" }
            return nil
        }
    }

    /// The parked island of the same component (in document order) now renders into `placeholder`.
    func adopt(into placeholder: NNElement) -> Mounted? {
        guard let document, let i = parkedIndex(for: placeholder) else { return nil }
        var m = parked.remove(at: i)
        m.parkedChildren.forEach { document.append($0, to: placeholder) }
        m.parkedChildren = []
        m.placeholder = placeholder
        aliases[m.rootId] = placeholder
        mounted.append(m)
        return m
    }

    /// The JS handle of the island mounted in `el` (agent tree: a layout's island keeps its handle across navigations),
    /// or for an island nested in another's server children the id JS keys its portal by, as `"n<id>"`.
    func handle(of el: NNElement) -> Any? {
        if let m = mounted.first(where: { $0.placeholder === el }) { return m.handle }
        return (nestedProps[ObjectIdentifier(el)]?["at"] as? Int).map { "n\($0)" }
    }

    /// The outermost islands inside `el` as `__nnFreezeRoute`'s keys, nested ones (a client provider's server children)
    /// too: a server-rendered link's (NNIslandsRuntime.linkNavigation), a kept page's (renewBfcache).
    func keys(inside el: NNElement) -> [Any] { frozenKeys(under: el) }

    func record(handle: Int, placeholder: NNElement) {
        mounted.append(Mounted(handle: handle, rootId: placeholder.id, component: Self.componentRef(placeholder), placeholder: placeholder))
    }

    /// The parked islands no render adopted (`generation`: only those that `park()` parked), now unmounted.
    func takeParked(by generation: Int? = nil) -> [Mounted] {
        guard let generation else { defer { parked = [] }; return parked }
        let taken = parked.filter { $0.parkedBy == generation }
        parked.removeAll { $0.parkedBy == generation }
        return taken
    }

    /// JS is going away (reload): server children back into their placeholders, every JS view freed.
    func reset() {
        restore(from: Mark(slots: 0, containers: 0))
        if let document, let parking { parking.children.filter { $0.id > 0 }.forEach(document.remove) }
        // portal content in page elements (`#modal-root`, `:body` / `:root`) too: the new JS renders it again, and a copy
        // left behind was a dead duplicate (Vela EAP's cookie banner twice after an islands reload, its backdrop
        // blocking taps; vela-eap-rerun fix)
        if let document {
            for name in Set(targets.values) { target(name)?.children.filter { $0.id > 0 }.forEach(document.remove) }
        }
        mounted = []
        parked = []
        aliases = [:]
        targets = [:]
        portalsParked = []
        nested = []
        nestedProps = [:]
        pending = placeholders
    }

    /// `roots` and, recursively, the holders of the server children of the islands nested within them, wherever JS
    /// put them (a nested Dialog's content portalled to the body, with a stateful island in it).
    private func withNestedHolders(_ roots: [NNElement]) -> [NNElement] {
        var roots = roots, rest = slots
        while let i = rest.firstIndex(where: { s in roots.contains { r in s.placeholder.closest { $0 === r } != nil } }) {
            roots.append(rest.remove(at: i).holder)
        }
        return roots
    }

    /// Undoes the slots and JS content created since `mark` (a failed mount, a reload).
    func restore(from mark: Mark) {
        guard let document, let parking else { return }
        let slots = self.slots[mark.slots...], containers = self.containers[mark.containers...]
        for s in slots { document.append(s.holder, to: parking) }
        for c in containers { c.children.filter { $0.id > 0 }.forEach(document.remove) }
        for (key, loan) in loans where loan.slot.map({ document.element($0.id) === $0 }) != true { giveBack(loan); loans[key] = nil }
        for s in slots.reversed() { // (a placeholder's later holders first: each goes before what is back already)
            let first = s.placeholder.children.first
            s.holder.children.forEach { document.insert($0, into: s.placeholder, before: first) }
            document.remove(s.holder)
        }
        self.slots.removeSubrange(mark.slots...)
        self.containers.removeSubrange(mark.containers...)
    }

    // MARK: - Island props

    /// Flight props as JSON with markers; the server children move into a slot holder.
    func islandProps(_ el: NNElement) -> NNOrderedMap<Any> {
        var adopting: [NNElement]?
        if reusesNested, adoptedRoots == nil { // the top-level island: what the parked island it adopts rendered
            let adopted = parkedIndex(for: el).map { parked[$0] }
            adoptedRoots = adopted?.parkedRoots ?? []
            adopting = adopted?.ownHolders
        }
        containers.append(el)
        let outer = enclose(el)
        defer { enclosingKeys = outer }
        var props = (el.island?.props ?? [:]).mapValues(json)
        if let document, !el.children.isEmpty {
            let all = el.children
            let groups = el.island?.childGroups.flatMap { g in g.reduce(0) { $0 + $1.count } == all.count ? g.filter { $0.count > 0 } : nil }
            let split = groups?.isEmpty == false
            var holders: [NNElement] = [], at = 0
            for g in split ? groups! : [(all.count, "")] {
                let holder = document.createElement("nn-slot")
                all[at..<at + g.count].forEach { document.append($0, to: holder) }
                at += g.count
                if split { holder.key = g.key }
                slots.append((el, holder))
                holders.append(holder)
            }
            // (Kotlin islandProps: the route segments parked from the adopted island's server children stay described)
            if let old = adopting { parkedInHolders = parkedInHolders.map { p in old.contains { $0 === p.holder } ? (holders[0], p.root) : p } }
            props["children"] = children(holders, of: el)
        }
        return props
    }

    /// `el`'s server children's holders (islandProps), in order.
    private func holders(of el: NNElement) -> [NNElement] { slots.filter { $0.placeholder === el }.map(\.holder) }

    /// The `children` prop of server children in `holders`: one slot, or an array of slots keyed as the server keyed
    /// the React children they hold (islandProps). A lone child keyed by its place stays one slot (`Children.only`),
    /// keyed: React keeps its fiber, and the islands nested in it, when a second child starts to render (a late
    /// `<Suspense>` sibling: reorder-followups-skeptic; unkeyed, React mounted it again). One text alone is the string,
    /// as React gives it on the web (`<SelectItem value="a">Apple</SelectItem>` in a server page): libraries test
    /// `typeof children === "string"` (UI SDK's list items take their label from it, else the value: ui-sdk-real-core);
    /// its holder stays, unshown, for a reload to put back.
    private func children(_ holders: [NNElement], of el: NNElement) -> Any {
        if holders.count == 1, holders[0].key == nil, holders[0].children.count == 1, holders[0].children[0].isText {
            return holders[0].children[0].text ?? ""
        }
        if holders.count == 1 {
            var s = slot(holders[0], of: el)
            if let key = holders[0].key { s["key"] = key }
            return s
        }
        return holders.map { h -> [String: Any] in
            var s = slot(h, of: el)
            s["key"] = h.key ?? ""
            return s
        }
    }

    /// What is described until `enclosingKeys` is set back (to the value returned) is nested in `el`'s server children or props.
    private func enclose(_ el: NNElement) -> String? {
        let outer = enclosingKeys
        enclosingKeys = outer.map { $0 + Self.keys(around: el) } ?? ""
        return outer
    }

    /// `el`'s server children (`slot`); a server error in them is thrown inside the island's tree (islands.js
    /// `SlotError`), where catchError / an app's error boundary around them catches it, as on the web.
    private func slot(_ holder: NNElement, of el: NNElement) -> [String: Any] {
        var children = slot(holder)
        // (not an error.tsx's island: its props carry the error it shows)
        if case .object(let shown)? = el.island?.props["error"], shown["$nnError"] != nil { return children }
        if let error = Self.serverError(in: holder) { children["error"] = json(error) }
        return children
    }

    /// The first server error NNTreeRenderer rendered under `el` (`$nnError`), not inside a nested island (its own).
    private static func serverError(in el: NNElement) -> NNValue? {
        for child in el.children where child.island == nil {
            if let error = child.props["$nnError"] ?? serverError(in: child) { return error }
        }
        return nil
    }

    private func containsForm(_ el: NNElement) -> Bool {
        el.children.contains { $0.island == nil && ($0.tag == "form" || containsForm($0)) }
    }

    private func slot(_ holder: NNElement) -> [String: Any] {
        let parkedHere = parkedInHolders.filter { $0.holder === holder }.flatMap { Self.islands(in: $0.root) }
        let nested = (Self.islands(in: holder) + parkedHere).map { el -> [String: Any] in
            if var described = nestedProps[ObjectIdentifier(el)] {
                // described before (refreshedProps): the same id and props; its own server children described again
                if case let inner = holders(of: el), !inner.isEmpty, var props = described["props"] as? NNOrderedMap<Any> {
                    let outer = enclose(el)
                    props["children"] = children(inner, of: el)
                    enclosingKeys = outer
                    described["props"] = props
                    nestedProps[ObjectIdentifier(el)] = described
                }
                return described
            }
            let props = islandProps(el) // moves the server children out of `el` first
            let description: [String: Any] = ["at": nestedId(el), "module": Self.moduleRef(el),
                                              "export": el.island?.client.exportName ?? "default", "props": props]
            nestedProps[ObjectIdentifier(el)] = description
            return description
        }
        var slot: [String: Any] = ["$nnSlot": holder.id, "islands": nested]
        if containsForm(holder) { slot["form"] = true }
        return slot
    }

    /// The id JS knows a nested placeholder by: the id of the earlier render's placeholder of the same component (in
    /// order, still in the document), whose JS content moves into `el`; else `el`'s own.
    private func nestedId(_ el: NNElement) -> Int {
        let component = (enclosingKeys ?? "") + Self.componentRef(el)
        guard let document else { return el.id }
        // never from a parked page (it keeps its own); on a segment refetch only from the content it replaces
        let reusable = { (prev: NNElement) -> Bool in
            if let root = self.reuseRoot { return prev.closest { $0 === root } != nil }
            if let roots = self.adoptedRoots, !roots.contains(where: { r in prev.closest { $0 === r } != nil }) { return false }
            return !self.parkedInHolders.contains { p in prev.closest { $0 === p.root } != nil }
        }
        if reusesNested || reuseRoot != nil, let i = nested.firstIndex(where: { !nestedTaken.contains($0.jsId) && $0.component == component
                                              && $0.element !== el && document.element($0.element.id) === $0.element && reusable($0.element) }) {
            let previous = nested[i]
            previous.element.children.filter { $0.id > 0 }.forEach { document.append($0, to: el) }
            aliases[previous.jsId] = el
            nested[i].element = el
            nestedTaken.insert(previous.jsId)
            return previous.jsId
        }
        nested.removeAll { $0.jsId == el.id }
        nested.append((el.id, component, el))
        nestedTaken.insert(el.id)
        return el.id
    }

    private func json(_ value: NNValue) -> Any {
        switch value {
        case .null: return NSNull()
        case .undefined: return "$undefined"
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): // plain data (the Search page's 5,000 summaries): its JSON text at once
            if let raw = NNPropsJSON.plain(value) { return raw }
            return a.map(json)
        case .object(let o):
            if let raw = NNPropsJSON.plain(value) { return raw }
            return o.mapValues(json)
        case .nodes(let nodes): return json(nodes)
        case .tagged(NNValue.jsonType, let text): return NNPropsJSON.Raw(text: text) // long plain lists: their text as is
        case .tagged("Date", let iso): return ["$nnDate": iso]
        case .tagged("Cycle", let key): return ["$nnCycle": key] // the object marked `$nnId: key` around it (FlightTreeBuilder)
        case .tagged("ServerAction", _), .tagged("BoundServerAction", _): return NNServerReference(value).map(\.islandProp) ?? "$undefined"
        case .tagged("ClientReference", let ref): return Self.clientRef(ref) ?? "$undefined" // a client module's export as a value (motion's `domAnimation`)
        case .tagged: return "$undefined" // BigInt, Infinity/NaN, Symbol, Map/Set: not supported yet
        }
    }

    /// React elements in a prop other than `children`: one client element → `$nnEl` {module, export, props}, one host
    /// element of host elements and text → `$nnEl` {tag, props} (Base UI's `render={<a href="/" />}`: the part clones it
    /// with its className and children, as on the web; a slot drew an empty `<a>` beside the part's children), anything
    /// else is rendered natively into a holder → `$nnSlot`. Android: NNIslandScreen.kt (lockstep).
    private func json(_ nodes: [NNNode]) -> Any {
        if nodes.count == 1, case .client(let ref, let key, let props, let children) = nodes[0], ref.builtin == nil,
           children.isEmpty, ref.modulePath.flatMap({ nnGeneratedOverrides[$0] }) == nil {
            var el: [String: Any] = ["module": ref.modulePath ?? ref.id, "export": ref.exportName, "props": FlightDebugSlots.forJS(props).mapValues(json)]
            el["key"] = key
            return ["$nnEl": el]
        }
        if nodes.count == 1, case .element = nodes[0], Self.hostOnly(nodes[0]) { return hostElement(nodes[0]) }
        guard let document, let controller else { return "$undefined" }
        let rendered = NNTreeRenderer(document: document, overrides: nnGeneratedOverrides).render(nodes)
        let holder = document.createElement("nn-slot")
        if let html = rendered.root {
            html.children.first { $0.tag == "body" }?.children.forEach { document.append($0, to: holder) }
            document.remove(html)
        }
        for (el, factory) in rendered.overrides {
            document.setHostedView(controller.overrideHost?.makeView(for: factory, props: NNProps(el.island?.props ?? [:]), in: controller), for: el)
        }
        return slot(holder)
    }

    /// Host elements and text only (no client component, no inner HTML, nothing streamed).
    private static func hostOnly(_ node: NNNode) -> Bool {
        switch node {
        case .text: return true
        case .element(_, _, let props, let children): return props["dangerouslySetInnerHTML"] == nil && children.allSatisfy(hostOnly)
        default: return false
        }
    }

    /// A `hostOnly` node as islands.js revives it: text as a string, an element as `{"$nnEl": {tag, props, key?}}`.
    private func hostElement(_ node: NNNode) -> Any {
        switch node {
        case .text(let s): return s
        case .element(let tag, let key, let props, let children):
            var p = FlightDebugSlots.forJS(props).mapValues(json)
            if !children.isEmpty { p["children"] = children.count == 1 ? hostElement(children[0]) : children.map(hostElement) }
            var el: [String: Any] = ["tag": tag, "props": p]
            el["key"] = key
            return ["$nnEl": el]
        default: return "$undefined"
        }
    }

    // MARK: - Server children in a web island

    /// A slot holder's server-rendered tree as the React elements of a web island (web-proxy.js `serverTree`): host
    /// elements `{"$nnEl": {tag, props}}` with their children, text as strings, islands `{"$nnEl": {module, export,
    /// props}}` whose children are their own server children; `nn-slot`/`nn-segment` hold no box and add none.
    /// Android: NNIslandScreen.kt serverTree (lockstep).
    func serverTree(_ holderId: Int) -> [Any] {
        guard let holder = document?.element(holderId) else { return [] }
        return holder.children.flatMap(webNodes)
    }

    private func webNodes(_ el: NNElement) -> [Any] {
        if el.isText { return [el.text ?? ""] }
        if el.id > 0 { return [] } // what JS rendered (a nested island's own content), not server children
        var props: [String: Any] = [:]
        let children: [NNElement]
        var node: [String: Any]
        if let island = el.island {
            for (k, v) in island.props { if let j = webJSON(v) { props[k] = j } }
            let holders = holders(of: el)
            children = holders.isEmpty ? el.children : holders.flatMap(\.children)
            node = ["module": Self.moduleRef(el), "export": island.client.exportName]
        } else if el.tag.hasPrefix("nn-") {
            return el.children.flatMap(webNodes)
        } else {
            for (k, v) in FlightDebugSlots.forJS(el.props) { if let j = webJSON(v) { props[k] = j } }
            // the nodes native parsed from it are no children for React (#60): the prop keeps the server's bytes
            children = el.props["dangerouslySetInnerHTML"]?.object?["__html"]?.string == nil ? el.children : []
            node = ["tag": el.tag]
        }
        let kids = el.island == nil ? virtualRows(el) ?? children.flatMap(webNodes) : children.flatMap(webNodes)
        if !kids.isEmpty { props["children"] = kids }
        node["props"] = NNPropsJSON.Ordered(pairs: props.sorted { $0.key < $1.key })
        return [["$nnEl": NNPropsJSON.Ordered(pairs: node.sorted { $0.key < $1.key })]]
    }

    /// A virtualized list's rows (DOM/Virtual) for the web: every row the server sent, built into a scratch element and
    /// freed again; the container's own children are only the rows built near the screen (glimm-island-profile: a
    /// 150-row page in a web island showed its first 14). nil: not a virtual list of server rows. Android: lockstep.
    private func virtualRows(_ el: NNElement) -> [Any]? {
        guard let nodes = el.virtual?.sourceNodes, let document else { return nil }
        let scratch = document.createElement(el.tag, props: [:])
        defer { document.remove(scratch) }
        for node in nodes { _ = document.buildRow(node, into: scratch, before: nil) }
        return scratch.children.flatMap(webNodes)
    }

    /// A prop for the web: `undefined` left out, elements as their tree, dates as islands get them.
    private func webJSON(_ value: NNValue) -> Any? {
        switch value {
        case .undefined: return nil
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): return a.map { webJSON($0) ?? NSNull() }
        case .object(let o): return NNPropsJSON.Ordered(pairs: o.compactMapValues(webJSON).map { ($0.key, $0.value) }) // the server's order
        case .nodes(let nodes):
            guard let document else { return nil }
            let rendered = NNTreeRenderer(document: document, overrides: [:]).render(nodes)
            guard let html = rendered.root else { return nil }
            defer { document.remove(html) }
            return (html.children.first { $0.tag == "body" }?.children ?? []).flatMap(webNodes)
        case .tagged(NNValue.jsonType, let text): return NNPropsJSON.Raw(text: text)
        case .tagged("Date", let iso): return ["$nnDate": iso]
        case .tagged("ClientReference", let ref): return Self.clientRef(ref) // the web islands page has the module too (MUI's `theme={theme}`)
        case .tagged: return nil
        }
    }

    /// A client module's export passed as a value (`id#export`) → `{"$nnRef": {module, export}}` (islands.js, the web
    /// islands page: props.js). Android: NNIslandScreen.kt clientRef (lockstep).
    private static func clientRef(_ ref: String) -> [String: Any]? {
        guard let hash = ref.lastIndex(of: "#") else { return nil }
        return ["$nnRef": ["module": String(ref[..<hash]), "export": String(ref[ref.index(after: hash)...])]]
    }

    // MARK: - Op stream

    /// Touch listeners are read directly from the element when dispatching. Only appending
    /// these names can bypass layout. An animation waiter must still run eventsChanged.
    private static func appendTouchListeners(_ changes: [String: NNValue?], to el: NNElement) -> Bool {
        guard changes.count == 1, let value = changes["$events"] ?? nil, let names = value.array,
              !el.isText, let old = (el.props["$events"] ?? .array([])).array,
              names.count > old.count, names.starts(with: old),
              !old.contains(.string("onAnimationsEnd")) else { return false }
        for name in names.dropFirst(old.count) {
            switch name.string {
            case "onTouchStart", "onTouchMove", "onTouchMoveActive", "onTouchEnd", "onTouchCancel": break
            default: return false
            }
        }
        el.props["$events"] = value
        return true
    }

    /// Applies one commit (`[OP, args…, OP, args…]`); ids JS no longer knows natively are skipped.
    /// Empty commits and repeated attribute writes from timers or observers need no layout.
    /// The caller still drains pending work and mounts.
    @discardableResult
    func apply(_ ops: [Any]) -> Bool {
        guard let document else { return true }
        func int(_ i: Int) -> Int { (ops[i] as? NSNumber)?.intValue ?? 0 }
        var needsLayout = false
        var i = 0
        while i < ops.count {
            let op = int(i)
            guard let arity = Self.arity[op], i + arity <= ops.count else { return true } // undecodable: drop the rest
            if op != 6 { needsLayout = true }
            switch op {
            case 1:
                let el = document.createElement(ops[i + 2] as? String ?? "div", props: Self.props(ops[i + 3]), id: int(i + 1))
                if el.tag == "nn-slot" { fill(el) }
                if el.props["dangerouslySetInnerHTML"] != nil { Self.fillHTML(el, in: document) }
            case 2:
                document.createText(ops[i + 2] as? String ?? "", id: int(i + 1))
            case 3:
                if let parent = element(int(i + 1)), let child = element(int(i + 2)) { document.append(child, to: parent) }
            case 4:
                if let parent = element(int(i + 1)), let child = element(int(i + 2)) {
                    document.insert(child, into: parent, before: element(int(i + 3)))
                }
            case 5:
                if let child = element(int(i + 2)) {
                    rescueSlots(in: child)
                    document.remove(child)
                }
            case 6:
                if let el = element(int(i + 1)) {
                    let changes = Self.props(ops[i + 2], nullAsNil: true)
                    if el.id > 0, el.id == int(i + 1), !el.isText, el.tag != "nn-slot", targets[el.id] == nil, aliases[el.id] == nil,
                       changes.allSatisfy({ $0.key.hasPrefix("data-") && el.props[$0.key] == $0.value }) {
                        i += arity
                        continue
                    }
                    needsLayout = true
                    if el.tag == "nn-slot" { // what it lends goes to its child (lend)
                        document.setProps(el, changes.filter { !NNSlotProps.lendable($0.key) })
                        let lent = changes.filter { NNSlotProps.lendable($0.key) }
                        if changes.keys.contains("slot") { fill(el, changes: lent) } else if !lent.isEmpty { lend(el, changes: lent) }
                    } else {
                        // A slot can lend a prop to a child. A portal can update a singleton's saved props.
                        if ops.count == arity, el.id > 0, el.id == int(i + 1), targets[el.id] == nil, aliases[el.id] == nil,
                           Self.appendTouchListeners(changes, to: el)
                            || document.applyControlledTextValueEcho(el, changes) {
                            return false
                        }
                        document.setProps(el, changes)
                        if changes.keys.contains("dangerouslySetInnerHTML") { Self.fillHTML(el, in: document) }
                        if let name = targets[int(i + 1)], name.hasPrefix(":") { // a singleton's: kept for re-renders
                            for (k, v) in changes { singletonProps[name, default: [:]][k] = v }
                        }
                    }
                } else { needsLayout = true }
            case 7:
                if let el = element(int(i + 1)) { document.setText(el, ops[i + 2] as? String ?? "") }
            case 9: // a view transition (host-config.js startViewTransition): 1 before its mutations, 2 once they are done
                let types = (ops[i + 2] as? [Any])?.compactMap { $0 as? String } ?? []
                MainActor.assumeIsolated { // (commits run on the main thread)
                    if int(i + 1) == 1 {
                        viewTransition = controller.flatMap { NNViewTransition.beginIsland(document: document, host: $0.view, types: types) }
                    } else {
                        viewTransition?.run(entering: nil)
                        viewTransition = nil
                    }
                }
            case 10: // a portal into a page element (react-dom createPortal; host-config.js TARGET): its JS id is that element
                targets[int(i + 1)] = ops[i + 2] as? String
            default: // 8
                if let el = element(int(i + 1)) { document.setHidden(el, int(i + 2) == 1) }
            }
            i += arity
        }
        return needsLayout
    }

    /// An island element's `dangerouslySetInnerHTML` (JS commits it, JS/NNIslandScreen): its children are the string's
    /// nodes, built again when the string changes; none once the prop is gone (React renders its children then).
    private static func fillHTML(_ el: NNElement, in document: NNDocument) {
        for c in el.children where c.id < 0 { document.remove(c) } // what an earlier string built (native ids)
        guard let html = el.props["dangerouslySetInnerHTML"]?.object?["__html"]?.string else { return }
        func append(_ nodes: [NNNode], to parent: NNElement) {
            for node in nodes {
                switch node {
                case .element(let tag, _, let props, let children):
                    let e = document.createElement(tag, props: props)
                    document.append(e, to: parent)
                    append(children, to: e)
                case .text(let t): document.append(document.createText(t), to: parent)
                default: break
                }
            }
        }
        append(NNHTMLFragment.parse(html), to: el)
    }

    private static let arity = [1: 4, 2: 3, 3: 3, 4: 4, 5: 3, 6: 3, 7: 3, 8: 3, 9: 3, 10: 3]
    /// An island's view transition between its two ops (9).
    private var viewTransition: NNViewTransition?

    /// An alias wins: a nested placeholder that handed its id to the next render's is still in the document until JS
    /// replaces its slot.
    func element(_ id: Int) -> NNElement? { aliases[id] ?? document?.element(id) ?? targets[id].flatMap(target) }
    /// A TARGET's element: `:root` / `:body` the document's own <html> / <body> (React DOM's singletons, host-config.js),
    /// else the page element with that id attribute. Android: NNIslandScreen.kt target (lockstep).
    private func target(_ name: String) -> NNElement? {
        guard let document else { return nil }
        switch name {
        case ":root": return document.root
        case ":body": return document.root?.children.first { $0.tag == "body" }
        default: return document.element(withId: name)
        }
    }
    /// Portal containers' JS ids → the id attribute of the page element they stand for (op 10), looked up at each use;
    /// a client root layout's <html> / <body> attributes go to `:root` / `:body`.
    private var targets: [Int: String] = [:]
    /// What the singletons set on `:root` / `:body` (nil: removed), put back after a re-render (`rehomePortals`).
    private var singletonProps: [String: [String: NNValue?]] = [:]
    /// JS content of page elements a re-render replaces (`park`), by the id attribute it goes back under (`rehomePortals`).
    private var portalsParked: [(htmlId: String, content: [NNElement])] = []

    /// A JS `nn-slot` shows the holder named by its `slot` prop (replacing the holder of an earlier render). The holder it
    /// showed is parked when it is this render's (another slot may show it again: NavigationMenu's Viewport switching
    /// between its items' Content, back to the first), freed when it is an earlier render's.
    private func fill(_ slot: NNElement, changes: [String: NNValue?] = [:]) {
        guard let document else { return }
        for old in slot.children where old.id < 0 {
            if let parking, slots.contains(where: { $0.holder === old }) { document.append(old, to: parking) } else { document.remove(old) }
        }
        if let id = slot.props["slot"]?.number, let holder = document.element(Int(id)) { document.append(holder, to: slot) }
        lend(slot, changes: changes)
    }

    /// asChild over server children (Model/NNSlotProps): the props a component cloned onto the slot (JS keeps them on
    /// its `nn-slot`) go to the one element the slot's holder shows, and the slot keeps only its own (no class of its
    /// own to match, as the web has no such wrapper). With no single element there, the slot keeps them.
    private func lend(_ slot: NNElement, changes: [String: NNValue?] = [:]) {
        guard let document else { return }
        let key = ObjectIdentifier(slot)
        var props = slot.props.entries.reduce(into: NNObject()) { o, e in if NNSlotProps.lendable(e.key) { o[e.key] = e.value } }
        if let loan = loans[key], loan.slot === slot {
            giveBack(loan)
            for (k, v) in loan.props.entries { props[k] = v }
        }
        for (k, v) in changes { props[k] = v }
        loans[key] = nil
        // A slot that took this holder from another (a component moved its server children into an earlier parent: React
        // places the new nn-slot before it removes the old one): that loan is given back now; the old slot keeps its props.
        if let holder = slot.children.first(where: { $0.id < 0 }) {
            for (k, l) in loans where l.child?.parent === holder { giveBack(l); loans[k] = Loan(slot: l.slot, props: l.props, child: nil, saved: [:]) }
        }
        if props.isEmpty && !slot.props.keys.contains(where: NNSlotProps.lendable) { return } // a plain slot (no clone)
        guard !props.isEmpty, let child = Self.lentChild(slot) else {
            var back: [String: NNValue?] = [:] // the slot keeps them (MAIN's behaviour): a wrapper without a box
            for k in slot.props.keys where NNSlotProps.lendable(k) && props[k] == nil { back[k] = .some(nil) }
            for (k, v) in props.entries where slot.props[k] != v { back[k] = v }
            if !back.isEmpty { document.setProps(slot, back) }
            return
        }
        var lent: [String: NNValue?] = [:], saved: [String: NNValue?] = [:]
        for (k, v) in NNSlotProps.merge(slot: props, child: child.props).entries where child.props[k] != v {
            lent[k] = v
            saved[k] = child.props[k]
        }
        let own = slot.props.keys.filter(NNSlotProps.lendable)
        if !own.isEmpty { document.setProps(slot, Dictionary(uniqueKeysWithValues: own.map { ($0, NNValue?.none) })) }
        if !lent.isEmpty { document.setProps(child, lent) }
        loans[key] = Loan(slot: slot, props: props, child: child, saved: saved)
    }

    /// The one element a JS `nn-slot`'s holder shows: what the slot lends its props to, and what a ref to the slot stands
    /// for (NNFormsBridge: its rect, focus, scrollIntoView…); nil for other elements, text, several elements or an `nn-*`.
    static func lentChild(_ slot: NNElement) -> NNElement? {
        guard slot.tag == "nn-slot", let shown = slot.children.first(where: { $0.id < 0 })?.children
            .filter({ !$0.isText || !($0.text ?? "").allSatisfy(\.isWhitespace) }), shown.count == 1,
            let child = shown.first, !child.isText, !child.tag.hasPrefix("nn-") else { return nil }
        return child
    }

    /// The slot `el` is the lent child of (document.activeElement after focus went back to a server trigger). Only a server
    /// element (a negative id): an island's own element shown there (a client component the server children render, as
    /// shadcn's PopoverContent inside Popover's) is what JS knows, so it is its own answer (ui-sdk-real-core).
    static func slot(showing el: NNElement) -> NNElement? {
        guard el.id < 0, let slot = el.parent?.parent, slot.tag == "nn-slot", lentChild(slot) === el else { return nil }
        return slot
    }

    /// The child takes its own values back (its slot shows another holder or is gone; the holder may be shown again).
    private func giveBack(_ loan: Loan) {
        guard let document, let child = loan.child, !loan.saved.isEmpty else { return }
        document.setProps(child, loan.saved)
    }

    /// Before JS removes a subtree: its holders go to the parking element instead of being freed.
    private func rescueSlots(in el: NNElement) {
        guard el.id > 0, let document, let parking else { return }
        if el.tag == "nn-slot" {
            if let loan = loans.removeValue(forKey: ObjectIdentifier(el)), loan.slot === el { giveBack(loan) }
            el.children.filter { $0.id < 0 }.forEach { document.append($0, to: parking) }
        }
        el.children.forEach(rescueSlots)
    }

    /// An op's props: an ordered map from an islands commit (`foundationValue(ordered:)`), or a dictionary. `nullAsNil`:
    /// a setProps change, where null removes the prop.
    private static func props(_ value: Any) -> NNObject {
        if let o = value as? NNOrderedMap<Any> { return o.mapValues(NNValue.init(foundation:)) }
        return NNObject((value as? [String: Any] ?? [:]).mapValues(NNValue.init(foundation:)))
    }

    private static func props(_ value: Any, nullAsNil: Bool) -> [String: NNValue?] {
        let o = value as? NNOrderedMap<Any> ?? NNOrderedMap(value as? [String: Any] ?? [:])
        var out = [String: NNValue?](minimumCapacity: o.count)
        for (k, v) in o { out[k] = v is NSNull ? .some(nil) : NNValue(foundation: v) }
        return out
    }

    // MARK: - Tree queries

    /// Islands inside other islands' server children are mounted by their parent (portals); overrides hide theirs.
    static func isTopLevel(_ el: NNElement) -> Bool {
        el.parent?.closest { $0.tag == "nn-island" || $0.tag == "nn-override" } == nil
    }

    /// The outermost `nn-island` elements under `root`.
    static func islands(in root: NNElement) -> [NNElement] {
        root.children.flatMap { c -> [NNElement] in
            c.tag == "nn-island" ? [c] : c.tag == "nn-override" ? [] : islands(in: c)
        }
    }

    /// The registry key JS resolves (`[project]/app/x.tsx`), or the raw Flight id.
    static func moduleRef(_ el: NNElement) -> String {
        el.island.map { $0.client.modulePath ?? $0.client.id } ?? ""
    }

    /// What a re-render pairs islands by, in document order: module, export, and the keys on the island and the server elements
    /// around it (`keys(around:)`). By the module alone a `<Call>` inserted before a `<Counter>` of the same file took the
    /// Counter's island, and JS went on rendering the Counter with the Call's props; without the keys around it a client
    /// component in a keyed `<li>` took another row's state. Not all of React's rule:
    /// unkeyed positions and a keyed Fragment's key do not count (docs/LIMITS.md). Android: componentRef (lockstep).
    static func componentRef(_ el: NNElement) -> String {
        moduleRef(el) + "#" + (el.island?.client.exportName ?? "default") + keys(around: el)
    }

    /// The payload's React keys of `el` and the elements around it, innermost first, up to the root, or for an island nested in
    /// another's server children up to their holder (`nn-slot`).
    private static func keys(around el: NNElement) -> String {
        var keys = "", at: NNElement? = el
        while let e = at, e.tag != "nn-slot" {
            if let key = e.key { keys += "\u{0}" + key }
            at = e.parent
        }
        return keys
    }
}

extension NNValue {
    /// From JSONSerialization output, or an islands commit's (`FlightJSONReader.foundationValue(ordered:)`: JS props in
    /// the op stream, objects in JS's order).
    init(foundation value: Any) {
        switch value {
        case let n as NSNumber: self = CFGetTypeID(n) == CFBooleanGetTypeID() ? .bool(n.boolValue) : .number(n.doubleValue)
        case let s as String: self = .string(s)
        case let a as [Any]: self = .array(a.map(NNValue.init(foundation:)))
        case let o as NNOrderedMap<Any>: self = .object(o.mapValues(NNValue.init(foundation:)))
        case let o as [String: Any]: self = .object(NNObject(o.mapValues(NNValue.init(foundation:))))
        default: self = .null
        }
    }
}

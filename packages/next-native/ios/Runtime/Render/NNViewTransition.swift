// View transitions (React 19.3's <ViewTransition>, CSS View Transitions 1/2 as Chrome runs them
// , SPEC §10.4). The twin of android/…/render/NNViewTransition.kt.
//
// A commit that animates (a navigation's segment swap, a streamed reveal, an island's transition) runs in two steps:
//   begin  before the document changes: React's rules name the boundaries that animate (`<nn-vt>` elements from
//          Flight, React-named island elements `$nnVTName`; enter / exit / share / update with the props' classes for
//          the transition's types), plus the elements the CSS names (`view-transition-name`) once one does. The old
//          state of each named element is kept: a leaving page's own views (they leave the document anyway: no
//          picture is taken), else a picture of the element without the named elements inside it (as Chrome's).
//   run    after the commit is laid out: the new state's names, paired with the old ones by name, become an overlay
//          above the screen: a small native document of the overlay's pseudo-elements (nn-vt-root > nn-vt-group >
//          nn-vt-pair > nn-vt-old + nn-vt-new; compiler selectors.ts VT_TAGS) styled by the app's own style table with
//          Chrome's UA rules (ua.ts UA_VT_CSS), so the app's ::view-transition-* rules, @keyframes, var()s and
//          @media (prefers-reduced-motion) run on the existing CSS animation engine; no JavaScript per frame. The new
//          state stays live: its element's own views are lent to the overlay (animations inside keep running) and go
//          back when the transition ends.
// Nothing named → nil from `begin`: the navigation keeps its native animation (a push slide, a switch in place).

import UIKit

@MainActor
final class NNViewTransition {
    /// The transition types of the next navigation (an island's Link `transitionTypes`, `router.push(href, {transitionTypes})`).
    static var pendingTypes: [String]?
    /// `-NNViewTransitions NO`: never (measurements, the zero-cost A/B).
    static let isEnabled = UserDefaults.standard.object(forKey: "NNViewTransitions") as? Bool ?? true
    /// Going back plays the reverse view transition (`-NNVTBack YES`). Off by default: Chrome with Next plays none on a
    /// history back (React commits a popstate's update synchronously, and a synchronous commit starts no view transition;
    ///), so back keeps the native pop (and its interactive swipe).
    static let animatesBack = UserDefaults.standard.bool(forKey: "NNVTBack")
    /// `-NNVTTrace YES`: logs every frame's overlay geometry (`NNVT t=… name … group x y w h old o new o`), for the
    /// frame-sampled comparison with Chrome.
    #if NN_STRIP_DIAGNOSTICS
    static var trace: Bool { false } // plain release builds (build-direct.sh)
    #else
    static let trace = UserDefaults.standard.bool(forKey: "NNVTTrace")
    #endif
    /// The running one: a new transition finishes it first (Chrome skips a running transition when another starts).
    private(set) static var running: NNViewTransition?

    private struct Capture {
        let element: NNElement
        var name: String
        var classes: [String]
        var frame: CGRect
        /// The old state's view: the element's own (`own`, a leaving page's) or a picture.
        var view: UIView?
        var own = false
        let order: Int
    }

    let types: [String]
    private weak var document: NNDocument?
    private weak var host: UIView?
    /// Names React gives the boundaries without one (per boundary element: an update pairs with itself).
    private var autoNames: [ObjectIdentifier: String] = [:]
    private static var autoCounter = 0
    /// The names of deleted boundaries that paired with an inserted one (React's `paired`).
    private var paired: Set<String> = []
    /// The persisting boundaries animated as updates (in both states).
    private var updates: [NNElement] = []
    private var old: [Capture] = []
    private var overlay: NNVTOverlayView?
    private var lent: [(view: UIView, superview: UIView?, index: Int)] = []
    private var endTimer: Timer?
    private var traceLink: CADisplayLink?
    private var started: CFTimeInterval = 0
    private var groups: [(name: String, group: NNElement, pair: NNElement, old: NNElement?, new: NNElement?)] = []
    /// An in-place render (`beginReplace`): which boundaries it deletes and inserts (the others persist).
    private var deleted: ((NNElement) -> Bool)?
    private var inserted: ((NNElement) -> Bool)?
    private var insertedIds: Set<String>?
    /// An in-place commit (an island's transition, a streamed render), not a navigation's swap.
    private var inPlace = false

    private init(document: NNDocument, host: UIView, types: [String]) {
        self.document = document
        self.host = host
        self.types = types
    }

    // MARK: - React's naming rules (react-dom-client: commitExitViewTransitions, commitEnterViewTransitions, …)

    /// `getClassNameByType`: a class (or `none`) for the active types, else the value as given.
    private func byType(_ value: NNValue?) -> String? {
        switch value {
        case .string(let s)?: return s
        case .object(let map)?:
            var name: String?
            for t in types {
                guard let m = map[t]?.string else { continue }
                if m == "none" { return "none" }
                name = name.map { "\($0) \(m)" } ?? m
            }
            return name ?? map["default"]?.string
        default: return nil
        }
    }

    /// `getViewTransitionClassName`: "none" (no animation), nil (auto: Chrome's default), or the classes.
    private func className(_ boundary: NNElement, _ event: String) -> String? { className(boundary.props, event) }

    private func className(_ props: NNObject, _ event: String) -> String? {
        let d = byType(props["default"]), e = byType(props[event])
        if e == nil { return d == "auto" ? nil : d }
        return e == "auto" ? nil : e
    }

    private static func explicitName(_ boundary: NNElement) -> String? {
        guard let n = boundary.props["name"]?.string, n != "auto" else { return nil }
        return n
    }

    private func name(of boundary: NNElement) -> String {
        if let n = Self.explicitName(boundary) { return n }
        let id = ObjectIdentifier(boundary)
        if let n = autoNames[id] { return n }
        Self.autoCounter += 1
        let n = "-nn-vt-auto-\(Self.autoCounter)"
        autoNames[id] = n
        return n
    }

    /// The host instances of a boundary: its nearest elements (through `nn-*` wrappers and, unless `stopAtNested`,
    /// nested boundaries), as `applyViewTransitionToHostInstances`.
    private static func hosts(_ el: NNElement, stopAtNested: Bool = false, into out: inout [NNElement]) {
        for c in el.children where !c.isText {
            if c.tag == "nn-vt" { if !stopAtNested { hosts(c, into: &out) } }
            else if NNElement.wrapperTags.contains(c.tag) { hosts(c, stopAtNested: stopAtNested, into: &out) }
            else { out.append(c) }
        }
    }

    private static func boundaries(in el: NNElement, nested: Bool, _ visit: (NNElement) -> Void) {
        for c in el.children where !c.isText {
            if c.tag == "nn-vt" { visit(c); if nested { boundaries(in: c, nested: true, visit) } }
            else { boundaries(in: c, nested: nested, visit) }
        }
    }

    /// The named boundaries inside `el`, nested ones too (React's `appearingViewTransitions` of an insertion).
    private static func namedBoundaries(in el: NNElement) -> Set<String> {
        var out: Set<String> = []
        boundaries(in: el, nested: true) { if let n = explicitName($0) { out.insert(n) } }
        return out
    }

    /// The named boundaries in payload nodes (a navigation's incoming content, before it renders).
    private static func namedBoundaries(in nodes: [NNNode], into out: inout Set<String>, active: inout Bool,
                                        _ classOf: (NNObject, String) -> String?) {
        for node in nodes {
            switch node {
            case let .element(tag, _, props, children):
                if tag == "nn-vt" {
                    if let n = props["name"]?.string, n != "auto" { out.insert(n) }
                    if classOf(props, "enter") != "none" || classOf(props, "share") != "none" { active = true }
                }
                namedBoundaries(in: children, into: &out, active: &active, classOf)
            case let .client(_, _, _, children): namedBoundaries(in: children, into: &out, active: &active, classOf)
            case let .suspense(fallback, children): // the branch the renderer shows
                namedBoundaries(in: NNTreeRenderer.isComplete(children) ? children : fallback, into: &out, active: &active, classOf)
            default: break
            }
        }
    }

    /// Names the hosts of `boundary` (`name`, `name_1`, … as React suffixes them).
    private func apply(_ boundary: NNElement, _ name: String, _ cls: String?, stopAtNested: Bool = false,
                       into names: inout [(NNElement, String, [String])]) -> Bool {
        var hs: [NNElement] = []
        Self.hosts(boundary, stopAtNested: stopAtNested, into: &hs)
        let classes = cls.map { $0.split(separator: " ").map(String.init) } ?? []
        for (i, h) in hs.enumerated() { names.append((h, i == 0 ? name : "\(name)_\(i)", classes)) }
        return !hs.isEmpty
    }

    /// Whether the walk for exits and enters goes into `el`. A navigation's deleted or inserted page: only through our
    /// wrappers, so only the boundaries at the root of the page's content exit or enter (as Chrome does with Next: its
    /// router's commit finds the boundary at the root of the segment it deletes or inserts, not those nested in the
    /// page's markup); the named ones anywhere in it pair. An in-place render
    /// (`beginReplace`): anywhere, its deleted and inserted boundaries are the roots of what changed (a Suspense reveal).
    private func descends(_ el: NNElement) -> Bool {
        deleted != nil || NNElement.wrapperTags.contains(el.tag)
    }

    /// The deletion side: the outermost boundaries in `deleted` exit, or share with an inserted one of their name; the
    /// named ones nested in them pair too (`commitDeletedPairViewTransitions`).
    private func exits(_ el: NNElement, appearing: Set<String>, into names: inout [(NNElement, String, [String])]) {
        for c in el.children where !c.isText {
            guard c.tag == "nn-vt", deleted?(c) ?? true else { if descends(c) { exits(c, appearing: appearing, into: &names) }; continue }
            let n = name(of: c)
            let pair = Self.explicitName(c) != nil && appearing.contains(n) && !paired.contains(n)
            let cls = className(c, pair ? "share" : "exit")
            if cls != "none", apply(c, n, cls, into: &names), pair { paired.insert(n) }
            deletedPairs(c, appearing: appearing, into: &names)
        }
    }

    private func deletedPairs(_ el: NNElement, appearing: Set<String>, into names: inout [(NNElement, String, [String])]) {
        Self.boundaries(in: el, nested: true) { b in
            guard let n = Self.explicitName(b), appearing.contains(n), !paired.contains(n), deleted?(b) ?? true else { return }
            let cls = className(b, "share")
            if cls != "none", apply(b, n, cls, into: &names) { paired.insert(n) }
        }
    }

    /// The insertion side: the outermost boundaries in `inserted` enter, or share when their name paired; named ones
    /// nested in them that paired share (`commitAppearingPairViewTransitions`).
    private func enters(_ el: NNElement, into names: inout [(NNElement, String, [String])]) {
        for c in el.children where !c.isText {
            guard c.tag == "nn-vt", inserted?(c) ?? true else { if descends(c) { enters(c, into: &names) }; continue }
            let n = name(of: c)
            let isPaired = Self.explicitName(c) != nil && paired.contains(n)
            let cls = className(c, isPaired ? "share" : "enter")
            if cls != "none" { _ = apply(c, n, cls, into: &names) }
            Self.boundaries(in: c, nested: true) { b in
                guard let bn = Self.explicitName(b), paired.contains(bn) else { return }
                let bc = className(b, "share")
                if bc != "none" { _ = apply(b, bn, bc, into: &names) }
            }
        }
    }

    /// The boundaries around `el` (persisting: a layout's) whose content the commit changes: updates.
    private static func ancestors(of el: NNElement?) -> [NNElement] {
        var out: [NNElement] = []
        var p = el?.parent
        while let e = p { if e.tag == "nn-vt" { out.append(e) }; p = e.parent }
        return out
    }

    private func updateNames(into names: inout [(NNElement, String, [String])]) {
        for b in updates { _ = apply(b, name(of: b), className(b, "update"), stopAtNested: true, into: &names) }
    }

    /// Elements the CSS names (`view-transition-name`), or an island's React names (`$nnVTName`, its own boundaries).
    private static func styled(_ root: NNElement?, into out: inout [(NNElement, String, [String])]) {
        guard let root else { return }
        var stack = [root]
        while let el = stack.popLast() {
            if el.isText { continue }
            if let n = el.props["$nnVTName"]?.string {
                out.append((el, n, el.props["$nnVTClass"]?.string.map { $0.split(separator: " ").map(String.init) } ?? []))
            } else if let s = el.style, let n = s[.viewTransitionName].keyword, n != "none", n != "auto", n != "match-element" {
                let c = s[.viewTransitionClass].keyword ?? "none"
                out.append((el, n, c == "none" ? [] : c.split(separator: " ").map(String.init)))
            }
            stack.append(contentsOf: el.children.reversed())
        }
    }

    // MARK: - Islands' boundaries in a navigation

    /// The named `<ViewTransition>`s of the islands inside `root` (their React trees, `__nnViewTransitionBoundaries`):
    /// name, props (share, default) and host elements. Asked only when `root` has islands.
    private static func islandBoundaries(in root: NNElement?, document: NNDocument) -> [(name: String, props: NNObject, hosts: [NNElement])] {
        guard let root, hasIslands(root) else { return [] }
        func value(_ v: Any?) -> NNValue? {
            switch v {
            case let s as String: return .string(s)
            case let o as [String: Any]: return .object(NNObject(uniqueKeysWithValues: o.compactMap { k, v in value(v).map { (k, $0) } }))
            default: return nil
            }
        }
        return NNIslandsRuntime.shared.viewTransitionBoundaries().compactMap { b in
            guard let name = b["name"] as? String else { return nil }
            let hosts = ((b["ids"] as? [Any]) ?? []).compactMap { ($0 as? NSNumber).flatMap { document.element($0.intValue) } }
                .filter { h in h.closest { $0 === root } != nil }
            guard !hosts.isEmpty else { return nil }
            var props: NNObject = [:]
            if let s = value(b["share"]) { props["share"] = s }
            if let d = value(b["default"]) { props["default"] = d }
            return (name, props, hosts)
        }
    }

    private static func hasIslands(_ el: NNElement) -> Bool {
        el.tag == "nn-island" || el.children.contains { !$0.isText && hasIslands($0) }
    }

    /// Names an island boundary's hosts (`name`, `name_1`…).
    private static func append(_ b: (name: String, props: NNObject, hosts: [NNElement]), _ cls: String?, into names: inout [(NNElement, String, [String])]) {
        let classes = cls.map { $0.split(separator: " ").map(String.init) } ?? []
        for (i, h) in b.hosts.enumerated() { names.append((h, i == 0 ? b.name : "\(b.name)_\(i)", classes)) }
    }

    // MARK: - Begin

    /// Before a navigation changes the document: `leaving` goes (its own views become the old pictures), `incoming`
    /// (the payload's content for the segment) or `entering` (parked content coming back) comes. Nil when no boundary
    /// animates.
    static func begin(document: NNDocument, host: UIView, leaving: NNElement?, incoming: [NNNode]?, entering: NNElement?,
                      types: [String]) -> NNViewTransition? {
        guard isEnabled, FlightTreeBuilder.viewTransitionsSeen else { return nil }
        let vt = NNViewTransition(document: document, host: host, types: types)
        var appearing: Set<String> = []
        var incomingActive = false
        if let incoming {
            namedBoundaries(in: incoming, into: &appearing, active: &incomingActive) { props, event in
                vt.className(props, event)
            }
        } else if let entering {
            appearing = namedBoundaries(in: entering).union(islandBoundaries(in: entering, document: document).map(\.name))
            boundaries(in: entering, nested: false) { b in
                if vt.className(b, "enter") != "none" || vt.className(b, "share") != "none" { incomingActive = true }
            }
        }
        var names: [(NNElement, String, [String])] = []
        if let leaving {
            vt.exits(leaving, appearing: appearing, into: &names)
            vt.deletedPairs(leaving, appearing: appearing, into: &names) // the named ones anywhere in it
            for b in islandBoundaries(in: leaving, document: document) where appearing.contains(b.name) && !vt.paired.contains(b.name) {
                let cls = vt.className(b.props, "share")
                if cls != "none" { append(b, cls, into: &names); vt.paired.insert(b.name) }
            }
        }
        vt.updates = ancestors(of: leaving).filter { vt.className($0, "update") != "none" }
        vt.updateNames(into: &names)
        guard !names.isEmpty || incomingActive else { return nil }
        vt.capture(names, leaving: leaving)
        return vt
    }

    /// Before a render that replaces a segment's content in place (a streamed payload, a refresh): React keeps the
    /// boundaries both trees have (the same place among the boundaries, key, name and props) and deletes / inserts the
    /// others, so a Suspense reveal's fallback boundary exits and its content's enters.
    static func beginReplace(document: NNDocument, host: UIView, current: NNElement?, incoming: [NNNode]?) -> NNViewTransition? {
        guard isEnabled, FlightTreeBuilder.viewTransitionsSeen, let current, let incoming, host.window != nil else { return nil }
        var oldIds: [ObjectIdentifier: String] = [:]
        identities(current, parent: "", counts: [:]) { el, id in oldIds[ObjectIdentifier(el)] = id }
        var newIds: [String: NNObject] = [:]
        var newOrder: [String] = []
        identities(incoming, parent: "") { props, id in newIds[id] = props; newOrder.append(id) }
        let kept = Set(oldIds.values).intersection(newIds.keys)
        guard Set(oldIds.values) != kept || Set(newIds.keys) != kept else { return nil }
        let vt = NNViewTransition(document: document, host: host, types: [])
        vt.deleted = { oldIds[ObjectIdentifier($0)].map { !kept.contains($0) } ?? true }
        let insertedIds = Set(newIds.keys).subtracting(kept)
        var appearing: Set<String> = [], active = false
        for id in newOrder where insertedIds.contains(id) {
            guard let props = newIds[id] else { continue }
            if let n = props["name"]?.string, n != "auto" { appearing.insert(n) }
            if vt.className(props, "enter") != "none" || vt.className(props, "share") != "none" { active = true }
        }
        var names: [(NNElement, String, [String])] = []
        vt.exits(current, appearing: appearing, into: &names)
        vt.deletedPairs(current, appearing: appearing, into: &names)
        guard !names.isEmpty || active else { return nil }
        vt.insertedIds = insertedIds
        vt.inPlace = true
        vt.capture(names, leaving: current)
        return vt
    }

    /// A boundary's identity among the boundaries of a tree: its ancestors' identities, then its key, else its name,
    /// else its props with its rank among siblings that have the same ones.
    private static func identity(_ props: NNObject) -> String {
        if let k = props["key"]?.string { return "k:" + k }
        if let n = props["name"]?.string, n != "auto" { return "n:" + n }
        return "p:" + String(describing: props)
    }

    @discardableResult
    private static func identities(_ el: NNElement, parent: String, counts: [String: Int], _ visit: (NNElement, String) -> Void) -> [String: Int] {
        var counts = counts
        for c in el.children where !c.isText {
            if c.tag == "nn-vt" {
                let sig = parent + "/" + identity(c.props)
                let n = counts[sig, default: 0]
                counts[sig] = n + 1
                visit(c, sig + "#\(n)")
                identities(c, parent: sig + "#\(n)", counts: [:], visit)
            } else {
                counts = identities(c, parent: parent, counts: counts, visit)
            }
        }
        return counts
    }

    private static func identities(_ nodes: [NNNode], parent: String, _ visit: (NNObject, String) -> Void) {
        var counts: [String: Int] = [:]
        func walk(_ nodes: [NNNode], _ parent: String) {
            for node in nodes {
                switch node {
                case let .element(tag, _, props, children):
                    if tag == "nn-vt" {
                        let sig = parent + "/" + identity(props)
                        let n = counts[sig, default: 0]
                        counts[sig] = n + 1
                        visit(props, sig + "#\(n)")
                        let saved = counts
                        counts = [:]
                        walk(children, sig + "#\(n)")
                        counts = saved
                    } else {
                        walk(children, parent)
                    }
                case let .client(_, _, _, children): walk(children, parent)
                case let .suspense(fallback, children): walk(NNTreeRenderer.isComplete(children) ? children : fallback, parent)
                default: break
                }
            }
        }
        walk(nodes, parent)
    }

    /// Before an island's commit (op 9, phase 1): React named the old state's elements already.
    static func beginIsland(document: NNDocument, host: UIView, types: [String]) -> NNViewTransition? {
        guard isEnabled else { return nil }
        let vt = NNViewTransition(document: document, host: host, types: types)
        vt.inPlace = true
        vt.capture([], leaving: nil)
        return vt
    }

    /// Keeps the old state: the names given, then what the CSS and islands name in the document.
    private func capture(_ named: [(NNElement, String, [String])], leaving: NNElement?) {
        Self.running?.finish()
        guard let document, let host else { return }
        var all = named
        Self.styled(document.root, into: &all)
        var seen: Set<String> = []
        for (i, (el, name, classes)) in all.enumerated() where !seen.contains(name) {
            guard let view = el.boxView, view.window != nil else { continue }
            let frame = view.convert(view.bounds, to: host)
            guard frame.width > 0 || frame.height > 0 else { continue }
            seen.insert(name)
            let own = leaving.map { l in el.closest { $0 === l } != nil } ?? false
            old.append(Capture(element: el, name: name, classes: classes, frame: frame, view: own ? view : nil, own: own, order: i))
        }
        // pictures of what stays (an update, a layout's named header, an island's element), without the named elements
        // inside them (each is a group of its own, as in Chrome)
        let views = old.compactMap { $0.element.boxView }
        for i in old.indices where !old[i].own {
            guard let view = old[i].element.boxView else { continue }
            let inner = views.filter { $0 !== view && $0.isDescendant(of: view) && !$0.isHidden }
            inner.forEach { $0.isHidden = true }
            old[i].view = Self.picture(of: view)
            inner.forEach { $0.isHidden = false }
        }
    }

    private static func picture(of view: UIView) -> UIView {
        let format = UIGraphicsImageRendererFormat.preferred()
        format.opaque = false
        let image = UIGraphicsImageRenderer(bounds: view.bounds, format: format).image { view.layer.render(in: $0.cgContext) }
        let picture = UIImageView(image: image)
        picture.frame = view.frame
        return picture
    }

    // MARK: - Run

    /// After the commit (the document changed): names the new state (`entering`: the content that came, nil for an
    /// island's commit) and animates.
    func run(entering: NNElement?) {
        guard let document, let host else { return }
        document.flush()
        var names: [(NNElement, String, [String])] = []
        if let insertedIds, let entering {
            var ids: [ObjectIdentifier: String] = [:]
            Self.identities(entering, parent: "", counts: [:]) { ids[ObjectIdentifier($0)] = $1 }
            inserted = { ids[ObjectIdentifier($0)].map(insertedIds.contains) ?? true }
        }
        if let entering {
            enters(entering, into: &names)
            Self.boundaries(in: entering, nested: true) { b in // the named ones anywhere in it that paired
                guard let bn = Self.explicitName(b), paired.contains(bn), inserted?(b) ?? true else { return }
                let bc = className(b, "share")
                if bc != "none" { _ = apply(b, bn, bc, into: &names) }
            }
            if insertedIds == nil { // islands mounted in what came (a parked page coming back)
                for b in Self.islandBoundaries(in: entering, document: document) where paired.contains(b.name) {
                    let cls = className(b.props, "share")
                    if cls != "none" { Self.append(b, cls, into: &names) }
                }
            }
        }
        updateNames(into: &names)
        Self.styled(document.root, into: &names)
        var new: [String: (NNElement, [String], CGRect)] = [:]
        var order: [String] = []
        for (el, name, classes) in names where new[name] == nil {
            guard let view = el.boxView, view.window != nil else { continue }
            let frame = view.convert(view.bounds, to: host)
            guard frame.width > 0 || frame.height > 0 else { continue }
            new[name] = (el, classes, frame)
            order.append(name)
        }
        // groups in the old state's order, then the names only the new state has (Chrome: paint order)
        let viewport = host.bounds
        var list: [(String, Capture?, (NNElement, [String], CGRect)?)] = []
        for o in old.sorted(by: { $0.order < $1.order }) { list.append((o.name, o, new[o.name])) }
        for n in order where !old.contains(where: { $0.name == n }) { list.append((n, nil, new[n])) }
        // each side only where it is in the viewport: a name whose new place is off screen fades out where it was (an
        // old-only group), one whose old place was off screen fades in, as Chrome 157 (tpcr-motion-scroll MOTION-8; Android:
        // NNViewTransition.kt shots(viewport = true) per side)
        list = list.compactMap { name, o, n in
            let o = (o?.frame).map(viewport.intersects) == true ? o : nil, n = (n?.2).map(viewport.intersects) == true ? n : nil
            return o == nil && n == nil ? nil : (name, o, n)
        }
        // an in-place commit's old-only name on an element that is still there: React named it, then cancelled it (an
        // update that did not change); Chrome hides that group (opacity 0), so it is no group here
        if inPlace, let root = document.root {
            list = list.filter { _, o, n in n != nil || o.map { c in c.element.closest { $0 === root } == nil } ?? true }
        }
        guard !list.isEmpty else { return finish() }
        Self.running = self
        if Self.trace { NSLog("NNVT start types %@ groups %@", types.joined(separator: " "), list.map(\.0).joined(separator: " ")) }
        build(list, in: host, styles: document)
    }

    private func build(_ list: [(String, Capture?, (NNElement, [String], CGRect)?)], in host: UIView, styles page: NNDocument) {
        var env = page.env
        env.width = Double(host.bounds.width)
        env.height = Double(host.bounds.height)
        env.safeArea = [0, 0, 0, 0]
        let doc = NNDocument(styles: page.styles, fonts: page.fonts, env: env)
        let overlay = NNVTOverlayView(frame: host.bounds, document: doc)
        self.overlay = overlay
        let root = doc.createElement("nn-vt-doc")
        root.nativeVars = page.root?.style?.inheritedVars.dictionary ?? [:] // the root's custom properties, as pseudo-elements inherit them
        doc.setRoot(root)
        let vroot = doc.createElement("nn-vt-root")
        doc.append(vroot, to: root)
        overlay.root = vroot
        func px(_ v: CGFloat) -> String { "\(Double(v))px" }
        for (name, o, n) in list {
            let classes = ["-nn-vtn-\(name)"] + (n?.1 ?? o?.classes ?? []).map { "-nn-vtc-\($0)" }
                + (o != nil && n != nil ? ["-nn-vt-both"] : [])
                + (o != nil && n != nil && o!.frame.size != n!.2.size ? ["-nn-vt-resize"] : [])
            let props: NNObject = ["className": .string(classes.joined(separator: " "))]
            let group = doc.createElement("nn-vt-group", props: props)
            let to = n?.2 ?? o!.frame, from = o?.frame ?? to
            group.nativeVars = ["--nn-vt-w": px(to.width), "--nn-vt-h": px(to.height), "--nn-vt-t": "translate(\(px(to.minX)), \(px(to.minY)))",
                                "--nn-vt-w0": px(from.width), "--nn-vt-h0": px(from.height), "--nn-vt-t0": "translate(\(px(from.minX)), \(px(from.minY)))"]
            let pair = doc.createElement("nn-vt-pair", props: props)
            doc.append(group, to: vroot)
            doc.append(pair, to: group)
            var oldEl: NNElement?, newEl: NNElement?
            if let o, let view = o.view {
                let el = doc.createElement("nn-vt-old", props: props)
                doc.append(el, to: pair)
                doc.setHostedView(NNVTImageView(content: view, size: o.frame.size, lend: lend), for: el)
                oldEl = el
            }
            if let n, let view = n.0.boxView {
                let el = doc.createElement("nn-vt-new", props: props)
                doc.append(el, to: pair)
                doc.setHostedView(NNVTImageView(content: view, size: n.2.size, lend: lend), for: el)
                newEl = el
            }
            groups.append((name, group, pair, oldEl, newEl))
        }
        host.addSubview(overlay)
        doc.view.frame = overlay.bounds
        doc.flush()
        CATransaction.flush() // Core Animation's animations begin now, with the clock below
        started = CACurrentMediaTime()
        // the groups' size animations (laid out per frame) start in this frame, as Core Animation's start at its commit
        // (Chrome's transition has one start time): not at the display link's first tick, which a busy first frame delays
        doc.layoutAnimations.apply(now: started, stamp: true)
        let end = groups.flatMap { [$0.group, $0.pair, $0.old, $0.new].compactMap { $0 } }
            .map { Self.animationEnd($0.style, table: page.styles) }.max() ?? 0
        endTimer = Timer.scheduledTimer(withTimeInterval: max(end, 0) + 1.0 / 60, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.finish() }
        }
        #if !NN_STRIP_DIAGNOSTICS
        if Self.trace {
            let link = CADisplayLink(target: NNVTTraceTarget(self), selector: #selector(NNVTTraceTarget.tick))
            link.add(to: .main, forMode: .common)
            traceLink = link
        }
        #endif
    }

    /// Lends a view to the overlay: it comes back where it was when the transition ends.
    private func lend(_ view: UIView) {
        lent.append((view, view.superview, view.superview?.subviews.firstIndex(of: view) ?? 0))
    }

    /// When every animation of the overlay's elements has ended (delay + duration × iterations; infinite ones count
    /// one iteration, a running transition must end).
    private static func animationEnd(_ s: NNComputedStyle?, table: NNStyleTable) -> CFTimeInterval {
        guard let s, let names = s[.animationName].list, !names.isEmpty else { return 0 }
        let durations = s[.animationDuration].list ?? [], delays = s[.animationDelay].list ?? [], counts = s[.animationIterationCount].list ?? []
        var end: Double = 0
        for (i, n) in names.enumerated() {
            guard let k = n.keyword, k != "none", table.keyframes[k] != nil else { continue }
            let d = durations.isEmpty ? 0 : durations[i % durations.count].number ?? 0
            let delay = delays.isEmpty ? 0 : delays[i % delays.count].number ?? 0
            let c = counts.isEmpty ? 1 : counts[i % counts.count].number ?? 1
            end = max(end, delay + d * (c.isFinite ? c : 1))
        }
        return end
    }

    /// Ends the transition: the overlay goes, lent views go back.
    func finish() {
        endTimer?.invalidate()
        endTimer = nil
        traceLink?.invalidate()
        traceLink = nil
        for (view, superview, index) in lent.reversed() {
            guard let superview else { view.removeFromSuperview(); continue }
            if view.superview !== superview { superview.insertSubview(view, at: min(index, superview.subviews.count)) }
        }
        lent = []
        overlay?.removeFromSuperview()
        overlay = nil
        groups = []
        if Self.running === self { Self.running = nil }
        if Self.trace { NSLog("NNVT end") }
    }

    #if !NN_STRIP_DIAGNOSTICS
    fileprivate func traceFrame() {
        guard let doc = overlay?.document else { return }
        let t = CACurrentMediaTime() - started
        for g in groups {
            guard let gv = g.group.boxView else { continue }
            let p = gv.layer.presentation() ?? gv.layer
            let f = p.frame
            let o = (g.old?.boxView?.layer.presentation()?.opacity).map { String(format: "%.3f", $0) } ?? "-"
            let n = (g.new?.boxView?.layer.presentation()?.opacity).map { String(format: "%.3f", $0) } ?? "-"
            NSLog("NNVT t=%.4f %@ group %.1f %.1f %.1f %.1f old %@ new %@", t, g.name, f.minX, f.minY, f.width, f.height, o, n)
        }
        _ = doc
    }
    #endif
}

/// The overlay's view (Chrome's `::view-transition`): above the screen, it takes the touches unless the app's CSS says
/// `::view-transition { pointer-events: none }` (the guide's recipe): then they reach the page, whose named elements
/// are in the overlay meanwhile (hit testing skips them, as in Chrome).
final class NNVTOverlayView: UIView {
    let document: NNDocument
    var root: NNElement?

    init(frame: CGRect, document: NNDocument) {
        self.document = document
        super.init(frame: frame)
        addSubview(document.view)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
    }

    required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard bounds.contains(point) else { return nil }
        return root?.style?[.pointerEvents].keyword == "none" ? nil : self
    }
}

/// `::view-transition-old` / `-new`: a replaced element whose natural size is the captured element's border box
/// (`width: 100%; height: auto` keeps its aspect), its content scaled to fit, as Chrome draws the snapshot.
final class NNVTImageView: UIView {
    private let natural: CGSize
    private let content = UIView()

    init(content view: UIView, size: CGSize, lend: (UIView) -> Void) {
        natural = size
        super.init(frame: CGRect(origin: .zero, size: size))
        isUserInteractionEnabled = false
        content.bounds = CGRect(origin: view.frame.origin, size: size)
        addSubview(content)
        lend(view)
        content.addSubview(view)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let w = size.width.isFinite && size.width > 0 ? size.width : natural.width
        return CGSize(width: w, height: natural.width > 0 ? w * natural.height / natural.width : natural.height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let s = natural.width > 0 ? bounds.width / natural.width : 1
        content.transform = CGAffineTransform(scaleX: s, y: s)
        content.center = CGPoint(x: bounds.midX, y: bounds.midY)
    }
}

#if !NN_STRIP_DIAGNOSTICS
private final class NNVTTraceTarget: NSObject {
    weak var transition: NNViewTransition?
    init(_ t: NNViewTransition) { transition = t }
    @objc func tick() { MainActor.assumeIsolated { transition?.traceFrame() } }
}
#endif

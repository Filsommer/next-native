#if DEBUG
// The dev inspector (SPEC §13), device side: one record per element (tag, attributes, box model, matched rules in
// cascade order with overridden declarations, computed values, native decisions, owner chain with source locations)
// for the in-app panel (NNInspectorView), agents (`inspect` over the automation channel, MCP) and Chrome DevTools (the
// companion translates `dom`/`inspect`/`highlight` to the DevTools protocol). Dev builds only; nothing here runs
// unless something inspects.

import UIKit

@MainActor
enum NNInspector {
    // MARK: - Addressing

    /// Chrome DevTools node id of an element: its document id (JS ids positive, native ids negative) as a positive
    /// integer; 1 is the document.
    static func nodeId(_ el: NNElement) -> Int { el.id > 0 ? el.id * 2 : -el.id * 2 + 1 }

    static func element(nodeId: Int, in document: NNDocument) -> NNElement? {
        guard nodeId > 1 else { return nil }
        return document.element(nodeId % 2 == 0 ? nodeId / 2 : -(nodeId - 1) / 2)
    }

    /// The automation tree's id (`n<index>` in document order, NNAutomation).
    static func automationId(_ el: NNElement, in document: NNDocument) -> String? {
        var index = 0
        func walk(_ e: NNElement) -> Bool {
            guard !e.isText else { return false }
            if e === el { return true }
            index += 1
            return e.flowChildren.contains(where: walk) // as the automation tree numbers them (::before / ::after too)
        }
        guard let root = document.root, walk(root) else { return nil }
        return "n\(index)"
    }

    /// The overlay or modal route presented over the screen (a UIKit sheet, popover or full-screen modal) that takes
    /// a finger at `point` (window coordinates): `outside` when the point is on UIKit's chrome around its content (a
    /// sheet's dimming view, outside a popover), which a tap dismisses. Nil when nothing is presented or the point
    /// passes through to the page (above an undimmed detent).
    static func presented(at point: CGPoint, in screen: NNScreenController) -> (controller: NNOverlayController, outside: Bool)? {
        guard let window = screen.view.window else { return nil }
        var vc = window.rootViewController, top: NNOverlayController?
        while let next = vc?.presentedViewController { top = next as? NNOverlayController; vc = next }
        guard let c = top, c.view.window === window, let hit = window.hitTest(point, with: nil), !hit.isDescendant(of: screen.view) else { return nil }
        return (c, !hit.isDescendant(of: c.view))
    }

    /// The view a finger at `point` (`window`'s coordinates) lands on: the front window of the scene that takes it (the
    /// dev tools' window over the app's passes touches through except on its pill and panels).
    static func fingerHit(at point: CGPoint, in window: UIWindow?) -> UIView? {
        guard let window else { return nil }
        let windows = (window.windowScene?.windows ?? [window]).enumerated()
            .filter { !$0.element.isHidden && $0.element.isUserInteractionEnabled && $0.element.alpha > 0.01 }
            .sorted { ($0.element.windowLevel.rawValue, $0.offset) > ($1.element.windowLevel.rawValue, $1.offset) }
        for (_, w) in windows {
            if let hit = w.hitTest(w.convert(point, from: window), with: nil) { return hit }
        }
        return nil
    }

    /// The element a presented controller stands for: its overlay's nn-overlay, or the modal route's slot.
    static func element(of c: NNOverlayController) -> NNElement? {
        (c.content as? NNOverlay)?.element ?? (c.content as? NNRouteSheet)?.element
    }

    /// What a finger at `point` (window coordinates) would touch: a presented sheet's, popover's or modal's content (its
    /// nn-overlay over UIKit's chrome: the dimming view, as DevTools picks a dialog by its backdrop), an open modal's
    /// top layer, the fixed layer, then the page.
    static func element(at point: CGPoint, in screen: NNScreenController) -> NNElement? {
        let document = screen.document
        if let p = presented(at: point, in: screen) {
            return p.outside ? element(of: p.controller) : document.element(at: p.controller.view.convert(point, from: nil), in: p.controller.view) ?? element(of: p.controller)
        }
        if document.modalView.window != nil, let el = document.element(at: document.modalView.convert(point, from: nil), in: document.modalView) { return el }
        let fixed = document.fixedView.convert(point, from: nil)
        if let el = document.element(at: fixed, in: document.fixedView) { return el }
        return document.element(at: document.view.convert(point, from: nil))
    }

    // MARK: - The record

    /// Everything about one element. Server frames are source-mapped by next dev (async).
    static func inspect(_ el: NNElement, in screen: NNScreenController) async -> [String: Any] {
        let document = screen.document
        let debug = await styleDebug(for: document)
        let source = await NNInspectorSource.resolve(el, devServer: NNDevClient.shared?.config.server)
        var record: [String: Any] = [
            "nodeId": nodeId(el),
            "route": screen.route,
            "element": element(el, in: document),
            "styles": NNInspectorStyles.rules(for: el, in: document, debug: debug).map(\.json),
            "inherited": NNInspectorStyles.inherited(for: el, in: document, debug: debug).map { a, rules in
                ["from": NNInspectorSource.describe(a), "nodeId": nodeId(a), "styles": rules.map(\.json)] as [String: Any]
            },
            // [name, value] or [name, value, "initial"] (the CSS initial value: agents and the panel skip those)
            "computed": NNInspectorStyles.computed(el).map {
                NNInspectorStyles.initialValues[$0.name] == $0.value ? [$0.name, $0.value, "initial"] : [$0.name, $0.value]
            },
            "source": source.json,
        ]
        if let id = automationId(el, in: document) { record["id"] = id }
        if let box = NNInspectorStyles.boxModel(el, in: document) { record["box"] = box.json }
        let native = self.native(el, in: screen)
        if !native.isEmpty { record["native"] = native }
        if debug == nil { record["notes"] = ["no style side table from the companion: selectors and at-rules are rebuilt from the classes"] }
        return record
    }

    /// Tag, id, classes, attributes, text, unknown classes.
    static func element(_ el: NNElement, in document: NNDocument) -> [String: Any] {
        var o: [String: Any] = ["tag": el.tag, "attributes": attributes(el)]
        let classes = el.className.split(whereSeparator: \.isWhitespace).map(String.init)
        if !classes.isEmpty { o["classes"] = classes }
        if let id = el.props["id"]?.string { o["id"] = id }
        let text = el.textContent.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if !text.isEmpty { o["text"] = text.count > 160 ? String(text.prefix(157)) + "…" : text }
        if let unknown = el.rules?.unknownClasses, !unknown.isEmpty { o["unknownClasses"] = unknown }
        // a "use web" module's <nn-web> host is created by React in JS (a positive id) but draws in a WebView (Highlight's "web island")
        o["renderedBy"] = el.tag == "nn-web" || document.hostedView(for: el) is NNWebIslandView ? "web island (WebView)"
            : el.id > 0 ? "client component (React in JavaScriptCore, native views)" : "server component (Flight payload)"
        return o
    }

    /// SPEC §10/§12 decisions with their reasons, and what natively draws or drives the element.
    static func native(_ el: NNElement, in screen: NNScreenController) -> [String: Any] {
        var o: [String: Any] = [:]
        let document = screen.document
        for (k, v) in el.props where k.hasPrefix("data-native-") { o[k] = v.string }
        o["look"] = el.props["data-nn-tab-look"]?.string
        o["minimize"] = el.props["data-nn-tab-minimize"]?.string
        if let style = el.style {
            if style.material != .none { o["material"] = style.material.summary }
            if let declared = el.props["data-native-overlay"]?.string ?? style.native[NNPresentation.property] {
                let regular = screen.traitCollection.horizontalSizeClass == .regular
                o["presentation"] = Dictionary(uniqueKeysWithValues: [NNPresentation.Overlay.popover, .dialog, .sheet, .drawer, .menu, .select, .tooltip].map { overlay in
                    let d = el.presentation(of: overlay, regularWidth: regular)
                    return (overlay.rawValue, "\(d.presentation.rawValue) (\(d.reason))")
                })
                o[el.props["data-native-overlay"] == nil ? "--native-presentation" : "data-native-overlay"] = declared
            }
            for (k, v) in style.native where k != NNPresentation.property && el.parent?.style?.native[k] != v { o[k] = v }
        }
        if let island = el.island {
            o["clientComponent"] = ["module": island.client.modulePath ?? island.client.id, "export": island.client.exportName,
                           "kind": el.tag == "nn-override" ? "native override (SwiftUI/UIKit)" : "React (native views)"]
        }
        if el.id > 0, let host = el.closest({ $0.tag == "nn-island" })?.island {
            o["insideClientComponent"] = host.client.modulePath ?? host.client.id
        }
        if let list = el.virtual { o["virtualList"] = list.inspection } else if let s = el.style, el.listRows.count >= 2,
            case .off(let why) = NNVirtualList.policy(el, styles: document.styles, list: s.native[NNVirtualList.property]?.lowercased(),
                                                      row: NNVirtualList.declared(el.listRows[0].rowElement, styles: document.styles, env: document.env)) {
            o["virtualList"] = ["rows": el.listRows.count, "kept": why] // every row built
        }
        if let position = el.listParent?.virtual?.position(of: el) { o["virtualRow"] = ["index": position.index, "of": position.count] }
        if let table = el.box?.table { o["table"] = table.inspection }
        if let web = document.hostedView(for: el) as? NNWebIslandView { o["webIsland"] = web.automationInfo }
        if let control = NNForms.control(el, in: document) {
            o["control"] = [String(describing: type(of: control)): control is NNCheckControl ? (control.checked ? "checked" : "unchecked") : control.value]
        } else if let hosted = document.hostedView(for: el) {
            o["hostedView"] = String(describing: type(of: hosted))
        }
        // a layout's element: whether a whole-screen push fits the pushes under it (push-screen-hint)
        if let hint = NNPushHint.hints(in: screen)[ObjectIdentifier(el)] { o["push"] = hint }
        if let box = el.box { o["box"] = String(describing: box.kind) + (box.view.layer.cornerRadius > 0 ? ", rounded" : "") }
        else if el.style?.display == "contents" { o["box"] = "none (display: contents)" }
        else if el.style?.display == "none" { o["box"] = "none (display: none)" }
        else if !el.isText { o["box"] = "inline (part of its block's text)" }
        return o
    }

    /// Attributes as DevTools shows them: `class`, `style` as CSS text, event handlers (`onClick`), and the
    /// native wrappers' module.
    static func attributes(_ el: NNElement) -> [String] {
        var out: [String] = []
        for (k, v) in el.props.sorted(by: { $0.key < $1.key }) where k != "children" && !k.hasPrefix("$") {
            let name = k == "className" ? "class" : k == "htmlFor" ? "for" : k
            switch v {
            case .string(let s): out += [name, s]
            case .number(let n): out += [name, n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)]
            case .bool(true): out += [name, ""]
            case .object(let o) where k == "style":
                out += ["style", o.sorted { $0.key < $1.key }.map { "\(cssName($0.key)): \(text($0.value))" }.joined(separator: "; ")]
            case .bool(false), .null, .undefined: break
            default: out += [name, text(v)]
            }
        }
        for event in el.props["$events"]?.array?.compactMap(\.string) ?? [] { out += [event, ""] }
        if let island = el.island { out += ["module", (island.client.modulePath ?? island.client.id).replacingOccurrences(of: "[project]/", with: ""), "export", island.client.exportName] }
        return out
    }

    private static func cssName(_ key: String) -> String {
        key.hasPrefix("--") ? key : key.reduce(into: "") { s, c in if c.isUppercase { s += "-" + c.lowercased() } else { s.append(c) } }
    }

    private static func text(_ v: NNValue) -> String {
        switch v {
        case .string(let s): return s
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
        case .bool(let b): return b ? "true" : "false"
        case .array(let a): return a.map(text).joined(separator: " ")
        case .object(let o): return "{" + o.keys.sorted().joined(separator: ", ") + "}"
        case .nodes: return "<elements>"
        case .tagged(NNValue.jsonType, let text): return "JSON(\(text.utf8.count) bytes)"
        case .tagged(let type, let value): return "\(type)(\(value))"
        case .null, .undefined: return ""
        }
    }

    // MARK: - DOM for DevTools

    /// `{nodeId, tag, attributes, text?, childCount, children?}` with children `depth` levels deep (-1: all).
    static func domNode(_ el: NNElement, depth: Int) -> [String: Any] {
        if el.isText { return ["nodeId": nodeId(el), "tag": "#text", "text": el.text ?? ""] }
        var o: [String: Any] = ["nodeId": nodeId(el), "tag": el.tag]
        var attrs = attributes(el)
        if let list = el.virtual { attrs += ["nn-virtual", "\(list.inspection["built"] ?? 0) of \(list.inspection["rows"] ?? 0) rows built"] }
        if let s = el.style, s.material != .none { attrs += ["nn-material", s.material.summary] }
        if !attrs.isEmpty { o["attributes"] = attrs }
        let children = domChildren(el)
        o["childCount"] = children.count
        if depth != 0 { o["children"] = children.map { domNode($0, depth: depth - 1) } }
        return o
    }

    /// Children DevTools shows: whitespace-only text dropped, as Chrome does.
    static func domChildren(_ el: NNElement) -> [NNElement] {
        el.children.filter { !$0.isText || !($0.text ?? "").allSatisfy(\.isWhitespace) }
    }

    /// The document as DevTools' `DOM.getDocument` wants it (the companion converts the shape).
    static func document(_ screen: NNScreenController, depth: Int) -> [String: Any] {
        var o: [String: Any] = ["nodeId": 1, "tag": "#document", "route": screen.route]
        if let root = screen.document.root {
            o["childCount"] = 1
            if depth != 0 { o["children"] = [domNode(root, depth: depth - 1)] }
        } else {
            o["childCount"] = 0
        }
        return o
    }

    /// Ancestors of `el` from `html` down to its parent, each with its children: DevTools needs a node's path before it
    /// can select it.
    static func path(to el: NNElement) -> [[String: Any]] {
        var chain: [NNElement] = []
        var p = el.parent
        while let cur = p { chain.insert(cur, at: 0); p = cur.parent }
        return chain.map { domNode($0, depth: 1) }
    }

    // MARK: - Style side table

    private static var debugCache: (table: ObjectIdentifier, debug: NNStyleDebug?)?

    /// The companion's `styles-debug.json` for the document's style table (fetched once per table).
    static func styleDebug(for document: NNDocument) async -> NNStyleDebug? {
        let table = ObjectIdentifier(document.styles)
        if let cache = debugCache, cache.table == table { return cache.debug }
        let route = NNAppShell.router?.top?.route ?? "/"
        let query = route.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "%2F"
        let debug = (try? await NNDevClient.shared?.companionData("styles-debug.json?route=" + query)).flatMap(NNStyleDebug.init(json:))
        debugCache = (table, debug)
        return debug
    }

    // MARK: - DevTools session

    /// A DevTools frontend is attached: report document changes (`dom-changed`), at most every 300 ms.
    static var observing = false {
        didSet {
            guard observing != oldValue else { return }
            observer?.invalidate()
            observer = nil
            guard observing else { return }
            observer = Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { _ in
                MainActor.assumeIsolated { checkForChanges() }
            }
        }
    }
    private static var observer: Timer?
    private static var lastSeen: (screen: ObjectIdentifier, revision: Int)?

    private static func checkForChanges() {
        guard let screen = NNAppShell.router?.top?.screen else { return }
        let now = (screen: ObjectIdentifier(screen), revision: screen.document.revision)
        defer { lastSeen = now }
        guard let last = lastSeen, last != now else { return }
        NNDevClient.shared?.sendToCompanion(["type": "dom-changed", "document": last.screen != now.screen, "route": screen.route])
    }
}
#endif

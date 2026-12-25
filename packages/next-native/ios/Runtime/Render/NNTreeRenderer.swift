// NNNode (Flight) → NNElements of a document, for one screen: host elements, text, Next built-ins
// (next/image → img, next/link → a), client components → `nn-island` placeholders that show their
// server-rendered children until JS mounts them (phase 2), overrides, Suspense, errors, and redirects (collected
// for the navigator, not drawn).

import Foundation

public struct NNRenderResult {
    public var root: NNElement?
    /// `nn-island` placeholders in document order (their children are the server children).
    public var islands: [NNElement] = []
    /// `nn-override` elements: client components replaced by native views (`nnGeneratedOverrides`).
    public var overrides: [(element: NNElement, factory: NNOverrideFactory)] = []
    /// The first `redirect()` / `permanentRedirect()` of the tree: its target and whether it pushes (else replaces).
    public var redirect: (url: String, push: Bool)?
}

public final class NNTreeRenderer {
    /// Tags that carry document metadata, not content.
    public static let skippedTags: Set<String> = ["head", "link", "script", "meta", "title", "style", "noscript", "template", "base"]

    private let document: NNDocument
    private let overrides: [String: NNOverrideFactory]
    /// The tabs of the TabBar.Root being built (in order): the current tab is the most specific of them.
    private var tabBarTabs: [(href: String, match: [String]?)] = []

    public init(document: NNDocument, overrides: [String: NNOverrideFactory]) {
        self.document = document
        self.overrides = overrides
    }

    /// Builds the tree and returns its root (`html`; content without one is wrapped in html/body). The root gets
    /// `data-nn-platform` (SPEC §10.0 item 3: what the `ios:`/`native:` variants test on the web's terms), and
    /// `data-nn-glass` where native-glass renders as Liquid Glass (iOS 26+, not under Reduce Transparency: the `glass:` variant).
    public func render(_ tree: [NNNode]) -> NNRenderResult {
        #if DEBUG
        NNVirtualList.logRoute = NNScreenController.of(document)?.route // (the dev log's lines name it)
        #endif
        var result = NNRenderResult()
        let shown = tree.filter { if case .text(let t) = $0 { return !t.allSatisfy(\.isWhitespace) }; return true }
        let unwrapped = Self.suspendedDocument(shown)
        let top = NNNode.hoistedRoot(unwrapped).map { [$0] } ?? unwrapped // a root layout below the root segment (next-intl's [locale])
        var platform: NNObject = document.env.platform.isEmpty ? [:] : ["data-nn-platform": .string(document.env.platform)]
        if !document.env.deviceKind.isEmpty { platform["data-nn-device"] = .string(document.env.deviceKind) }
        if document.env.glassDrawn { platform["data-nn-glass"] = .string("true") } // (kept current: NNDocument.syncGlassAttribute)
        if top.count == 1, case .element("html", _, let props, let children) = top[0] {
            let html = document.createElement("html", props: props.merging(platform) { $1 })
            build(children, into: html, &result)
            result.root = html
        } else {
            let html = document.createElement("html", props: platform), body = document.createElement("body")
            document.append(body, to: html)
            build(tree, into: body, &result)
            result.root = html
        }
        return result
    }

    /// One route segment's boundary (`nn-segment`, SPEC §4.2) and what it renders, as a detached element (`root`) for the
    /// router to put in place of the segment's current content.
    public func renderSegment(_ node: NNNode) -> NNRenderResult {
        var result = NNRenderResult()
        let holder = document.createElement("nn-slot")
        build(NNNode.unwrappedRootSegment(node), into: holder, &result)
        let built = holder.children.first { !$0.isText }
        if let built { document.detachElement(built) }
        document.remove(holder)
        result.root = built ?? document.createElement(NNSegments.tag)
        return result
    }

    /// One row of a lazily built list (`NNVirtualList.serverRows`: static content), inserted before `before`.
    func buildRow(_ node: NNNode, into parent: NNElement, before: NNElement?) -> NNElement? {
        var result = NNRenderResult()
        let count = parent.children.count
        build(node, into: parent, &result)
        guard parent.children.count > count, let row = parent.children.last else { return nil }
        if let before { document.insert(row, into: parent, before: before) }
        return row
    }

    private func build(_ nodes: [NNNode], into parent: NNElement, _ result: inout NNRenderResult) {
        for node in nodes { build(node, into: parent, &result) }
    }

    private func build(_ node: NNNode, into parent: NNElement, _ result: inout NNRenderResult) {
        switch node {
        case .element(let tag, let key, let props, let children):
            // an svg's <title> stays: it names the drawing (accessibility)
            guard !Self.skippedTags.contains(tag) || (tag == "title" && parent.tag == "svg") else { return }
            let el = document.createElement(tag, props: props)
            el.key = key
            document.append(el, to: parent)
            if let html = props["dangerouslySetInnerHTML"]?.object?["__html"]?.string {
                build(NNHTMLFragment.parse(html), into: el, &result) // React renders no children beside it
            } else if NNVirtualState.isEnabled, tag != NNSegments.tag, let rows = NNVirtualList.serverRows(children, in: el, styles: document.styles, env: document.env) {
                el.virtual = NNVirtualList(container: el, document: document, source: rows.source) // rows built on demand
                el.virtual?.reason = rows.reason
                el.virtual?.serverChildren = children
            } else {
                build(children, into: el, &result)
            }
        case .lazyRows(let rows): // not virtualized: every row
            build(rows.nodes, into: parent, &result)
        case .text(let text):
            // Adjacent strings are separate React children; one text node per run keeps the DOM small.
            if let last = parent.children.last, last.isText {
                document.setText(last, (last.text ?? "") + text)
            } else {
                document.append(document.createText(text), to: parent)
            }
        case .client(let ref, let key, let props, let children):
            let count = parent.children.count
            buildClient(ref, props: props, children: children, into: parent, &result)
            if let key, parent.children.count == count + 1, let el = parent.children.last, !el.isText { el.key = key }
        case .suspense(let fallback, let children):
            guard Self.isComplete(children) else {
                // a pending boundary's fallback: a patch never pairs its elements with the content's (React: two trees)
                let count = parent.children.count
                build(fallback, into: parent, &result)
                for el in parent.children[count...] where !el.isText { el.key = NNTreePatch.fallbackKey + (el.key ?? "") }
                return
            }
            guard hasIsland(children) else { return build(children, into: parent, &result) }
            // an island's nearest server boundary stays in the document (`nn-suspense`, display: contents): while an
            // island under it waits (islands.js `islandHeld`) it shows its fallback (NNSuspense)
            let boundary = document.createElement(NNSuspense.tag)
            document.setSuspense(NNSuspense(fallback: fallback), for: boundary)
            document.append(boundary, to: parent)
            build(children, into: boundary, &result)
        case .pending:
            break
        case .error(_, let digest, let message):
            // (`$nnError`: the error for the island these server children are in, thrown in its tree: NNIslandScreen)
            let error: NNObject = FlightTreeBuilder.isRouterDigest(digest ?? "") ? [:]
                : ["$nnError": .object(["message": .string(message ?? Self.prodErrorMessage), "digest": .string(digest ?? "")])]
            // A production render omits the message. Give the user the same reference as
            // the global boundary, without changing the error delivered to a parent island.
            if message == nil, let digest, FlightTreeBuilder.isAppDigest(digest) {
                appendMessage("This page couldn’t load", description: "A server error occurred. Reload to try again.",
                              detail: "ERROR \(digest)", into: parent, marker: error)
            } else {
                appendMessage(message ?? "Something went wrong.", detail: digest.map { "Digest: \($0)" }, into: parent, marker: error)
            }
        case .redirect(let url, let mode, _):
            if result.redirect == nil { result.redirect = (url, mode == "push") }
        }
    }

    private func buildClient(_ ref: NNClientRef, props: NNObject, children: [NNNode], into parent: NNElement,
                             _ result: inout NNRenderResult) {
        switch ref.builtin {
        case "next/image":
            document.append(document.createElement("img", props: Self.imageProps(props, images: document.images)), to: parent)
        case "next/link":
            var props = props
            // (Link renders its href with next.config basePath, as the browser's DOM has it: NNBasePath)
            if let href = Self.linkTarget(props) { props["href"] = .string(NNBasePath.server(href)) }
            let a = document.createElement("a", props: props)
            document.setClientLink(true, for: a)
            document.append(a, to: parent)
            build(children, into: a, &result)
        case "next/script":
            break
        case NNModuleMap.tabBarBuiltin:
            buildTabBarPart(ref.exportName, props: props, children: children, into: parent, &result)
        case NNModuleMap.splashBuiltin:
            buildSplashRoot(props, children: children, into: parent, &result)
        case "next/form":
            var props = props // (its action with next.config basePath, as next/form renders it)
            if let action = props["action"]?.string { props["action"] = .string(NNBasePath.server(action)) }
            let form = document.createElement("form", props: props)
            document.setClientLink(true, for: form) // (a soft navigation with its replace / scroll: NNRouter, prefetched in view)
            document.append(form, to: parent)
            build(children, into: form, &result)
        default:
            let factory = ref.modulePath.flatMap { overrides[$0] }
            var props = props
            #if DEBUG // the dev inspector's debug info (FlightDebugSlots) stays native: islands never see it
            let debug: NNObject = props.removeValue(forKey: FlightDebugSlots.key).map { [FlightDebugSlots.key: $0] } ?? [:]
            #else
            let debug: NNObject = [:]
            #endif
            let el = document.createElement(factory == nil ? "nn-island" : "nn-override", props: debug)
            let kids = props.removeValue(forKey: FlightTreeBuilder.kidsKey)
            props = FlightTreeBuilder.caughtError(props: props, children: children).map { Self.errorProps(props, $0) } ?? props
            var island = NNIslandRef(client: ref, props: props, children: children)
            document.setIsland(island, for: el)
            document.append(el, to: parent)
            // server children: visible in the first frame, without JS; by React child (`kidsKey`): a JS slot each
            if let groups = buildGrouped(children, kids, into: el, &result) {
                island.childGroups = groups
                document.setIsland(island, for: el)
            }
            if let factory { result.overrides.append((el, factory)) } else { result.islands.append(el) }
        }
    }

    /// Builds an island's server children; with `kids` (FlightTreeBuilder.kidsKey) returns how many elements each React
    /// child built, with its key (NNIslandScreen: a slot each), when they still add up.
    private func buildGrouped(_ children: [NNNode], _ kids: NNValue?, into el: NNElement, _ result: inout NNRenderResult) -> [(count: Int, key: String)]? {
        guard case .array(let groups)? = kids else { build(children, into: el, &result); return nil }
        let parsed = groups.compactMap { g -> (Int, String)? in
            guard case .array(let p) = g, p.count == 2, let n = p[0].number, let key = p[1].string else { return nil }
            return (Int(n), key)
        }
        guard parsed.count == groups.count, parsed.reduce(0, { $0 + $1.0 }) == children.count else { build(children, into: el, &result); return nil }
        var spans: [(count: Int, key: String)] = [], at = 0
        for (n, key) in parsed {
            let before = el.children.count
            build(Array(children[at..<at + n]), into: el, &result)
            at += n
            spans.append((el.children.count - before, key))
        }
        return spans
    }

    /// next-native/splash's Splash.Root (SPEC §4.12): a `div[data-nn-primitive=splash]` of its markup, lifted over the
    /// first frame at its first layout (App/NNSplash.liftRoot); once the splash is over (or a Splash.Root was taken),
    /// nothing.
    private func buildSplashRoot(_ props: NNObject, children: [NNNode], into parent: NNElement, _ result: inout NNRenderResult) {
        guard !NNSplash.rootTaken, NNSplash.pendingRoot == nil else { return }
        var p: NNObject = ["data-nn-primitive": .string("splash")]
        for (key, attr) in [("until", "data-nn-until"), ("exit", "data-nn-exit"), ("timeout", "data-nn-timeout")] {
            if let v = props[key] { p[attr] = .string(v.string ?? v.number.map { String($0) } ?? "") }
        }
        if let c = props["className"]?.string { p["className"] = .string(c) }
        if let st = props["style"], st.object != nil { p["style"] = st }
        let el = document.createElement("div", props: p)
        document.append(el, to: parent)
        build(children, into: el, &result)
        NNSplash.pendingRoot = (el, document)
    }

    /// next-native/tab-bar's parts (SPEC §10.0 item 5) as the islands' `parts.native.tsx` renders them: TabBar.Root → `nav`
    /// (`data-nn-primitive="tab-bar"`), TabBar.Tab → a client link `a` (`data-nn-tab`, `data-nn-match`, `data-nn-symbol`,
    /// `aria-current` on the current tab), TabBar.Action → `button` (`data-nn-tab-action`); an item's content is its icon,
    /// its children and its badge (`data-slot="tab-bar-badge"`). The router reads them back (Navigation/NNTabBar.swift).
    private func buildTabBarPart(_ part: String, props: NNObject, children: [NNNode], into parent: NNElement,
                                 _ result: inout NNRenderResult) {
        var p = props
        let render = p.removeValue(forKey: "render")
        var content = children
        var tag: String
        switch part {
        case "Root":
            tag = "nav"
            if p["aria-label"] == nil { p["aria-label"] = .string("Tabs") }
            p["data-nn-primitive"] = .string("tab-bar")
            if let style = p.removeValue(forKey: "navigationStyle") { p["data-nn-navigation-style"] = style }
            if let look = p.removeValue(forKey: "look") { p["data-nn-tab-look"] = look }
            if let minimize = p.removeValue(forKey: "minimize") { p["data-nn-tab-minimize"] = minimize }
            // rows of the bar not received yet (its later tabs streaming in after the page): the router does not take
            // it for the whole bar (NNTabBar.complete)
            if !Self.isComplete(children) { p["data-nn-pending"] = .string("") }
            let outer = tabBarTabs
            tabBarTabs = Self.tabs(in: children)
            defer { tabBarTabs = outer }
            return finishTabBarPart(tag, p, render, content, into: parent, &result)
        case "Tab":
            tag = "a"
            let href = p["href"].flatMap(Self.linkHref) ?? "/"
            p["href"] = .string(NNBasePath.server(href)) // (a Link's: with next.config basePath; the tab's route below)
            p["data-nn-tab"] = .string(href)
            let match = Self.tabMatch(p.removeValue(forKey: "match"))
            if let match { p["data-nn-match"] = .string(match.map { $0.replacingOccurrences(of: " ", with: "%20") }.joined(separator: " ")) }
            if document.isCurrentTab?(href, match, tabBarTabs) == true {
                p["aria-current"] = .string("page")
                p["data-active"] = .string("")
            }
            content = Self.tabBarItemContent(&p, children)
        case "Action":
            tag = "button"
            if p["type"] == nil { p["type"] = .string("button") }
            p["data-nn-tab-action"] = .string("")
            content = Self.tabBarItemContent(&p, children)
        default:
            return build(children, into: parent, &result)
        }
        finishTabBarPart(tag, p, render, content, into: parent, &result)
    }

    private func finishTabBarPart(_ tag: String, _ props: NNObject, _ render: NNValue?, _ content: [NNNode],
                                  into parent: NNElement, _ result: inout NNRenderResult) {
        var tag = tag, p = props, content = content
        if let className = p["className"], className.string == nil { p["className"] = nil } // a function: client components only
        if let style = p["style"], style.object == nil { p["style"] = nil }
        // `render={<div />}`: that element, its props winning (className joined), the part's content in it
        if case .nodes(let nodes)? = render, case .element(let rtag, _, let rprops, let rchildren)? = nodes.first {
            tag = rtag
            let className = [p["className"]?.string, rprops["className"]?.string].compactMap { $0 }.joined(separator: " ")
            p.merge(rprops) { _, own in own }
            if !className.isEmpty { p["className"] = .string(className) }
            if !rchildren.isEmpty { content = rchildren }
        }
        let el = document.createElement(tag, props: p)
        if tag == "a" { document.setClientLink(true, for: el) }
        document.append(el, to: parent)
        build(content, into: el, &result)
    }

    /// A TabBar.Tab's `match`: one prefix or several.
    private static func tabMatch(_ value: NNValue?) -> [String]? {
        guard let value else { return nil }
        return value.string.map { [$0] } ?? value.array?.compactMap(\.string)
    }

    /// The TabBar.Tabs a server component rendered in a TabBar.Root (its children, through elements, Suspense and
    /// islands' server children), in order, for the most specific current tab.
    private static func tabs(in nodes: [NNNode]) -> [(href: String, match: [String]?)] {
        var tabs: [(href: String, match: [String]?)] = []
        func walk(_ nodes: [NNNode]) {
            for node in nodes {
                switch node {
                case .element(_, _, _, let children):
                    walk(children)
                case .client(let ref, _, let props, let children):
                    if ref.builtin == NNModuleMap.tabBarBuiltin, ref.exportName == "Tab" {
                        tabs.append((props["href"].flatMap(linkHref) ?? "/", tabMatch(props["match"])))
                    } else {
                        walk(children)
                    }
                case .suspense(let fallback, let children):
                    walk(children.isEmpty ? fallback : children)
                default:
                    break
                }
            }
        }
        walk(nodes)
        return tabs
    }

    /// A tab's or action's content: `icon`, the children, then `badge` (a count in a `span`, an element as it is, both
    /// with `data-slot="tab-bar-badge"`); `symbol` becomes `data-nn-symbol`.
    private static func tabBarItemContent(_ p: inout NNObject, _ children: [NNNode]) -> [NNNode] {
        var nodes: [NNNode] = []
        switch p.removeValue(forKey: "icon") {
        case .nodes(let icon)?: nodes += icon
        case .string(let s)?: nodes.append(.text(s))
        default: break
        }
        if let symbol = p.removeValue(forKey: "symbol")?.string { p["data-nn-symbol"] = .string(symbol) }
        nodes += children
        let slot: NNObject = ["data-slot": .string("tab-bar-badge")]
        switch p.removeValue(forKey: "badge") {
        case .nodes(let badge)?:
            for node in badge {
                if case .element(let tag, let key, let props, let c) = node {
                    nodes.append(.element(tag: tag, key: key, props: props.merging(slot) { _, new in new }, children: c))
                } else {
                    nodes.append(node)
                }
            }
        case .string(let s)? where !s.isEmpty:
            nodes.append(.element(tag: "span", key: nil, props: slot, children: [.text(s)]))
        case .number(let n)?:
            nodes.append(.element(tag: "span", key: nil, props: slot, children: [.text(queryValue(.number(n)))]))
        default: break
        }
        return nodes
    }

    /// A server error's message in React's production client (the payload has none).
    static let prodErrorMessage = "Minified React error #441; visit https://react.dev/errors/441 for the full message or use the non-minified dev environment for full errors and additional helpful warnings."

    /// An error.tsx component's props as Next's ErrorBoundary passes them: `error` (message and digest; without a
    /// message in the payload, the one React's production client uses), `retry()` (refetch the route) and `reset()`
    /// (render the same payload again). The islands runtime revives the markers.
    static func errorProps(_ props: NNObject, _ caught: (digest: String?, message: String?)) -> NNObject {
        var error: NNObject = ["message": .string(caught.message ?? prodErrorMessage)]
        if let digest = caught.digest { error["digest"] = .string(digest) }
        var p = props
        // global-error.js gets the value the island threw (null and undefined too), as Next's ErrorBoundary passes it
        if p.removeValue(forKey: "$nnThrown") != nil { error["thrown"] = .bool(true) }
        p["error"] = .object(["$nnError": .object(error)])
        p["retry"] = .object(["$nnCall": .string("refresh")])
        p["reset"] = .object(["$nnCall": .string("reset")])
        return p
    }

    /// Next Link renders and follows the alias when supplied (as in shims/next-link.js).
    static func linkTarget(_ props: NNObject) -> String? {
        if let alias = props["as"].flatMap(linkHref), !alias.isEmpty { return alias }
        return props["href"].flatMap(linkHref)
    }

    /// A next/link `href` object (`{pathname, query, search, hash}`) as the URL string Next's formatUrl makes of it
    /// (query keys sorted: the payload's key order does not survive into NNValue).
    static func linkHref(_ href: NNValue) -> String? {
        guard case .object(let o) = href else { return href.string }
        var url = o["pathname"]?.string ?? ""
        if case .object(let query)? = o["query"] {
            let pairs = query.keys.sorted().flatMap { key in
                (query[key]?.array ?? [query[key] ?? .null]).map { formEncode(key) + "=" + formEncode(queryValue($0)) }
            }
            if !pairs.isEmpty { url += "?" + pairs.joined(separator: "&") }
        } else if let search = o["search"]?.string, !search.isEmpty {
            url += search.hasPrefix("?") ? search : "?" + search
        }
        if let hash = o["hash"]?.string, !hash.isEmpty { url += hash.hasPrefix("#") ? hash : "#" + hash }
        return url
    }

    private static func queryValue(_ v: NNValue) -> String {
        switch v {
        case .string(let s): return s
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
        case .bool(let b): return b ? "true" : "false"
        default: return ""
        }
    }

    /// application/x-www-form-urlencoded, as URLSearchParams serializes it.
    private static func formEncode(_ s: String) -> String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789*-._ ")
        return (s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s).replacingOccurrences(of: " ", with: "+")
    }

    /// next/image props → `<img>`: static-import `src` objects flattened, `fill` → absolutely positioned cover, and with
    /// the app's `images` config Next's `srcSet`/`sizes` for the default loader (NNImageSource.nextImage).
    static func imageProps(_ props: NNObject, images: NNImageConfig? = nil) -> NNObject {
        var p = props
        if case .object(let src)? = props["src"] {
            p["src"] = src["src"]
            if p["width"] == nil { p["width"] = src["width"] }
            if p["height"] == nil { p["height"] = src["height"] }
        }
        if let images, images.loader == "default", let src = p["src"]?.string {
            let int = { (v: NNValue?) -> Double? in v?.number ?? v?.string.flatMap { $0.allSatisfy(\.isNumber) ? Double($0) : nil } }
            let a = NNImageSource.nextImage(src: src, width: props["fill"]?.bool == true ? nil : int(p["width"]), quality: int(props["quality"]),
                                            sizes: props["sizes"]?.string, unoptimized: props["unoptimized"]?.bool == true, config: images)
            p["src"] = .string(a.src)
            p["srcSet"] = a.srcSet.map { .string($0) }
            p["sizes"] = a.sizes.map { .string($0) }
        }
        if props["fill"]?.bool == true {
            var style = props["style"]?.object ?? [:]
            for (k, v) in ["position": NNValue.string("absolute"), "top": .number(0), "left": .number(0),
                           "width": .string("100%"), "height": .string("100%")] where style[k] == nil {
                style[k] = v
            }
            p["style"] = .object(style)
        }
        // Next's image options are metadata. A web island passes these img props to React DOM.
        for key in ["priority", "preload", "fill", "unoptimized"] { p[key] = nil }
        return p
    }

    /// A root layout that renders its document inside a `<Suspense>` (an async component around `<html>`, Next's
    /// `navigation` e2e fixture), at the root or below segments: React makes the shown side's `<html>` / `<body>` the
    /// document's own (singletons), so the tree is read with that boundary replaced by its shown side and the `<html>` is
    /// the root (hoisted out of the segments as any root layout's), not content in html/body of the renderer's own (two
    /// bodies: two UA margins, 16 px where Chrome has 8). `top` as it is otherwise. Kotlin: NNTreeRenderer.suspendedDocument.
    static func suspendedDocument(_ top: [NNNode]) -> [NNNode] {
        func resolve(_ nodes: [NNNode], _ crossed: Bool) -> [NNNode]? {
            let shown = nodes.filter { if case .text(let t) = $0 { return !t.allSatisfy(\.isWhitespace) }; return true }
            guard shown.count == 1 else { return nil }
            switch shown[0] {
            case .element("html", _, _, _): return crossed ? shown : nil
            case .element(NNSegments.tag, let key, let props, let children):
                return resolve(children, crossed).map { [.element(tag: NNSegments.tag, key: key, props: props, children: $0)] }
            case .suspense(let fallback, let children): return resolve(isComplete(children) ? children : fallback, true)
            default: return nil
            }
        }
        return resolve(top, false) ?? top
    }

    /// Whether a client component the islands mount is under `nodes` outside nested boundaries that show their
    /// children (an island in a nested boundary's shown fallback suspends to this one, as in React).
    func hasIsland(_ nodes: [NNNode]) -> Bool {
        nodes.contains { node in
            switch node {
            case .element(_, _, let props, let children):
                return props["dangerouslySetInnerHTML"] == nil && hasIsland(children)
            case .client(let ref, _, _, let children):
                switch ref.builtin { // (buildClient's cases)
                case "next/image", "next/script": return false
                case "next/link", "next/form", NNModuleMap.tabBarBuiltin, NNModuleMap.splashBuiltin: return hasIsland(children)
                default: return ref.modulePath.flatMap { overrides[$0] } == nil
                }
            case .suspense(let fallback, let children): return Self.isComplete(children) ? false : hasIsland(fallback)
            default: return false
            }
        }
    }

    /// Builds a kept boundary's fallback into `holder` (NNSuspense.show).
    func buildFallback(_ nodes: [NNNode], into holder: NNElement) -> NNRenderResult {
        var result = NNRenderResult()
        build(nodes, into: holder, &result)
        return result
    }

    /// A Suspense boundary shows its children once nothing inside it (outside nested boundaries) is pending.
    static func isComplete(_ nodes: [NNNode]) -> Bool {
        nodes.allSatisfy { node in
            switch node {
            case .pending: return false
            case .element(_, _, _, let children), .client(_, _, _, let children): return isComplete(children)
            default: return true
            }
        }
    }

    private func appendMessage(_ title: String, description: String? = nil, detail: String?, into parent: NNElement, marker: NNObject) {
        let box = document.createElement("div", props: marker.merging(["style": .object([
            "padding": .number(16), "fontFamily": .string("system-ui"), "fontSize": .number(14), "lineHeight": .number(1.4),
        ])]) { $1 })
        let heading = document.createElement("p", props: ["style": .object(["fontWeight": .number(600)])])
        document.append(document.createText(title), to: heading)
        document.append(heading, to: box)
        if let description {
            let p = document.createElement("p")
            document.append(document.createText(description), to: p)
            document.append(p, to: box)
        }
        if let detail {
            let p = document.createElement("p", props: ["style": .object(["opacity": .number(0.6)])])
            document.append(document.createText(detail), to: p)
            document.append(p, to: box)
        }
        document.append(box, to: parent)
    }
}

#if DEBUG
// Agent automation, device side (SPEC §4.10): requests arrive over the companion socket and act on the top page's
// native DOM through the same paths as a user (hit-test + NNDocument.click, scroll view, navigation stack).
// Node ids are `n<index>` in document order of the top page; they stay valid while its structure does.
// Input runs as a task (DOM/NNEventLoop.swift), not in this main-actor job (a block of the main queue): a handler may
// open alert()/confirm()/prompt(), which blocks until answered. The request then returns `dialog: {kind, message,
// defaultValue}` as soon as the dialog is up, `tree` shows it, other input is refused until `dialog {accept, text?}`
// answers it, as browser automation makes a test handle a page's dialog.

import UIKit

@MainActor
enum NNAutomation {
    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    static func perform(_ method: String, _ params: [String: Any]) async throws -> Any {
        guard let router = NNAppShell.router else { throw Failure(message: "the app has no navigation stack yet") }
        if ["tap", "type", "longpress", "slide", "scroll", "navigate", "back", "forward", "dismiss", "reload"].contains(method), let open = NNWebDialog.current {
            throw Failure(message: "\(open.kind)(\(String(reflecting: open.message))) is open: answer it with `dialog` (accept or dismiss) first")
        }
        var dialog: [String: Any]?
        switch method {
        case "tree":
            return try tree(router, visibleOnly: params["visibleOnly"] as? Bool ?? false)
        case "dialog": // answers the open alert/confirm/prompt: accept (OK / Close; prompt: `text`) or dismiss (Cancel)
            let opened = NNWebDialog.opened, depth = NNWebDialog.depth
            guard NNWebDialog.answer(accept: params["accept"] as? Bool ?? true, text: params["text"] as? String) else {
                throw Failure(message: "no dialog is open")
            }
            dialog = try await settleDialog(router, opened: opened, depth: depth)
        case "tap":
            dialog = try await tap(router, params)
        case "type":
            let (screen, el) = try target(router, params)
            let text = params["text"] as? String ?? ""
            // a form control types through the keyboard path (Forms/); other elements just get the events
            dialog = try await input(router) {
                if el.tag == "nn-web", let page = (screen.document.hostedView(for: el) as? NNWebIslandView)?.webView {
                    NNWebKit.call(page, "__nnWebIsland.type", text) // a web island's field (island.js)
                } else if !NNForms.type(text, into: el, in: screen.document) {
                    Self.dispatch(["input", "change"], to: el, in: screen, payload: ["value": text])
                }
            }
        case "longpress": // a tooltip's or context menu's trigger (Presentation/NNMenus): what a long-press does
            let (screen, el) = try target(router, params)
            guard let attachment = screen.document.overlays.overlay(triggeredBy: el)?.attachment else {
                throw Failure(message: "longpress: \(el.tag) opens no tooltip or context menu")
            }
            dialog = try await input(router) {
                attachment.simulate()
            }
        case "slide": // a Base UI slider (Presentation/NNSlider): a finger down and up at `to` (0–1) of its length
            let (screen, el) = try target(router, params)
            let to = CGFloat(number(params["to"] ?? 0.5))
            if let range = NNForms.control(el, in: screen.document) as? NNRangeControl { // <input type=range>
                dialog = try await input(router) { range.simulate(toFraction: to) }
                break
            }
            guard let slider = screen.document.slider(containing: el) else { throw Failure(message: "slide: \(el.tag) is not in a slider") }
            dialog = try await input(router) { slider.simulate(toFraction: to) }
        case "scroll":
            let sv = try topScreen(router).scrollView
            let minY = -sv.adjustedContentInset.top
            let maxY = max(minY, sv.contentSize.height + sv.adjustedContentInset.bottom - sv.bounds.height)
            sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: min(max(sv.contentOffset.y + number(params["dy"] ?? 0), minY), maxY)), animated: false)
            return ["ok": true, "y": sv.contentOffset.y]
        case "screenshot":
            // `quality` (0…1): JPEG instead of PNG (DevTools' screencast); `size`: the window in points
            if let quality = params["quality"].map(number) {
                // `fit: [w, h]` (pixels): the largest scale whose image fits
                let size = windowSize()
                let fit = (params["fit"] as? [Any])?.map(number)
                let scale = fit.map { $0.count == 2 && size[0] > 0 && size[1] > 0 ? min($0[0] / size[0], $0[1] / size[1]) : 1 }
                return ["jpeg": try screenshot(scale: scale ?? params["scale"].map(number), jpeg: quality), "size": size]
            }
            // the system keyboard on screen: another process draws it (the CLI takes the simulator's own capture then)
            let keyboard = keyWindow.map { NNKeyboard.shared.keyboard.intersection($0.frame).height > 0 } ?? false
            // `rect: [x, y, w, h]` (window points): only that, without the dev tools (the inspector's copy); refused under Next's error overlay
            let rect = (params["rect"] as? [Any])?.map(number)
            return ["png": try screenshot(scale: params["scale"].map(number), rect: rect.flatMap { $0.count == 4 ? CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) : nil }), "keyboard": keyboard]
        case "navigate":
            guard let path = params["path"] as? String else { throw Failure(message: "navigate: missing path") }
            // `hard`: a new document on the web (a deep link, a reload): never intercepted (modal routes)
            let hard = params["hard"] as? Bool == true
            dialog = try await input(router, content: true) { if hard { router.openDeepLink(path) } else { router.navigate(path) } }
        case "forward":
            dialog = try await input(router) { router.forward() }
        case "back":
            dialog = try await input(router) { router.traverseGuarded(-1, user: true) { router.back() } } // (the system's back: navigate listeners first)
        case "dismiss": // a swipe down on the sheet presented last: a modal route's (back past it) or an overlay's
            dialog = try await input(router) {
                guard let document = router.screen?.document else { return }
                // an overlay presented over the route sheet (a confirmation inside the modal) goes first
                if let o = document.overlays.topmostDepth, o > document.routeSheets.topmostDepth ?? 0 { return document.overlays.dismissTopmost() }
                if !document.routeSheets.dismissTopmost() { document.overlays.dismissTopmost() }
            }
        case "reload":
            await NNDevClient.shared?.reload() // automation runs in dev mode only (over the companion socket)
            try await settle(router, content: true)
        case "logs":
            return ["entries": NNDevLog.shared.entries(since: params["since"].map(number))]
        case "trace": // layers frame by frame around an optional tap (NNAnimationTrace)
            let screen = try topScreen(router)
            let trace = NNAnimationTrace(document: screen.document, watch: params["watch"] as? [String: String] ?? [:])
            trace.begin()
            if let t = params["tap"] as? [String: Any] { _ = try await tap(router, t) } // a dialog it opens shows in the frames
            // `taps: [{target…}], gap`: clicks `gap` ms apart without waiting for what each starts (an interruption)
            for (i, t) in (params["taps"] as? [[String: Any]] ?? []).enumerated() {
                if i > 0 { try await Task.sleep(nanoseconds: UInt64(number(params["gap"] ?? 100) * 1_000_000)) }
                let (screen, el) = try target(router, t)
                screen.document.setPressed(el, true)
                screen.document.setPressed(el, false)
                screen.document.click(el)
            }
            // `press: {target…, hold}`: a finger held on the element `hold` ms (pointerdown … pointerup, then the click),
            // as NNDocumentView's touches send them (Motion's whileTap)
            if let p = params["press"] as? [String: Any] {
                let (screen, el) = try target(router, p)
                let document = screen.document
                _ = await asTask { document.setPressed(el, true); document.pointer(.down, at: el, payload: ["buttons": 1]) }
                try await Task.sleep(nanoseconds: UInt64(number(p["hold"] ?? 300) * 1_000_000))
                _ = await asTask {
                    document.setPressed(el, false)
                    document.pointer(.up, at: el, payload: [:])
                    if document.pointer(.tap, at: el, payload: [:]) { document.click(el) }
                }
            }
            try await Task.sleep(nanoseconds: UInt64(number(params["ms"] ?? 900) * 1_000_000))
            return trace.end()
        case "film": // `{tap?, times: [ms], wait?, scale?}`: the window's layer clock is stopped before the tap, so every
            // animation the tap starts begins at that instant; each screenshot (JPEG) shows them `times` later
            guard let window = keyWindow else { throw Failure(message: "no key window") }
            let paused = window.layer.convertTime(CACurrentMediaTime(), from: nil)
            window.layer.speed = 0
            window.layer.timeOffset = paused
            defer { window.layer.speed = 1; window.layer.timeOffset = 0; window.layer.beginTime = 0 }
            if let t = params["tap"] as? [String: Any] { _ = try await tap(router, t) } // a dialog it opens shows in the frames
            try await Task.sleep(nanoseconds: UInt64(number(params["wait"] ?? 300) * 1_000_000)) // starting styles end a frame later
            var shots: [String] = []
            for t in (params["times"] as? [Any] ?? [0]).map(number) {
                window.layer.timeOffset = paused + t / 1000
                CATransaction.flush()
                shots.append(try screenshot(scale: params["scale"].map(number), jpeg: 0.9))
            }
            return ["jpegs": shots]
        // Inspector (SPEC §13; Inspector/): records for agents, DOM and overlay for the companion's DevTools server
        case "inspect":
            let screen = try topScreen(router)
            return await NNInspector.inspect(try await inspected(router, screen, params), in: screen)
        case "dom":
            return try dom(try topScreen(router), params)
        case "focus": // keyboard focus and live regions (DOM/NNFocus, DOM/NNLiveRegions): `{announce?, key?: "Tab" | "Enter" | " ",
            // shift?}` → the focused element, its states, the Tab order, and what live regions announced since the last call
            let screen = try topScreen(router)
            if let on = params["announce"] as? Bool { NNLiveRegions.forced = on }
            if let key = params["key"] as? String {
                if key == "Tab" { NNFocus.move(screen.document, forward: params["shift"] as? Bool != true) }
                else { _ = NNFocus.key(key, shift: params["shift"] as? Bool == true, in: screen.document) }
            }
            try await Task.sleep(for: .milliseconds(150)) // the events' handlers and a layout pass
            screen.document.flush()
            defer { NNLiveRegions.log = [] }
            return NNFocus.describe(screen.document).merging(["announced": NNLiveRegions.log, "route": screen.route]) { a, _ in a }
        case "a11y": // the page's accessibility tree as NNAccessibility.dump prints it (Kotlin prints the same)
            let screen = try topScreen(router)
            return ["route": screen.route, "tree": NNAccessibility.dump(screen.document)]
        case "box":
            let screen = try topScreen(router)
            guard let box = NNInspectorStyles.boxModel(try located(router, screen, params), in: screen.document) else {
                throw Failure(message: "the node has no box")
            }
            return box.json
        case "highlight":
            let screen = try topScreen(router)
            let el = params["hide"] as? Bool == true ? nil : try located(router, screen, params)
            NNInspectorView.shared.highlight(el, in: screen)
        case "outline": // the dev button's Highlight (Dev/NNHighlight): `{on?, tap?: [x, y]}` → its counts, labels and card
            // `probe`: frame timing and outline lag (Dev/NNFrameProbe); the numbers since it started come back as `probe`
            let probe = NNFrameProbe.shared.stats
            if let on = params["probe"] as? Bool { NNFrameProbe.shared.set(on) }
            if let on = params["on"] as? Bool { NNHighlight.shared.set(on) }
            try await Task.sleep(for: .milliseconds(150)) // the shims' JS answer and a layout pass
            if let tap = (params["tap"] as? [Any])?.map(number), tap.count == 2 { NNHighlight.shared.explain(at: CGPoint(x: tap[0], y: tap[1])) }
            NNHighlight.shared.refresh()
            return NNHighlight.shared.info.merging(["probe": probe]) { a, _ in a }
        case "inspector":
            if let observe = params["observe"] as? Bool { NNInspector.observing = observe }
            if let pick = params["pick"] as? Bool { pick ? NNInspectorView.shared.start() : NNInspectorView.shared.close() }
            if let tap = (params["tap"] as? [Any])?.map(number), tap.count == 2 { NNInspectorView.shared.pick(at: CGPoint(x: tap[0], y: tap[1])) }
            if params["parent"] as? Bool == true { NNInspectorView.shared.selectParent() }
            if let dy = params["scroll"].map(number) { NNInspectorView.shared.scrollPanel(by: dy) }
            if params["open"] as? Bool == true { NNInspectorView.shared.openSelected() } // the panel's </> button
            if params["copy"] as? Bool == true { NNInspectorView.shared.copySelected() } // its copy button
            if let copied = params["copied"] as? [String: Any] { NNInspectorView.shared.copied(copied["error"] as? String) } // the companion's answer
        default:
            throw Failure(message: "unknown method \(method)")
        }
        var result: [String: Any] = ["ok": true, "route": router.top?.route ?? ""]
        if let dialog { result["dialog"] = dialog }
        return result
    }

    // MARK: - Input as tasks, dialogs

    /// Runs `action` as a task, then waits for the page to settle; returns early with the dialog's info when the
    /// action opened alert()/confirm()/prompt() (the action finishes once it is answered).
    private static func input(_ router: NNRouter, content: Bool = false, _ action: @escaping () -> Void) async throws -> [String: Any]? {
        if let dialog = await asTask(action) { return dialog }
        try await settle(router, content: content)
        return NNWebDialog.current?.json // opened meanwhile (from a timer the action started)
    }

    /// `action` from a run-loop block; resumes when it returned or when a dialog it opened is on screen (also if the
    /// task is dropped with its engine: a reload while it waited behind a dialog).
    private static func asTask(_ action: @escaping () -> Void) async -> [String: Any]? {
        await withCheckedContinuation { (c: CheckedContinuation<[String: Any]?, Never>) in
            let reply = TaskReply(c)
            reply.observer = NotificationCenter.default.addObserver(forName: NNWebDialog.didOpen, object: nil, queue: nil) { [weak reply] note in
                reply?.send(note.userInfo as? [String: Any] ?? [:])
            }
            NNEventLoop.afterEvent {
                action()
                reply.send(nil)
            }
        }
    }

    /// Used on the main thread only (the observer's queue is nil: posted from NNWebDialog on main).
    private final class TaskReply: @unchecked Sendable {
        private var resume: ((Bool, [String: Any]?) -> Void)?
        var observer: NSObjectProtocol?
        init(_ c: CheckedContinuation<[String: Any]?, Never>) { resume = { _, dialog in c.resume(returning: dialog) } }
        /// `done(acted, dialog)`: once (`acted` false: the action did nothing, a web page without the island runtime)
        init(_ done: @escaping (Bool, [String: Any]?) -> Void) { resume = done }
        func send(_ dialog: [String: Any]?, acted: Bool = true) {
            if let observer { NotificationCenter.default.removeObserver(observer) }
            observer = nil
            resume?(acted, dialog)
            resume = nil
        }
        deinit {
            if let observer { NotificationCenter.default.removeObserver(observer) }
            resume?(true, nil)
        }
    }

    /// After answering a dialog (`opened` dialogs so far, `depth` open): the answered one animates out, then the JS
    /// that opened it continues; a dialog it opens next is returned as soon as it is up.
    private static func settleDialog(_ router: NNRouter, opened: Int, depth: Int) async throws -> [String: Any]? {
        let deadline = Date().addingTimeInterval(10)
        while NNWebDialog.opened == opened, NNWebDialog.depth >= depth, Date() < deadline {
            try await Task.sleep(for: .milliseconds(16))
        }
        if NNWebDialog.opened > opened, let open = NNWebDialog.current { return open.json }
        try await settle(router, content: false)
        return nil
    }

    // MARK: - tree

    /// `{route, source, renderedAt, history: [{route, entry, depth}], nodes: [{id, tag, text?, className?, href?, frame?, events?, island?, islandHandle?, table?, virtual?,
    /// native?, children}]}`; frames are window points `[x, y, w, h]`; `table`/`virtual`: how a table sized its columns
    /// and how many rows of a virtual list are built; `native`: material decisions and declared `--native-*` values.
    private static func tree(_ router: NNRouter, visibleOnly: Bool) throws -> [String: Any] {
        guard let top = router.top else { throw Failure(message: "no page") }
        let screen = try topScreen(router)
        let window = screen.view.window?.bounds ?? .zero
        let elements = indexed(screen)
        let ids = Dictionary(uniqueKeysWithValues: elements.map { (ObjectIdentifier($0.el), $0.id) })
        var frames: [ObjectIdentifier: CGRect] = [:]
        for (_, el) in elements { frames[ObjectIdentifier(el)] = frame(of: el, in: screen) }
        let included: (NNElement) -> Bool = { el in
            !visibleOnly || frames[ObjectIdentifier(el)]?.intersects(window) == true
        }
        /// Element children that are part of the output (for visibleOnly, the nearest included descendants).
        func children(_ el: NNElement) -> [String] {
            el.flowChildren.filter { !$0.isText }.flatMap { c in included(c) ? [ids[ObjectIdentifier(c)]!] : children(c) }
        }
        #if DEBUG
        let pushHints = NNPushHint.hints(in: screen) // a layout's element: `native.push` (Inspector/NNPushHint)
        #endif
        let nodes: [[String: Any]] = elements.filter { included($0.el) }.map { id, el in
            var node: [String: Any] = ["id": id, "tag": el.tag, "children": children(el)]
            if let text = text(of: el) { node["text"] = text }
            if !el.className.isEmpty { node["className"] = el.className }
            if let testid = el.props["data-testid"]?.string { node["testid"] = testid }
            if let href = el.href { node["href"] = href }
            if let f = frames[ObjectIdentifier(el)] {
                node["frame"] = [f.minX, f.minY, f.width, f.height].map { ($0 * 10).rounded() / 10 }
            }
            if let events = el.props["$events"]?.array?.compactMap(\.string), !events.isEmpty { node["events"] = events }
            if let island = el.island {
                node["island"] = island.client.modulePath ?? island.client.id
                if let handle = NNIslandsRuntime.shared.islandHandle(el, in: screen) { node["islandHandle"] = handle }
            }
            if let table = el.box?.table { node["table"] = table.inspection }
            if let list = el.virtual { node["virtual"] = list.inspection }
            if let native = native(of: el) { node["native"] = native }
            #if DEBUG
            if let hint = pushHints[ObjectIdentifier(el)] {
                var native = node["native"] as? [String: String] ?? [:]
                native["push"] = hint
                node["native"] = native
            }
            #endif
            // SPEC §10.1: how an overlay is presented and why (`native.presentation`), and its state (`overlay`)
            if el.tag == "nn-overlay", let overlay = screen.document.overlays.inspection(el) {
                node["overlay"] = overlay
                var native = node["native"] as? [String: String] ?? [:]
                native["presentation"] = overlay["presentation"] as? String
                node["native"] = native
            }
            if let web = screen.document.hostedView(for: el) as? NNWebIslandView { node["web"] = web.automationInfo } // WebIslands/
            if let control = NNForms.control(el, in: screen.document) {
                node["value"] = control.value
                if control is NNCheckControl { node["checked"] = control.checked }
            }
            return node
        }
        // SPEC §10.4: the history, each entry with how it was opened and the depth of the segment it swapped
        let history = router.pages.map(router.historyInfo) // modal routes: their slot and nextUrl
        var result: [String: Any] = ["route": top.route, "source": top.source.rawValue, "nodes": nodes, "history": history,
                                     "js": NNIslandsRuntime.shared.agentInfo]
        if let dialog = NNWebDialog.current { result["dialog"] = dialog.json } // alert/confirm/prompt waiting for `dialog`
        if let renderedAt = top.renderedAt { result["renderedAt"] = renderedAt }
        if !router.revalidations.isEmpty { result["revalidations"] = router.revalidations } // OTA checks of bundled pages
        if let tabs = router.tabs { result["tabs"] = router.tabsInfo(tabs) } // next-native/tab-bar (SPEC §10.0 item 5)
        if let documents = router.documentsInfo { result["documents"] = documents } // NNDocumentStack
        let sheets = screen.document.routeSheets.inspection
        if !sheets.isEmpty { result["routeSheets"] = sheets } // modal routes (Presentation/NNRouteSheet)
        #if DEBUG
        if let dev = NNDevClient.shared {
            result["dev"] = dev.devInfo // the dev button (Dev/NNDevOverlay)
            if let text = dev.devInfo["text"] as? String, !text.isEmpty { result["overlay"] = text } // its panel's errors, as Android's
        }
        #endif
        return result
    }

    /// Elements of the top page in document order with their automation ids.
    private static func indexed(_ screen: NNScreenController) -> [(id: String, el: NNElement)] {
        var out: [(id: String, el: NNElement)] = []
        func walk(_ el: NNElement) {
            guard !el.isText else { return }
            out.append(("n\(out.count)", el))
            el.flowChildren.forEach(walk) // ::before / ::after boxes too (tag "::before", "::after")
        }
        if let root = screen.document.root { walk(root) }
        return out
    }

    /// Union of the element's boxes or line pieces in window coordinates; `display: contents` → its children's.
    private static func frame(of el: NNElement, in screen: NNScreenController) -> CGRect? {
        let view = screen.document.view
        let own = screen.document.frames(of: el).map { view.convert($0, to: nil) }
        let rects = own.isEmpty ? el.children.filter { !$0.isText }.compactMap { frame(of: $0, in: screen) } : own
        return rects.isEmpty ? nil : rects.dropFirst().reduce(rects[0]) { $0.union($1) }
    }

    /// SPEC §10 decisions with their reasons (`material: "backdrop (backdrop-filter: blur(12px))"`) and the
    /// `--native-*` values the element declares (inherited ones show on the ancestor that declares them).
    private static func native(of el: NNElement) -> [String: String]? {
        guard let s = el.style else { return nil }
        var out = s.native.filter { el.parent?.style?.native[$0.key] != $0.value }
        if s.material != .none { out["material"] = s.material.summary }
        return out.isEmpty ? nil : out
    }

    /// Text for elements that own text (a direct text child) or act on taps; whitespace collapsed.
    private static func text(of el: NNElement) -> String? {
        if el.tag == "input", let label = buttonLabel(el) { return label }
        let ownsText = el.children.contains { $0.isText && !($0.text ?? "").allSatisfy(\.isWhitespace) }
        guard ownsText || el.tag == "a" || el.tag == "button" || el.props["$events"] != nil else { return nil }
        let text = el.textContent.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return text.isEmpty ? nil : text
    }

    /// An `<input type=submit|button|reset>`'s label: its value, else the browser's default ("Submit", "Reset").
    private static func buttonLabel(_ el: NNElement) -> String? {
        let type = el.props["type"]?.string?.lowercased() ?? ""
        guard ["submit", "button", "reset"].contains(type) else { return nil }
        let value = (el.props["value"]?.string ?? ["submit": "Submit", "reset": "Reset"][type] ?? "")
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return value.isEmpty ? nil : value
    }

    // MARK: - Inspector

    /// `{nodeId}` (DevTools), `{x, y}` (window points), `{pick: true}` (the next tap in inspect mode), else `{id}` / `{text}`.
    private static func inspected(_ router: NNRouter, _ screen: NNScreenController, _ params: [String: Any]) async throws -> NNElement {
        if params["pick"] as? Bool == true {
            let picked: NNElement? = await withCheckedContinuation { c in NNInspectorView.shared.start { c.resume(returning: $0) } }
            guard let picked else { throw Failure(message: "inspect mode was closed before an element was picked") }
            return picked
        }
        return try located(router, screen, params)
    }

    private static func located(_ router: NNRouter, _ screen: NNScreenController, _ params: [String: Any]) throws -> NNElement {
        if let nodeId = params["nodeId"] {
            guard let el = NNInspector.element(nodeId: Int(number(nodeId)), in: screen.document) else {
                throw Failure(message: "no node \(nodeId) on \(screen.route)")
            }
            return el
        }
        if let x = params["x"], let y = params["y"] {
            guard let el = NNInspector.element(at: CGPoint(x: number(x), y: number(y)), in: screen) else {
                throw Failure(message: "nothing at \(x), \(y)")
            }
            return el
        }
        return try target(router, params).1
    }

    /// DevTools' DOM: `{depth?}` the document; `{nodeId, depth?}` a subtree; `{path: nodeId}` the ancestors with their
    /// children; `{nodes: [nodeId]}` each node with its children (the companion diffs them for live updates);
    /// `{x, y}` the node there and its path.
    private static func dom(_ screen: NNScreenController, _ params: [String: Any]) throws -> [String: Any] {
        let document = screen.document
        let depth = params["depth"].map { Int(number($0)) } ?? 1
        let find = { (id: Any) throws -> NNElement in
            guard let el = NNInspector.element(nodeId: Int(number(id)), in: document) else { throw Failure(message: "no node \(id)") }
            return el
        }
        if let nodes = params["nodes"] as? [Any] {
            return ["route": screen.route, "nodes": nodes.compactMap { id -> [String: Any]? in
                Int(number(id)) == 1 ? NNInspector.document(screen, depth: 1) : (try? find(id)).map { NNInspector.domNode($0, depth: 1) }
            }]
        }
        if let id = params["path"] {
            let el = try find(id)
            return ["node": NNInspector.domNode(el, depth: 0), "path": NNInspector.path(to: el)]
        }
        if let x = params["x"], let y = params["y"] {
            guard let el = NNInspector.element(at: CGPoint(x: number(x), y: number(y)), in: screen) else { throw Failure(message: "nothing at \(x), \(y)") }
            return ["node": NNInspector.domNode(el, depth: 0), "path": NNInspector.path(to: el)]
        }
        if let id = params["nodeId"], Int(number(id)) != 1 { return NNInspector.domNode(try find(id), depth: depth) }
        return NNInspector.document(screen, depth: depth)
    }

    // MARK: - Input

    /// `{id}` (`n12`, `@n12`) or `{text}`: exact text first, then the innermost element containing it.
    private static func target(_ router: NNRouter, _ params: [String: Any]) throws -> (NNScreenController, NNElement) {
        let screen = try topScreen(router)
        let elements = indexed(screen)
        if let id = params["id"].map({ "\($0)" }) {
            let key = id.hasPrefix("@") ? String(id.dropFirst()) : id
            guard let el = elements.first(where: { $0.id == key || $0.id == "n" + key })?.el else {
                throw Failure(message: "no element \(id) on \(screen.route)")
            }
            return (screen, el)
        }
        if let slot = params["slot"] as? String { // `data-slot`
            guard let el = elements.first(where: { $0.el.props["data-slot"]?.string == slot })?.el else {
                throw Failure(message: "no element with data-slot \"\(slot)\" on \(screen.route)")
            }
            return (screen, el)
        }
        if let testid = params["testid"] as? String { // `data-testid`
            guard let el = elements.first(where: { $0.el.props["data-testid"]?.string == testid })?.el else {
                throw Failure(message: "no element with data-testid \"\(testid)\" on \(screen.route)")
            }
            return (screen, el)
        }
        guard let wanted = params["text"] as? String else { throw Failure(message: "pass id, slot, testid or text") }
        let needle = wanted.lowercased()
        let texts = elements.map { ($0.el, text(of: $0.el)?.lowercased() ?? "") }
        guard let el = innermost(texts.filter { $0.1 == needle }.map(\.0))
                ?? innermost(texts.filter { $0.1.contains(needle) }.map(\.0)) else {
            throw Failure(message: "no element with text \"\(wanted)\" on \(screen.route)")
        }
        return (screen, el)
    }

    /// The first match (document order), or its deepest matching descendant.
    private static func innermost(_ matches: [NNElement]) -> NNElement? {
        guard var best = matches.first else { return nil }
        for el in matches.dropFirst() where el.closest({ $0 === best }) != nil { best = el }
        return best
    }

    /// Scrolls the element into view, then clicks what a finger at its center would hit (or the element itself
    /// when something else covers that point). The click runs as a task (see the top).
    private static func tap(_ router: NNRouter, _ params: [String: Any]) async throws -> [String: Any]? {
        if let x = params["x"], let y = params["y"] { // a point in window coordinates (DevTools' screencast): what is there
            let screen = try topScreen(router)
            let point = CGPoint(x: number(x), y: number(y))
            // UIKit's chrome around a presented sheet or popover (the dimming view): a finger there dismisses it
            if let p = NNInspector.presented(at: point, in: screen), p.outside {
                return try await input(router) { p.controller.outsideTapped() }
            }
            // a web island's page there (in its box or its overlay layer): the page's tap at that point
            if let page = webPage(at: point, in: screen.view.window), let dialog = try await pageTap(router, page.webView, page.at) {
                return dialog.isEmpty ? nil : dialog
            }
            // nothing there (the page below its content): what a finger presses there (an open overlay's outside press);
            // nothing when a native view over the page takes the finger (the dev pill, a tab bar)
            guard let el = NNInspector.element(at: point, in: screen)
                    ?? screen.document.pressedBelowContent(hit: NNInspector.fingerHit(at: point, in: screen.view.window)) else { return nil }
            return try await input(router) {
                screen.document.setPressed(el, true)
                screen.document.setPressed(el, false)
                let local = screen.document.view.convert(point, from: nil) // document coordinates, as for taps by id
                screen.document.click(el, payload: ["x": local.x, "y": local.y])
            }
        }
        // text / testid in a web island's page when the native page has no exact match (or names the island itself)
        let native = Result { try target(router, params) }
        let exact: Bool = {
            guard case .success(let (_, el)) = native, el.tag != "nn-web" else { return false }
            return params["text"].map { "\($0)".lowercased() == text(of: el)?.lowercased() } ?? true
        }()
        if params["text"] != nil || params["testid"] != nil, !exact, let found = try await webTarget(router, params) {
            let dialog = try await pageTap(router, found.webView, found.at)
            return dialog?.isEmpty == false ? dialog : nil
        }
        let (screen, el) = try native.get()
        let document = screen.document
        // inside an overlay (a sheet, a popover, a menu's parts) or a modal route's sheet (a parallel slot laid out there):
        // not in the page's scroll view, clicked directly
        if el.closest({ $0.tag == "nn-overlay" || ($0.tag == NNSegments.tag && $0.style?.display == "none") }) != nil {
            return try await input(router) {
                document.setPressed(el, true)
                document.setPressed(el, false)
                document.click(el)
            }
        }
        let rect = frame(of: el, in: screen).map { document.view.convert($0, from: nil) } // document coordinates
        if let rect { screen.scrollView.scrollRectToVisible(document.view.convert(rect, to: screen.scrollView), animated: false) }
        let center = rect.map { CGPoint(x: $0.midX, y: $0.midY) }
        let hit = center.flatMap(document.element(at:))
        let clicked = hit.flatMap { h in h.closest { $0 === el } != nil ? h : nil } ?? el
        return try await input(router) {
            document.setPressed(clicked, true)
            document.setPressed(clicked, false)
            document.click(clicked, payload: center.map { ["x": $0.x, "y": $0.y] } ?? [:])
        }
    }

    // MARK: - Web islands

    /// The web island page under a window point (its WKWebView, in the page's box or its overlay layer) and the point in it.
    private static func webPage(at point: CGPoint, in window: UIWindow?) -> (webView: UIView, at: CGPoint)? {
        guard let window, let cls = NSClassFromString("WKWebView") else { return nil }
        var view = window.hitTest(point, with: nil)
        while let v = view, !v.isKind(of: cls) { view = v.superview }
        guard let webView = view, webView.superview is NNWebIslandView || webView.superview is NNWebOverlayHost else { return nil }
        return (webView, webView.convert(point, from: window))
    }

    /// The element `{text}` / `{testid}` names in the top page's web islands (document order; island.js `find`),
    /// scrolled into view: its page and its centre there.
    private static func webTarget(_ router: NNRouter, _ params: [String: Any]) async throws -> (webView: UIView, at: CGPoint)? {
        let screen = try topScreen(router)
        let query = (params["testid"] as? String).map { ["testid": $0] } ?? ["text": params["text"] as? String ?? ""]
        guard let json = (try? JSONSerialization.data(withJSONObject: query)).flatMap({ String(data: $0, encoding: .utf8) }) else { return nil }
        for (_, el) in indexed(screen) where el.tag == "nn-web" {
            guard let webView = (screen.document.hostedView(for: el) as? NNWebIslandView)?.webView, webView.window != nil else { continue }
            let found = await withCheckedContinuation { c in NNWebKit.result(webView, "__nnWebIsland.find", json) { c.resume(returning: $0 as? [String: Any]) } }
            guard let f = found, let x = f["x"] as? Double, let y = f["y"] as? Double, let w = f["width"] as? Double, let h = f["height"] as? Double else { continue }
            var rect = CGRect(x: x, y: y, width: w, height: h)
            if webView.isDescendant(of: screen.scrollView) {
                let own = NNWebKit.scrollView(of: webView), before = own.contentOffset.y
                screen.scrollView.scrollRectToVisible(webView.convert(rect, to: screen.scrollView), animated: false)
                // an island scrolling with the page (NNWebIslandView.scrollViewport) scrolled its document as far: where
                // the element is once the page's own scroll position is the new one (the tap's elementFromPoint runs there)
                let expected = y - (own.contentOffset.y - before)
                var tries = 0
                while own.contentOffset.y != before, tries < 60 {
                    tries += 1
                    try? await Task.sleep(nanoseconds: 16_000_000)
                    let now = await withCheckedContinuation { c in NNWebKit.result(webView, "__nnWebIsland.find", json) { c.resume(returning: $0 as? [String: Any]) } }
                    guard let n = now, let nx = n["x"] as? Double, let ny = n["y"] as? Double else { break }
                    rect.origin = CGPoint(x: nx, y: ny)
                    if abs(ny - expected) < 1 { break }
                }
            }
            return (webView, CGPoint(x: rect.midX, y: rect.midY))
        }
        return nil
    }

    /// A tap at a point of a web island's page (island.js `touch`: what Mobile Safari fires for a finger's tap); nil when
    /// the page has no island runtime there (not tapped), `[:]` when tapped, a dialog it opened.
    private static func pageTap(_ router: NNRouter, _ webView: UIView, _ point: CGPoint) async throws -> [String: Any]? {
        let outcome: (tapped: Bool, dialog: [String: Any]?) = await withCheckedContinuation { c in
            let reply = TaskReply { c.resume(returning: ($0, $1)) }
            reply.observer = NotificationCenter.default.addObserver(forName: NNWebDialog.didOpen, object: nil, queue: nil) { [weak reply] note in
                reply?.send(note.userInfo as? [String: Any] ?? [:])
            }
            NNWebKit.result(webView, "window.__nnWebIsland?.touch", Double(point.x), Double(point.y)) { value in
                reply.send(nil, acted: value as? Bool == true)
            }
        }
        guard outcome.tapped else { return nil }
        if let dialog = outcome.dialog { return dialog }
        try await settle(router, content: false)
        return NNWebDialog.current?.json ?? [:]
    }

    /// Bubbles named events from `el` through the screen's island host (inputs: `{value}` payloads).
    private static func dispatch(_ names: [String], to el: NNElement, in screen: NNScreenController, payload: [String: Any]) {
        for name in names {
            var e: NNElement? = el
            while let cur = e {
                if screen.document(screen.document, dispatch: name, to: cur, payload: payload).contains(.stopPropagation) { break }
                e = cur.parent
            }
        }
    }

    // MARK: - Screenshot

    private static func screenshot(scale: Double?, jpeg quality: Double? = nil, rect: CGRect? = nil) throws -> String {
        guard let window = keyWindow else { throw Failure(message: "no key window") }
        let format = UIGraphicsImageRendererFormat()
        // at most the screen's own scale: a scale of 50 would allocate gigabytes (MCP and HTTP pass it through)
        format.scale = scale.flatMap { $0 > 0 ? min(CGFloat($0), window.screen.scale) : nil } ?? window.screen.scale
        // every window the app shows, bottom to top, as the screen composites them: the page's, the toasts' (NNToastLayer),
        // alert()'s, the keyboard's
        let windows = (window.windowScene?.windows ?? [window]).enumerated()
            .filter { rect == nil || !($0.element is NNDevWindow) }
            .filter { !$0.element.isHidden && $0.element.alpha > 0 && !$0.element.bounds.isEmpty }
            .sorted { ($0.element.windowLevel.rawValue, $0.offset) < ($1.element.windowLevel.rawValue, $1.offset) }.map(\.element)
        let area = rect.map { $0.intersection(window.bounds) } ?? window.bounds
        guard !area.isEmpty else { throw Failure(message: "the rect is off screen") }
        // (a sheet in the app's own window: with its view hidden UIKit's dimming still covers the page)
        guard rect == nil || !NNDevErrorWeb.covers(window) else { throw Failure(message: "Next's error overlay covers the page") }
        let image = UIGraphicsImageRenderer(bounds: area, format: format).image { _ in
            for w in windows {
                w.drawHierarchy(in: w.frame.offsetBy(dx: -window.frame.minX, dy: -window.frame.minY), afterScreenUpdates: true)
            }
        }
        guard let data = quality.map({ image.jpegData(compressionQuality: min(max($0, 0.1), 1)) }) ?? image.pngData() else {
            throw Failure(message: "image encoding failed")
        }
        return data.base64EncodedString()
    }

    private static var keyWindow: UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow)
    }

    private static func windowSize() -> [Double] {
        [Double(keyWindow?.bounds.width ?? 0), Double(keyWindow?.bounds.height ?? 0)]
    }

    // MARK: - Helpers

    private static func topScreen(_ router: NNRouter) throws -> NNScreenController {
        guard let screen = router.top?.screen else { throw Failure(message: "the page has no content yet") }
        return screen
    }

    /// Waits (≤ 10 s) until no push/pop animation runs and, with `content`, until the top page has content.
    private static func settle(_ router: NNRouter, content: Bool) async throws {
        let deadline = Date().addingTimeInterval(10)
        try await Task.sleep(for: .milliseconds(16)) // a push or pop starts its transition on the next turn
        while router.isTransitioning || (content && (router.top?.payload == nil || router.top?.source == .loading)) {
            guard Date() < deadline else { throw Failure(message: "timed out waiting for \(router.top?.route ?? "the page")") }
            try await Task.sleep(for: .milliseconds(16))
        }
    }

    private static func number(_ value: Any) -> Double {
        (value as? NSNumber)?.doubleValue ?? Double("\(value)") ?? 0
    }
}
#endif

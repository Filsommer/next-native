// The native half of forms.js and actions.js, installed on `__nn` of every islands engine (NNIslandsRuntime):
//   __nn.formOp(op, viewId, argJSON) -> resultJSON     DOM-like access to form controls rendered by islands (and
//                                                      "slot": the server children a web island is given)
//   __nn.callServer(callId, requestJSON)              Server Actions; settled with __nnServerDone(callId, ok, json)
// and `__nnSubmitForm`, through which a submitted island form gives its function action to React.

import JavaScriptCore
import UIKit
import yoga

enum NNFormsBridge {
    // A server list can destroy a row and recreate it with a new number on the next scroll.
    // Keep HTML-ID lookup for it so an existing reference can still reveal the row.
    static func hasStableNode(_ el: NNElement) -> Bool {
        el.parent?.closest { $0.virtual?.buildsChildren == true } == nil
    }

    private static weak var engine: NNJSEngine?

    static func install(_ engine: NNJSEngine) {
        NNBridgeThread.onMain { [weak engine] in self.engine = engine } // read on main (installed on the launch thread)
        // Islands call these on the main thread; module code evaluated on the JS launch thread (top-level code,
        // __nnPreload) may too: form ops then find nothing, Server Actions start on the main thread.
        let op: @convention(block) (String, Int, String) -> String = { name, id, arg in
            // what native draws of motion's `$mv` beyond number maps (shims/motion.js nativeDraws; DOM/NNDrag, NNMotionScroll)
            if name == "motionDraws" { return "rotate units" }
            if name == "documentEvents" { // the document / window listeners' native events (dom-element.js syncDocumentEvents), from any thread
                let names = Set((try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String] ?? [])
                let set = { MainActor.assumeIsolated { NNIslandsRuntime.shared.documentEvents = names } }
                NNBridgeThread.onMain(set)
                return ""
            }
            return NNBridgeThread.read {
                MainActor.assumeIsolated { formOp(name, id, arg) }
            } ?? ""
        }
        let callServer: @convention(block) (Int, String) -> Void = { [weak engine] callId, request in
            let call = {
                MainActor.assumeIsolated {
                    NNServerActions.call(request) { ok, result in NNEventLoop.afterEvent { engine?.call("__nnServerDone", [callId, ok, result]) } }
                }
            }
            NNBridgeThread.onMain(call)
        }
        engine.install("__nn", ["formOp": op, "callServer": callServer])
    }

    /// Lets React run the form's (or its submitter's) function action; false when it has none.
    static func submitToJS(form: NNElement, submitter: NNElement?, entries: [NNFormEntry]) -> Bool {
        guard let engine, let json = NNModuleRegistry.json(entries.map(\.json)) else { return false }
        return engine.call("__nnSubmitForm", [form.id, submitter?.id ?? 0, json], as: .int32) == 1
    }

    /// A JS-rendered element (ids are unique across screens) and its document.
    @MainActor
    private static func lookup(_ id: Int) -> (NNElement, NNDocument)? {
        for page in NNAppShell.router?.pages ?? [] {
            if let document = page.screen?.document, let el = document.element(id) { return (el, document) }
        }
        return nil
    }

    /// innerHTML / outerHTML of an island's element (`id`), a page element getElementById found (`domId`: the top page's
    /// first, as "elementById" finds it) or document-lite's <html> / <body> (`root`): `{"html": …}`; for <html>,
    /// `{"start": its start tag, "body": <body>'s outerHTML}` (web/document.js puts the head between them).
    @MainActor
    private static func html(_ id: Int, _ arg: String) -> String {
        let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
        let outer = args["outer"] as? Bool == true
        var found: (NNElement, NNDocument)?
        if id != 0 {
            found = lookup(id).map { (NNIslandScreen.lentChild($0.0) ?? $0.0, $0.1) }
        } else if let domId = args["domId"] as? String {
            found = (NNAppShell.router?.pages ?? []).reversed().lazy.compactMap { page in
                page.screen.flatMap { s in s.document.scriptElement(withId: domId).map { ($0, s.document) } }
            }.first
        } else if let root = args["root"] as? String, let d = NNAppShell.router?.pages.last?.screen?.document, let html = d.root {
            let body = html.children.first { $0.tag == "body" }
            if root == "html", html.tag == "html" {
                return NNModuleRegistry.json(["start": NNHTMLSerializer.startTag(html), "body": body.map { NNHTMLSerializer.outer($0, images: d.images) } ?? "<body></body>"]) ?? ""
            }
            found = (body ?? html, d)
        }
        guard let (el, document) = found else { return "" }
        let html = outer ? NNHTMLSerializer.outer(el, images: document.images) : NNHTMLSerializer.inner(el, images: document.images)
        return NNModuleRegistry.json(["html": html]) ?? ""
    }

    /// An SVG element's getBBox: what it draws in its own user space; an outer `<svg>` (its own box): the union of its
    /// shapes, as Chrome's. Kotlin: NNFormsBridge.bbox (lockstep).
    @MainActor static func bbox(_ el: NNElement) -> CGRect {
        let view = el.tag == "svg" && el.box != nil ? el.box?.hostedView as? NNInlineSVGView : NNInlineSVGView.of(el)
        return view?.drawnBounds(of: el, own: true) ?? .zero
    }

    @MainActor
    private static func formOp(_ op: String, _ id: Int, _ arg: String) -> String {
        defer { NNIslandsRuntime.shared.afterFormOp(op) }
        if op == "slot" { return NNIslandsRuntime.shared.serverTree(id) } // a web island's server children (web-proxy.js)
        // a Server Action's request goes out / its call settled (actions.js): prefetch requests wait (NNActionHold)
        if op == "actionStarted" { NNAppShell.router?.prefetcher.actionStarted(); return "" }
        if op == "actionSettled" { NNAppShell.router?.prefetcher.actionSettled(revalidated: id == 1); return "" }
        if op == "activeElement" { // DOM/NNFocus; a slot's lent child (a server trigger focus went back to): the slot
            guard let f = NNAppShell.router?.pages.last?.screen?.document.focusedElement else { return "0" }
            return String((NNIslandScreen.slot(showing: f) ?? f).id)
        }
        if op == "elementById" { // document.getElementById of an element no island rendered (web/document.js): the top page's first
            if id != 0 { // An existing handle reads its current HTML id without a selector walk.
                guard let document = NNAppShell.router?.pages.last?.screen?.document, let el = document.element(id),
                      document.isConnected(el) else { return "" }
                return NNModuleRegistry.json(["htmlId": el.props["id"]?.string ?? ""]) ?? ""
            }
            guard let id = (try? JSONSerialization.jsonObject(with: Data(arg.utf8), options: .fragmentsAllowed)) as? String else { return "" }
            for page in (NNAppShell.router?.pages ?? []).reversed() {
                if let el = page.screen?.document.scriptElement(withId: id) {
                    return NNModuleRegistry.json(["tag": el.tag, "node": el.id, "stable": hasStableNode(el)]) ?? ""
                }
            }
            return ""
        }
        if op == "query" { // document.querySelector(All) by a selector other than #id (web/document.js pageQuery): the top page's elements
            guard let document = NNAppShell.router?.pages.last?.screen?.document, let root = document.root else { return "[]" }
            if id != 0 {
                guard let target = document.element(id) else { return "[]" }
                return NNModuleRegistry.json(queryRows(root, target: target)) ?? "[]"
            }
            let need = arg.isEmpty ? nil : ((try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any])?["any"] as? [[String: Any]]
            return NNModuleRegistry.json(queryRows(root, need: need)) ?? "[]"
        }
        if op == "topmost" { // document.getElementById of an id several islands rendered (web/document.js): the top page's first
            // in its tree (not parked: a segment navigation keeps the page it left in the same document, detached)
            let ids = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [Int] ?? []
            for page in (NNAppShell.router?.pages ?? []).reversed() {
                guard let document = page.screen?.document, let root = document.root else { continue }
                if let id = ids.first(where: { id in
                    guard var e = document.element(id) else { return false }
                    while let p = e.parent { e = p }
                    return e === root
                }) { return String(id) }
            }
            return "0"
        }
        if id == 0, op == "scrollIntoView" || op == "rect" { // a page element getElementById found (web/document.js), by its id
            let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
            guard let domId = args["domId"] as? String, let (el, document) = (NNAppShell.router?.pages ?? []).reversed().lazy.compactMap({ page in
                page.screen.flatMap { s in s.document.scriptElement(withId: domId).map { ($0, s.document) } }
            }).first else { return "" }
            document.flushForRead()
            if op == "rect" { return NNModuleRegistry.json(geometry(el, in: document)) ?? "" }
            let behavior = args["behavior"] as? String
            scrollIntoView(el, in: document, block: args["block"] as? String ?? "start", inline: args["inline"] as? String ?? "nearest",
                           smooth: behavior == "smooth" ? true : behavior == "instant" ? false : nil)
            return ""
        }
        if id == 0, op == "style" || op == "customProperty" { // document-lite's <html> / <body> (web/computed-style.js): the top page's
            let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
            let el: NNElement, document: NNDocument
            if let domId = args["domId"] as? String { // a page element getElementById found (no island rendered it), as "elementById" finds it
                guard let (e, d) = (NNAppShell.router?.pages ?? []).reversed().lazy.compactMap({ page in
                    page.screen.flatMap { s in s.document.scriptElement(withId: domId).map { ($0, s.document) } }
                }).first else { return "" }
                (el, document) = (e, d)
            } else {
                guard let d = NNAppShell.router?.pages.last?.screen?.document, let html = d.root else { return "" }
                el = args["root"] as? String == "body" ? html.children.first { $0.tag == "body" } ?? html : html
                document = d
            }
            document.flushForRead()
            if op == "style" { return NNModuleRegistry.json(computedStyle(el)) ?? "" }
            return NNModuleRegistry.json(document.customProperty(el, args["name"] as? String ?? "")) ?? ""
        }
        if op == "head" || op == "setTitle" { // document.head / document.title (web/document.js): the top page's head
            guard let screen = NNAppShell.router?.pages.last?.screen else { return "" }
            if op == "setTitle", let text = (try? JSONSerialization.jsonObject(with: Data(arg.utf8), options: .fragmentsAllowed)) as? String {
                screen.head = NNHeadItem.settingTitle(text, in: screen.head)
            }
            return NNModuleRegistry.json(NNHeadItem.json(screen.head)) ?? ""
        }
        if op == "slotSegments" { // next/navigation's useSelectedLayoutSegments(slot) (shims/next-navigation.js): `id` is the island's screen
            let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
            return NNModuleRegistry.json(NNIslandsRuntime.shared.slotSegments(screen: id, depth: args["depth"] as? Int ?? 0, slot: args["slot"] as? String ?? "")) ?? "[]"
        }
        if op == "styleCascade" || op == "runtimeSheets" { // run-time stylesheets (web/document.js, web/sheets.js): the app's style table
            guard let styles = NNAppShell.router?.bundle?.styles else { return "" }
            if op == "styleCascade" { return styles.cascade.flatMap { NNModuleRegistry.json($0) } ?? "" }
            NNStyleTable.lastRuntimeSheets = arg
            if styles.setRuntimeSheets(arg) { NNDocument.runtimeSheetsChanged(styles) }
            return ""
        }
        if op == "page" || op == "pageScrollTo" { return NNAppShell.router?.pages.last?.screen.map { page(op, $0, arg) } ?? "" } // web/window.js
        if op == "rects" { return rects(arg) } // IntersectionObserver's targets in one call (web/observers.js)
        if op == "sizes" { return sizes(arg) } // ResizeObserver's targets in one call (web/observers.js)
        if op == "measureText" { return measureText(arg) } // document-lite's measuring <span> (web/document.js measureElement)
        if op == "elementAt" { return elementAt(arg) } // document.elementFromPoint (web/document.js)
        if op == "html" { return html(id, arg) } // innerHTML / outerHTML read (forms.js, web/document.js; DOM/NNHTMLSerializer)
        guard let (found, document) = lookup(id) else { return "" }
        if op == "refreshed" { (document.delegate as? NNScreenController)?.endPullRefresh(owner: id); return "" } // next-native/refresh
        if op == "motionDrag" { // useDragControls (shims/motion.js): start / stop / cancel the element's drag (DOM/NNDrag)
            let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
            let drawn = document.drag.control(found, args["op"] as? String ?? "") // (yield: the values it stopped at, "v<id>" their velocities)
            let speed = document.drag.yieldVelocities.filter { drawn[$0.key] != nil }.map { ("v\($0.key)", $0.value) }
            return drawn.isEmpty ? "" : "{" + (drawn.map { ("\($0.key)", $0.value) } + speed).map { "\"\($0.0)\":\($0.1)" }.joined(separator: ",") + "}"
        }
        // a ref to a JS `nn-slot` (asChild over server children) stands for the element it shows, as the clone is in a DOM
        let el = NNIslandScreen.lentChild(found) ?? found
        if op == "style" {
            document.flushForRead()
            if let prop = spacingArgs[arg] {
                return NNModuleRegistry.json(el.style?[prop].number.map { NNStyleTable.shortNumber($0) + "px" } ?? "") ?? ""
            }
            return NNModuleRegistry.json(computedStyle(el)) ?? ""
        }
        // isConnected needs the committed tree even when layout is pending.
        if op == "rect", arg == "3" { return document.isConnected(el) ? #"{"connected":true}"# : #"{"connected":false}"# }
        if op == "rect", arg == "1" || arg == "2" {
            document.flushForRead()
            if arg == "2" { return NNModuleRegistry.json(boxDimensions(el, in: document)) ?? "" }
            return NNModuleRegistry.json(geometry(el, in: document, boundsOnly: true)) ?? ""
        }
        // A batched commit already created controls, but a mounted select still has
        // its old options until sync. Focus, picker and player commands need views in
        // the hierarchy. Plain text value/caret access uses the control directly.
        switch op {
        case "state", "set", "validationMessage":
            if el.tag == "select" { document.flushForRead() }
        case "rect", "bbox", "customProperty", "scrollIntoView", "scrollTo", "focus",
             "select", "showPicker", "click", "entries", "reportField", "validateForm",
             "requestSubmit", "submit", "reset", "media", "lottie":
            document.flushForRead()
        default: break
        }
        let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
        let control = NNForms.control(el, in: document)
        let submitter = (args["submitter"] as? Int).flatMap(lookup)?.0
        switch op {
        case "state":
            guard let control else { return "" }
            var state: [String: Any] = ["value": control.value, "checked": control.checked, "indeterminate": control.indeterminate]
            if let s = control.selection { state["selectionStart"] = s.lowerBound; state["selectionEnd"] = s.upperBound }
            if let select = control as? NNSelectControl { state["selected"] = select.selectedIndices } // forms.js options
            return NNModuleRegistry.json(state) ?? ""
        case "set":
            if let v = args["value"] as? String { control?.value = v; NNForms.statesMayChange(el, in: document) }
            if let i = args["indeterminate"] as? Bool { control?.indeterminate = i }
            if let c = args["checked"] as? Bool { control?.checked = c; NNForms.statesMayChange(el, in: document) }
            if let i = args["selected"] as? [Int] { (control as? NNSelectControl)?.setSelected(i) }
        case "focus":
            NNEventLoop.scriptFocus { NNFocus.focus(el, in: document, visible: args["focusVisible"] as? Bool, scroll: args["preventScroll"] as? Bool != true) } // focus / blur fire inside the call (Chrome)
        case "blur": NNEventLoop.scriptFocus { NNFocus.blur(document, el) }
        case "select": NNEventLoop.scriptFocus { control?.select() }
        case "setSelection": control?.setSelection(args["start"] as? Int ?? 0, args["end"] as? Int ?? 0)
        case "form": return String(NNForms.form(of: el, in: document)?.id ?? 0)
        case "currentSrc": return NNModuleRegistry.json(["url": el.tag == "img" ? document.imageURL(el) ?? "" : ""]) ?? "" // forms.js resolves it
        case "image": return NNModuleRegistry.json(el.imageRequest?.json ?? ["complete": document.imageURL(el) == nil, "width": 0, "height": 0]) ?? "" // DOM/NNImageEvents (not synced yet: loading)
        case "entries": return NNModuleRegistry.json(NNForms.entries(el, submitter: submitter, in: document).map(\.json)) ?? "[]"
        case "files": return NNModuleRegistry.json(((control as? NNFileControl)?.files ?? []).map(\.json)) ?? "[]" // input.files
        case "showPicker": return control?.showPicker() == true ? "true" : "false"
        case "click": document.click(el, scripted: true); return "true" // el.click() (forms.js)
        case "validationMessage": // forms.js validity / validationMessage: the built-in message (forms.js adds the custom one)
            // and the ValidityState flag of the constraint it fails (exact-rules: forms.js never reads the text)
            let error = NNForms.builtInError(el, form: NNForms.form(of: el, in: document), in: document)
            return NNModuleRegistry.json(["message": error?.message ?? "", "flag": error?.flag ?? ""]) ?? ""
        case "setCustomValidity": // setCustomValidity(message): `:invalid`, a submit's validation and bubble follow it
            let message = args["message"] as? String ?? ""
            el.customValidity = message.isEmpty ? nil : message
            NNForms.statesMayChange(el, in: document)
        case "reportField": // reportValidity() of an invalid field whose invalid event no listener cancelled (forms.js): the bubble
            if let message = NNForms.validationMessage(el, form: NNForms.form(of: el, in: document), in: document) { NNForms.report(message, for: el, in: document) }
        case "validateForm": // form.checkValidity() / reportValidity() (`report`)
            return NNForms.validate(el, report: args["report"] as? Bool == true, in: document) ? "true" : "false"
        case "requestSubmit": NNForms.submit(el, submitter: submitter, in: document)
        case "submit": NNForms.submit(el, submitter: nil, in: document, requested: false)
        case "reset": NNForms.reset(el, in: document)
        case "rect": return NNModuleRegistry.json(geometry(el, in: document)) ?? ""
        case "attributes": // a page element's setAttribute / removeAttribute / toggleAttribute (web/document.js pageQuery): its props
            let changes = args.mapValues { v -> NNValue? in (v as? String).map(NNValue.string) }
            document.setProps(el, changes)
            document.setNeedsFlush()
        case "bbox": // an SVG element's getBBox (forms.js)
            let r = bbox(el)
            return NNModuleRegistry.json(["x": r.minX, "y": r.minY, "width": r.width, "height": r.height]) ?? ""
        case "customProperty": // getComputedStyle(el).getPropertyValue("--x") (web/computed-style.js)
            return NNModuleRegistry.json(document.customProperty(el, args["name"] as? String ?? "")) ?? ""
        case "topLayer": return NNModuleRegistry.json(document.topLayer.op(el, args)) ?? "" // dialog, popover, details (forms.js)
        case "media": // <video>/<audio> (forms.js; DOM/NNMedia); canPlayType answers for any element
            if let m = document.media(for: el) { return NNModuleRegistry.json(m.op(args)) ?? "" }
            return NNModuleRegistry.json(["result": NNMedia.canPlayType(args["type"] as? String ?? "")]) ?? ""
        case "lottie": return NNModuleRegistry.json(NNLottieHost.op(el, document, args)) ?? "" // shims/lottie-player.js (DOM/NNLottieHost)
        case "scrollIntoView": // every scroll view around it (overflow boxes, the page) brings it to `block` / `inline`
            let behavior = args["behavior"] as? String
            scrollIntoView(el, in: document, block: args["block"] as? String ?? "start", inline: args["inline"] as? String ?? "nearest", smooth: behavior == "smooth" ? true : behavior == "instant" ? false : nil)
        case "scrollTo": // scrollTop/scrollLeft =, scrollTo(): an overflow box's offsets, clamped
            scrollTo(el, in: document, x: args["x"] as? Double, y: args["y"] as? Double, behavior: args["behavior"] as? String,
                     duration: args["duration"] as? Double ?? 0, by: args["by"] as? Bool ?? false)
        default: break
        }
        return ""
    }

    /// The shown page's scroll position (web/window.js: window.scrollX/scrollY, the root's scrollTop…, scrollTo/scrollBy):
    /// "page" → {x, y, maxX, maxY, below} in CSS px (the offset from the top of the safe-area viewport, as getBoundingClientRect
    /// counts it, the scroll range, and what shows in the home indicator's band of a page that rests there: NNPageBand.fits); "pageScrollTo" {x?, y?, behavior} scrolls it there, clamped to the range (a
    /// snapping page: to the nearest snap position), smooth for "smooth" or for "auto" when the root has
    /// `scroll-behavior: smooth`, as Chrome. A layout is forced first (the range of content just rendered).
    /// Android: NNFormsBridge.kt page (lockstep).
    @MainActor
    static func page(_ op: String, _ screen: NNScreenController, _ arg: String) -> String {
        let document = screen.document, scroll = screen.scrollView
        document.flushForRead()
        let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
        if op == "pageScrollTo", let y = args["y"] as? Double { // a list's rows up to there measured first (virtual-lists-on-demand)
            document.revealRows(to: CGFloat(y) - scroll.adjustedContentInset.top + scroll.bounds.height, in: scroll)
        }
        let inset = scroll.adjustedContentInset
        let maxX = max(scroll.contentSize.width + inset.left + inset.right - scroll.bounds.width, 0)
        let maxY = max(scroll.contentSize.height + inset.top + inset.bottom - scroll.bounds.height, 0)
        let o = scroll.contentOffset
        let at = CGPoint(x: o.x + inset.left, y: o.y + inset.top)
        guard op == "pageScrollTo" else { return NNModuleRegistry.json(["x": at.x, "y": at.y, "maxX": maxX, "maxY": maxY,
                                                                                       "below": max(document.contentSize.height - scroll.contentSize.height, 0)]) ?? "" }
        let x = min(max((args["x"] as? Double).map { CGFloat($0) } ?? at.x, 0), maxX), y = min(max((args["y"] as? Double).map { CGFloat($0) } ?? at.y, 0), maxY)
        let to = NNScrollSnap.snapped(scroll, page: document.root?.style, CGPoint(x: x - inset.left, y: y - inset.top), by: args["by"] as? Bool ?? false)
        guard to != o else { return "" }
        let behavior = args["behavior"] as? String
        scroll.setContentOffset(to, animated: behavior == "smooth" || (behavior != "instant" && scrollsSmoothly(document.root)))
        return ""
    }

    /// The elements under `root` in document order, through the native wrappers (NNElement.wrapperTags), as [id, tag,
    /// parent's index (-1: none), scalar props]: what JS matches a selector against (formOp "query", web/document.js
    /// pageQuery). `need`: what the selector's subject asks of an element (web/document.js queryNeed: per selector of the
    /// list a tag, attribute names, classes): only the elements that have all of one are listed, with their ancestors (the
    /// combinators JS matches go up only). The whole page was serialized for every query: ~64 ms of the main thread per
    /// `document.querySelector('[data-theme-lock="dark"]')` on Edge's signed-in workspace, in each render of its theme
    /// readers (edge-signed-in-load). Android: NNFormsBridge.kt queryRows (lockstep).
    static func queryRows(_ root: NNElement, need: [[String: Any]]? = nil, target: NNElement? = nil) -> [[Any]] {
        var rows: [[Any]] = []
        // Decode the JSON arrays once, not once per element visited by each reader.
        let subjects = need?.map { (tag: $0["t"] as? String, attrs: $0["a"] as? [String] ?? [], classes: $0["c"] as? [String] ?? []) } ?? []
        let all = subjects.isEmpty || subjects.contains { $0.tag == nil && $0.attrs.isEmpty && $0.classes.isEmpty }
        func admits(_ el: NNElement) -> Bool {
            all || subjects.contains { n in
                if let t = n.tag, t != el.tag { return false }
                for a in n.attrs where el.props[a] == nil { return false }
                if n.classes.isEmpty { return true }
                guard case .string(let names)? = el.props["className"] ?? el.props["class"] else { return false }
                return n.classes.allSatisfy { names.contains($0) } // (a substring: never fewer than the class tokens JS matches)
            }
        }
        func emit(_ el: NNElement, _ up: Int) -> Int {
            var props: [String: Any] = [:]
            for (k, v) in el.props {
                switch v { case .string(let s): props[k] = s; case .number(let n): props[k] = n; case .bool(let b): props[k] = b; default: break }
            }
            rows.append([el.id, el.tag, up, props])
            return rows.count - 1
        }
        // A held server node needs only its own row and its ancestors. Detached entries use the
        // last values JS observed, even if a different page now has the same HTML id.
        if let target {
            var chain: [NNElement] = [], next: NNElement? = target
            while let el = next {
                if !NNElement.wrapperTags.contains(el.tag) { chain.append(el) }
                if el === root {
                    var up = -1
                    for item in chain.reversed() { up = emit(item, up) }
                    return rows
                }
                next = el.parent
            }
            return []
        }
        var path: [(el: NNElement, row: Int)] = [] // the elements above (wrappers left out), their row once listed (-1: not yet)
        func walk(_ el: NNElement) {
            let listed = !NNElement.wrapperTags.contains(el.tag)
            if listed {
                var row = -1
                if admits(el) {
                    // its ancestors not listed yet first, in order (above a listed one, all are)
                    var k = path.count
                    while k > 0, path[k - 1].row < 0 { k -= 1 }
                    var up = k > 0 ? path[k - 1].row : -1
                    for i in k..<path.count { path[i].row = emit(path[i].el, up); up = path[i].row }
                    row = emit(el, up)
                }
                path.append((el, row))
            }
            for c in el.children where !c.isText { walk(c) }
            if listed { path.removeLast() }
        }
        walk(root)
        return rows
    }

    /// getComputedStyle (forms.js): the resolved values of the properties libraries read to adapt to a box (a toast's
    /// line height, whether it is shown), as a browser serializes them; forms.js gives "" for the others.
    /// Android: NNFormsBridge.kt computedStyle (lockstep).
    @MainActor
    static func computedStyle(_ el: NNElement) -> [String: String] {
        guard let s = el.style else { return [:] }
        func css(_ v: Double) -> String { v == v.rounded() && abs(v) < 1e15 ? String(Int64(v)) : String(v) }
        let px = { (v: Double) in css(v) + "px" }
        return [
            "display": el.isHidden ? "none" : s.listItem ? "list-item" : s.display,
            "position": s[.position].keyword ?? "static",
            "visibility": s[.visibility].keyword ?? "visible",
            "opacity": css(s[.opacity].number ?? 1),
            "font-family": s[.fontFamily].keyword ?? "system",
            "text-align": s[.textAlign].keyword ?? "start",
            "font-size": px(s.fontSize),
            "font-weight": css(s.fontWeight),
            "line-height": s.lineHeightPx.map(px) ?? "normal",
            "letter-spacing": s[.letterSpacing].number.map(px) ?? "normal",
            // one per background-image layer, the list repeated (as Chrome: `fixed, fixed` for two images)
            "background-attachment": (0..<max(1, s[.backgroundImage].list?.count ?? 1)).map { NNBackgroundImages.attachment(s, $0) }.joined(separator: ", "),
            // (next-conformance-11, Next's app-css specs: computed colours as Chrome writes them)
            "color": NNStyleTable.rgbText(s.color),
            "background-color": NNStyleTable.rgbText(s[.backgroundColor].color ?? .clear),
        ].merging(boxSides(s)) { a, _ in a }
    }

    private static let spacing: [(String, NNProp)] = [("padding-top", .paddingTop), ("padding-right", .paddingRight), ("padding-bottom", .paddingBottom),
            ("padding-left", .paddingLeft), ("margin-top", .marginTop), ("margin-right", .marginRight), ("margin-bottom", .marginBottom), ("margin-left", .marginLeft)]
    private static let spacingArgs = Dictionary(uniqueKeysWithValues: spacing.map { ("\"\($0.0)\"", $0.1) })

    /// padding-* / margin-* in px (a percentage, resolved by Chrome against the containing block, and `auto` read "");
    /// border-*-width (0 without a border style, as Chrome computes it) and box-sizing: what a library sizing a box from
    /// its content adds (react-textarea-autosize's rows, shims/react-textarea-autosize.js).
    private static func boxSides(_ s: NNComputedStyle) -> [String: String] {
        var out = Dictionary(uniqueKeysWithValues: spacing.compactMap { name, p in s[p].number.map { (name, NNStyleTable.shortNumber($0) + "px") } })
        let borders: [(String, NNProp, NNProp)] = [("top", .borderTopWidth, .borderTopStyle), ("right", .borderRightWidth, .borderRightStyle),
            ("bottom", .borderBottomWidth, .borderBottomStyle), ("left", .borderLeftWidth, .borderLeftStyle)]
        for (side, width, style) in borders {
            let none = ["none", "hidden"].contains(s[style].keyword ?? "none")
            out["border-\(side)-width"] = NNStyleTable.shortNumber(none ? 0 : s[width].number ?? 0) + "px"
        }
        out["box-sizing"] = s[.boxSizing].keyword ?? "content-box"
        return out
    }

    /// Element.scrollIntoView (CSSOM View §3.2; element.focus(), a fragment navigation: NNRouter.scrollToFragment): every
    /// scrolling box around `el`, inner to outer (overflow boxes, then the page), scrolls for the element's border box
    /// outset by its scroll-margin to take `block` / `inline` (start | center | end | nearest) in its scrollport (the
    /// padding box, the page's safe area) inset by its scroll-padding (the page's top: pagePaddingTop, below the status
    /// bar with viewport-fit=cover; the screen's NNPageScrollView only, not an overlay's); the inline axis of a `direction: rtl` box starts
    /// at its right. Each scroll moves the element in the ones further out (cmdk's `block: "nearest"` on the selected
    /// item scrolls its list, then the page, as Chrome's). `smooth` nil: as each scroll container's `scroll-behavior`
    /// says (CSSOM View's "auto"). A carousel's viewport is left to its carousel. `part`: a rect inside the element's
    /// border box instead of all of it (a web island's focused control, CSS px from its top left). Android:
    /// NNFormsBridge.kt (lockstep).
    @MainActor
    static func scrollIntoView(_ el: NNElement, in document: NNDocument, block: String = "start", inline: String = "nearest", smooth: Bool? = nil, part: CGRect? = nil, rowPrepared: Bool = false) {
        // one space for the element and every scrollport: the topmost view's (the window's; without one, as in the DOM
        // suite, convert(_:to: nil) would stay in each view's own coordinates)
        var root: UIView = document.view
        while let up = root.superview { root = up }
        if !rowPrepared { document.buildRow(around: el) }
        let unbuilt = unbuiltRow(el, in: document) // a virtual list's row out of its window: where the list puts it
        guard var r = unbuilt.map({ root.convert($0.frame, from: $0.view) }) ?? frame(of: el, in: document, to: root) else { return }
        if let part { r = part.offsetBy(dx: r.minX, dy: r.minY) }
        func px(_ s: NNComputedStyle?, _ p: NNProp) -> CGFloat { CGFloat(s?[p].number ?? 0) }
        let target = el.style
        r = CGRect(x: r.minX - px(target, .scrollMarginLeft), y: r.minY - px(target, .scrollMarginTop),
                   width: r.width + px(target, .scrollMarginLeft) + px(target, .scrollMarginRight),
                   height: r.height + px(target, .scrollMarginTop) + px(target, .scrollMarginBottom))
        let owner = NNDocument.boxOwner(of: el) // an inline element: from its nearest box
        var view: UIView? = unbuilt?.view ?? (owner === el ? el.boxView?.superview : owner?.boxView)
        while let cur = view {
            view = cur.superview
            if cur is NNClipView, let inner = cur.superview as? NNBoxView, inner.contentHost === cur { // overflow: hidden
                let a = inner.scriptAxes
                guard a.x || a.y else { continue }
                let s = inner.box?.owner?.style
                // the scrollport: the clip host is the padding box (`hidden` takes no overflow-clip-margin)
                let port = root.convert(cur.bounds, from: cur).inset(by: UIEdgeInsets(top: px(s, .scrollPaddingTop), left: px(s, .scrollPaddingLeft),
                                                                                    bottom: px(s, .scrollPaddingBottom), right: px(s, .scrollPaddingRight)))
                let o = inner.scriptOffset
                let d = CGPoint(x: a.x ? NNScrollMath.delta(r.minX, r.maxX, port: port.minX, port.maxX, align: inline, flip: s?.isRTL == true) : 0,
                                y: a.y ? NNScrollMath.delta(r.minY, r.maxY, port: port.minY, port.maxY, align: block) : 0)
                guard inner.scrollByScript(to: CGPoint(x: o.x + d.x, y: o.y + d.y), animated: smooth ?? scrollsSmoothly(inner.box?.owner), in: document) else { continue }
                let to = inner.scriptOffset
                r = r.offsetBy(dx: o.x - to.x, dy: o.y - to.y)
                continue
            }
            guard let scroll = cur as? UIScrollView, !(scroll is UITextView) else { continue }
            let inner = (scroll.superview as? NNBoxView).flatMap { $0.contentHost === scroll ? $0 : nil }
            if inner?.carousel != nil { continue }
            // Building the target above can grow the scrollable range. Let the host
            // apply its pending content size before clamping the destination.
            if let inner, inner.contentExtent != scroll.contentSize { inner.layoutIfNeeded() }
            let box = inner?.box, owner = box?.owner ?? document.root
            let ownerStyle = inner == nil ? document.root?.style : owner?.style
            let inset = scroll.adjustedContentInset
            // the scrollport in window coordinates: an overflow box's padding box (its scroll view is its border box; an
            // RTL box's contentInset.left is its leftward scroll range, not an inset), the page's safe area
            var port = root.convert(scroll.bounds, from: scroll)
            if let box {
                let e = { (edge: YGEdge) in CGFloat(YGNodeLayoutGetBorder(box.yoga, edge)) }
                port = port.inset(by: UIEdgeInsets(top: e(.top), left: e(.left), bottom: e(.bottom), right: e(.right)))
            } else {
                port = port.inset(by: inset)
            }
            // the screen's page scroll view only: an overlay's (a sheet, a presented route) is not the page (Android:
            // a sheet reveals itself, without the page's padding)
            port = port.inset(by: UIEdgeInsets(top: scroll is NNPageScrollView ? pagePaddingTop(document) : px(ownerStyle, .scrollPaddingTop), left: px(ownerStyle, .scrollPaddingLeft),
                                               bottom: px(ownerStyle, .scrollPaddingBottom), right: px(ownerStyle, .scrollPaddingRight)))
            let o = scroll.contentOffset
            let dy = NNScrollMath.delta(r.minY, r.maxY, port: port.minY, port.maxY, align: block)
            let dx = NNScrollMath.delta(r.minX, r.maxX, port: port.minX, port.maxX, align: inline, flip: ownerStyle?.isRTL == true)
            // within the scroll range (an RTL box's starts left of 0: contentInset.left)
            let minX = -inset.left, maxX = max(scroll.contentSize.width + inset.right - scroll.bounds.width, minX)
            let minY = -inset.top, maxY = max(scroll.contentSize.height + inset.bottom - scroll.bounds.height, minY)
            // a snap container comes to rest on the snap position nearest (CSS Scroll Snap 1, as Chrome)
            let to = NNScrollSnap.snapped(scroll, page: inner == nil ? document.root?.style : nil, CGPoint(x: min(max(o.x + dx, minX), maxX), y: min(max(o.y + dy, minY), maxY)))
            guard to != o else { continue }
            scriptScroll(scroll, to: to, smooth: smooth ?? scrollsSmoothly(owner))
            r = r.offsetBy(dx: o.x - to.x, dy: o.y - to.y) // where the element is once it has (setContentOffset animated: later)
        }
    }

    /// The page's scroll-padding-top as scrollIntoView uses it (a fragment's target, a focused field): a length or a
    /// percentage (of the viewport) is the author's, from the page's top edge as a browser's scrollport; `auto`, the
    /// initial value ("UA-determined", CSS Scroll Snap 1 §4.1), is the top safe area of a `viewport-fit=cover` page
    /// (env(safe-area-inset-top): the status bar, the cutout; 0 otherwise, the scroll view's adjusted inset has it), so
    /// the target lands below the status bar instead of behind it, as under a browser's toolbar.
    /// Android: NNFormsBridge.kt (lockstep).
    @MainActor
    static func pagePaddingTop(_ document: NNDocument) -> CGFloat {
        switch document.root?.style?[.scrollPaddingTop] {
        case .number(let n)?: return CGFloat(n)
        case .percent(let p)?: return CGFloat(document.env.height * p / 100)
        default: return CGFloat(document.env.safeArea.first ?? 0)
        }
    }

    /// Next 16.4's scroll after a navigation (layout-router `InnerScrollHandler`; Android: NNFormsBridge.kt segmentScroll,
    /// lockstep): of the segments the navigation rendered (`segment` and the `children` segments nested in it) the deepest
    /// whose first-level boxes (its content's top elements, through `display: contents` wrappers) have one decides, as
    /// React runs the deepest handler's layout effect first: their smallest top in the viewport (fixed and sticky ones
    /// counted, as `getClientRects`) at the page's offset stays when it is between the root's scroll-padding-top and the
    /// viewport's bottom; else the page goes to its top and, when that does not show it either, the first of them that is
    /// neither fixed nor sticky scrolls into view (block start, every scroll container around it). Instant (Next turns
    /// smooth scrolling off for it); the horizontal offset stays. False when none has a box yet (a later layout tries
    /// again, as Next's handler runs on each commit).
    /// `startY`: the page offset to start from (the page left's: the same document on the web, clamped to the new
    /// one's range as a browser clamps it), nil: where it is; `keep` (`scroll: false`): only that.
    @MainActor
    static func segmentScroll(_ segment: NNElement, in document: NNDocument, page scroll: UIScrollView, startY: CGFloat? = nil, keep: Bool = false) -> Bool {
        var root: UIView = document.view
        while let up = root.superview { root = up }
        var levels = [segment]
        while let inner = nestedSegment(in: levels[levels.count - 1]) { levels.append(inner) }
        for level in levels.reversed() {
            let boxes = firstLevelElements(level).filter { frame(of: $0, in: document, to: root) != nil }
            guard !boxes.isEmpty else { continue }
            let inset = scroll.adjustedContentInset
            if let startY {
                let maxY = max(scroll.contentSize.height + inset.bottom - scroll.bounds.height, -inset.top)
                let y = min(max(startY, -inset.top), maxY)
                if abs(scroll.contentOffset.y - y) > 0.25 { scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: y), animated: false) }
            }
            if keep { return true }
            guard let top = boxes.compactMap({ frame(of: $0, in: document, to: root)?.minY }).min() else { return true }
            let portTop = root.convert(scroll.bounds, from: scroll).minY + inset.top
            let decision = NNScrollMath.segmentScroll(top: Double(top - portTop), offset: Double(scroll.contentOffset.y + inset.top),
                                                      padding: document.root?.style?[.scrollPaddingTop].number ?? 0, viewport: Double(document.env.height))
            guard decision > 0 else { return true }
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: -inset.top), animated: false)
            if decision == 2, let el = boxes.first(where: { !["fixed", "sticky"].contains($0.style?[.position].keyword ?? "") }) {
                scrollIntoView(el, in: document, block: "start", inline: "nearest", smooth: false)
            }
            return true
        }
        return false
    }

    /// The first `children` segment boundary below `el` (the next deeper segment).
    private static func nestedSegment(in el: NNElement) -> NNElement? {
        for c in el.children where !c.isText {
            if c.tag == NNSegments.tag { if NNSegments.isChildrenSlot(c.props) { return c }; continue }
            if let found = nestedSegment(in: c) { return found }
        }
        return nil
    }

    /// What a Fragment around `el`'s content reaches first: its element children, those of `display: contents` ones (a
    /// segment boundary, an island) in their place.
    private static func firstLevelElements(_ el: NNElement) -> [NNElement] {
        el.children.flatMap { c -> [NNElement] in c.isText ? [] : c.style?.display == "contents" ? firstLevelElements(c) : [c] }
    }

    /// A key the focused element left unused (keydown not prevented, no default action of its own): Chrome scrolls the
    /// nearest scroll container around it that can still move that way, the page last (also from the fixed layer), smoothly: an arrow 40 px, a
    /// page key (Space, Shift-Space) the scrollport less 40 px (at least 87.5 % of it), Home / End to the top / bottom. A carousel's viewport and
    /// `overflow: hidden` boxes do not take keys. False when none moved. Android: NNFormsBridge.kt keyScroll (lockstep).
    /// Key scrolls glide (Chrome's smooth keyboard scrolling); the DOM suite, whose process draws no frames, lands them.
    @MainActor static var animatesKeyScroll = true
    @MainActor
    static func keyScroll(_ key: String, from el: NNElement, in document: NNDocument) -> Bool {
        func step(_ s: UIScrollView) -> Bool {
            let i = s.adjustedContentInset
            let lo = CGPoint(x: -i.left, y: -i.top)
            let hi = CGPoint(x: max(s.contentSize.width + i.right - s.bounds.width, lo.x), y: max(s.contentSize.height + i.bottom - s.bounds.height, lo.y))
            let port = s.bounds.height - i.top - i.bottom, page = max(port * 0.875, port - 40, 1)
            var o = s.contentOffset
            switch key {
            case "ArrowUp": o.y -= 40
            case "ArrowDown": o.y += 40
            case "ArrowLeft": o.x -= 40
            case "ArrowRight": o.x += 40
            case "PageUp": o.y -= page
            case "PageDown": o.y += page
            case "Home": o.y = lo.y
            case "End": o.y = hi.y
            default: return false
            }
            o = CGPoint(x: min(max(o.x, lo.x), hi.x), y: min(max(o.y, lo.y), hi.y))
            guard abs(o.x - s.contentOffset.x) >= 0.5 || abs(o.y - s.contentOffset.y) >= 0.5 else { return false } // at its end
            s.setContentOffset(o, animated: animatesKeyScroll)
            return true
        }
        var owner: NNElement? = el // an inline element: from its nearest box
        while let e = owner, e.box == nil { owner = e.parent }
        var view: UIView? = owner?.boxView
        let fixed = view?.isDescendant(of: document.fixedView) == true
        while let cur = view {
            view = cur.superview
            if let s = cur as? UIScrollView, !(s is UITextView), s.isScrollEnabled, (s.superview as? NNBoxView)?.carousel == nil, step(s) { return true }
        }
        // a fixed element's scroll container is the viewport (Chrome scrolls the page from a fixed bar's link)
        if fixed, let page = NNScreenController.of(document)?.scrollView { return step(page) }
        return false
    }

    /// scrollTop/scrollLeft =, scrollTo() of an overflow box (forms.js "scrollTo"): its offsets, clamped; `behavior`
    /// "smooth", or "auto" under the box's `scroll-behavior: smooth`, animates (Chrome). Android: NNFormsBridge.kt scrollTo.
    @MainActor
    static func scrollTo(_ el: NNElement, in document: NNDocument, x: Double?, y: Double?, behavior: String? = nil, duration: Double = 0, by: Bool = false) {
        // "smooth", or "auto" (scrollTop =) under scroll-behavior: smooth, animates (Chrome; Android: NNFormsBridge.kt scrollTo)
        let smooth = behavior == "smooth" || (behavior != "instant" && scrollsSmoothly(el))
        if let view = el.box?.view, view.contentHost is NNClipView { // overflow: hidden (script-scrolled only)
            let o = view.scriptOffset
            view.scrollByScript(to: CGPoint(x: x.map { CGFloat($0) } ?? o.x, y: y.map { CGFloat($0) } ?? o.y), animated: smooth, in: document)
            return
        }
        guard let host = el.box?.view.contentHost as? UIScrollView else { return }
        if let carousel = el.box?.view.carousel, let v = (carousel.config.vertical ? y : x) {
            carousel.scrollTo(CGFloat(v), duration: CGFloat(duration)) // logical; Embla's scroll body
            return
        }
        // past the old range (content that grew in the same commit: a chat's sent turn made as tall as the list, then
        // scrolled to its top): the content's new size first, as NNDocument.setScrollTop does (NNBoxView.layoutSubviews
        // sets it later; clamped against the old size the offset fell short: ai-sdk-chat-video)
        // a list's rows up to there are measured first, so the rows shown there are a browser's (virtual-lists-on-demand)
        if let y { document.revealRows(to: CGFloat(y) + host.bounds.height, in: host) }
        if let y, CGFloat(y) > host.contentSize.height - host.bounds.height, let v = el.box?.view { host.contentSize = v.contentExtent }
        #if NN_EXPERIMENTAL_JS_WORKER
        var o = reportedOffset(host)
        #else
        var o = host.contentOffset
        #endif
        if let x { o.x = min(max(CGFloat(x), -host.adjustedContentInset.left), max(host.contentSize.width - host.bounds.width, 0)) } // rtl: negative
        if let y { o.y = min(max(CGFloat(y), 0), max(host.contentSize.height - host.bounds.height, 0)) }
        // a snap container rests on a snap position (a chat's list glides to a sent message when smooth)
        scriptScroll(host, to: NNScrollSnap.snapped(host, o, by: by), smooth: smooth)
    }

    /// A script's scroll (scrollTop =, scrollTo, scrollIntoView) of a scroll view. One landing in the keyboard's resize
    /// animation (`interactive-widget=resizes-content`: a chat pinning its end as the keyboard shrinks the list) moves
    /// with the rest of it, as the scroll view's frame does, not to the new offset at once (NNScreenController.keyboardMove).
    @MainActor
    static func scriptScroll(_ scroll: UIScrollView, to: CGPoint, smooth: Bool) {
        #if NN_EXPERIMENTAL_JS_WORKER
        if lift?.scroll === scroll { lift = nil }
        #endif
        if !smooth, let move = NNScreenController.keyboardMove(around: scroll) {
            UIView.animate(withDuration: move.duration, delay: 0, options: move.options) { scroll.contentOffset = to }
        } else { scroll.setContentOffset(to, animated: smooth) }
    }

    /// The scroll container `el` (the root for the page) has `scroll-behavior: smooth`. As in Chrome the page decides:
    /// its `@media (prefers-reduced-motion: reduce)` rule (the system setting) turns it off.
    static func scrollsSmoothly(_ el: NNElement?) -> Bool { el?.style?[.scrollBehavior].keyword == "smooth" }

    /// The union of the element's boxes in window coordinates (`display: contents`: its children's).
    @MainActor
    private static func frame(of el: NNElement, in document: NNDocument, to root: UIView? = nil) -> CGRect? {
        let own = document.frames(of: el).map { root?.convert($0, from: document.view) ?? document.view.convert($0, to: nil) }
        let rects = own.isEmpty ? el.children.filter { !$0.isText }.compactMap { frame(of: $0, in: document, to: root) } : own
        return rects.isEmpty ? nil : rects.dropFirst().reduce(rects[0]) { $0.union($1) }
    }

    /// IntersectionObserver's targets (web/observers.js) in one call, one forced layout per document: per id of `arg` (a
    /// JSON list) null (no box) or its viewport rect [x, y, width, height] and, where it has a box (or a virtual row), what
    /// the views around it that clip leave of it ([x, y, w, h], null when nothing): `rect`'s `visible`, without the rest.
    @MainActor
    private static func rects(_ arg: String) -> String {
        // [ids], or {ids, band: [top, bottom]}: an observer whose root (the viewport) reaches past the screen by its rootMargin
        let json = try? JSONSerialization.jsonObject(with: Data(arg.utf8))
        let ids = json as? [Int] ?? (json as? [String: Any])?["ids"] as? [Int] ?? []
        let band = (json as? [String: Any])?["band"] as? [Double]
        var flushed = Set<ObjectIdentifier>()
        var out = "["
        for (i, id) in ids.enumerated() { // (written as it goes: a list of 200 rows is read on every commit of it)
            if i > 0 { out += "," }
            guard let (found, document) = lookup(id) else { out += "null"; continue }
            if flushed.insert(ObjectIdentifier(document)).inserted {
                document.flushForRead()
                // the lists' rows in the band are built, as the ones on screen (virtual-lists-on-demand)
                if let band, band.count == 2 { document.revealRows(band: CGFloat(band[0]) + document.clientInset.top, CGFloat(band[1]) + document.clientInset.top) }
            }
            let el = NNIslandScreen.lentChild(found) ?? found
            if el.box == nil, el.listParent?.virtual == nil { document.buildRow(around: el, measure: false) } // in a row: the row alone is where its list says
            guard let t = target(el, in: document) else { out += "null"; continue }
            let inset = document.clientInset
            rect(t.frame, inset, &out)
            if let visible = t.visible {
                out.removeLast()
                out += ","
                if let v = visible { rect(v, inset, &out) } else { out += "null" }
                out += "]"
            }
        }
        return out + "]"
    }

    /// ResizeObserver's targets (web/observers.js) in one call, one forced layout per document: per id of `arg` (a JSON
    /// list) null (no such element), false (not connected) or "rect"'s [contentWidth, contentHeight, offsetWidth,
    /// offsetHeight]. Each target was a "rect" call of its own after every layout pass: ~4,000 calls in 40 s, 8 s of the
    /// main thread on Edge's signed-in workspace (edge-signed-in-load). Android: NNFormsBridge.kt sizes (lockstep).
    @MainActor
    private static func sizes(_ arg: String) -> String {
        let ids = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [Int] ?? []
        var flushed = Set<ObjectIdentifier>()
        var out: [Any] = []
        for id in ids {
            guard let (found, document) = lookup(id) else { out.append(NSNull()); continue }
            if flushed.insert(ObjectIdentifier(document)).inserted { document.flushForRead() }
            guard let size = observedSize(NNIslandScreen.lentChild(found) ?? found, in: document) else { out.append(false); continue }
            out.append(size)
        }
        return NNModuleRegistry.json(out) ?? "[]"
    }

    /// forms.js dimensionIndex. A size read needs neither viewport conversion
    /// nor clipping. Inline fragments and unbuilt rows use geometry's fallback.
    @MainActor
    static func boxDimensions(_ el: NNElement, in document: NNDocument) -> [CGFloat] {
        if document.hasNoBox(el) { return Array(repeating: 0, count: 7) }
        document.buildRow(around: el)
        if let box = el.box, !document.hasNoBox(el) {
            let d = dimensions(box)
            return [d.size.width, d.size.height, d.client.width, d.client.height, d.border.left, d.border.top,
                    max(d.client.height, box.view.contentExtent.height - d.border.top - d.border.bottom)]
        }
        let size = target(el, in: document, clip: false).map { ($0.row ?? $0.frame).size } ?? .zero
        return [size.width, size.height, size.width, size.height, 0, 0, size.height]
    }

    /// ResizeObserver needs untransformed sizes. Keep geometry's row preparation and
    /// hidden-element behavior, but avoid the clipping, offsets and scroll measurements.
    @MainActor
    static func observedSize(_ el: NNElement, in document: NNDocument) -> [CGFloat]? {
        if document.hasNoBox(el) { return [0, 0, 0, 0] }
        document.buildRow(around: el)
        if let box = el.box {
            guard !document.hasNoBox(el) else { return nil } // building a row can flush styles
            let d = dimensions(box)
            return [d.content.width, d.content.height, d.size.width, d.size.height]
        }
        // Inline fragments, display: contents and rows with no view use their measured frame.
        guard let t = target(el, in: document) else { return nil }
        let size = (t.row ?? t.frame).size
        return [size.width, size.height, size.width, size.height]
    }

    @MainActor
    private static func dimensions(_ box: NNBox) -> (size: CGSize, client: CGSize, content: CGSize, border: UIEdgeInsets, pad: UIEdgeInsets) {
        func edges(_ read: (YGNodeConstRef, YGEdge) -> Float) -> UIEdgeInsets {
            func value(_ edge: YGEdge) -> CGFloat {
                let v = read(box.yoga, edge)
                return v.isNaN ? 0 : CGFloat(v)
            }
            return UIEdgeInsets(top: value(.top), left: value(.left), bottom: value(.bottom), right: value(.right))
        }
        let size = box.layoutFrame.size, border = edges(YGNodeLayoutGetBorder), pad = edges(YGNodeLayoutGetPadding)
        let client = CGSize(width: max(0, size.width - border.left - border.right), height: max(0, size.height - border.top - border.bottom))
        let content = CGSize(width: max(0, client.width - pad.left - pad.right), height: max(0, client.height - pad.top - pad.bottom))
        return (size, client, content, border, pad)
    }

    /// The row of a virtual list that `el` is (in), while the list has not built it: its place in `view`'s coordinates.
    @MainActor
    private static func unbuiltRow(_ el: NNElement, in document: NNDocument) -> (frame: CGRect, view: UIView)? {
        var row: NNElement? = el
        while let cur = row {
            if cur.box != nil { return nil }
            if let container = cur.listParent, let list = container.virtual, let box = container.box {
                return document.virtual.lists.contains { $0 === list } ? list.rowFrame(of: cur).map { ($0, list.rowsView(box)) } : nil
            }
            row = cur.parent
        }
        return nil
    }

    /// `[x, y, width, height]` in the client area's coordinates.
    private static func rect(_ r: CGRect, _ inset: UIEdgeInsets, _ out: inout String) {
        out += "["
        for (i, v) in [r.minX - inset.left, r.minY - inset.top, r.width, r.height].enumerated() {
            if i > 0 { out += "," }
            NNModuleRegistry.number(v.isFinite ? Double(v) : 0, &out)
        }
        out += "]"
    }

    /// An element's frame in the window and what the views around it that clip leave of it (nil: no box to clip; .some(nil):
    /// nothing left), a virtual list's row out of the window (no box) where the list would put it.
    @MainActor
    private static func target(_ el: NNElement, in document: NNDocument, clip: Bool = true) -> (frame: CGRect, visible: CGRect??, row: CGRect?, listView: UIView?)? {
        if document.hasNoBox(el) { return nil }
        let container = el.box == nil ? el.listParent : nil
        let listView = container?.boxView
        let row = listView.flatMap { _ in document.virtual.lists.first { $0.container === container }?.rowFrame(of: el) }
        let rowsView = container?.box.map { container?.virtual?.rowsView($0) ?? $0.view } // (a scroll box's rows move with its offset)
        #if NN_EXPERIMENTAL_JS_WORKER
        if lift != nil {
            return liftTarget(el, in: document, row: row, listView: listView, rowsView: rowsView)
        }
        #endif
        guard let frame = row.flatMap({ rowsView?.convert($0, to: nil) }) ?? frame(of: el, in: document) else { return nil }
        if !clip { return (frame, nil, row, listView) }
        let left = { (r: CGRect?) -> CGRect? in r.flatMap { $0.isNull ? nil : $0 } }
        let visible: CGRect?? = el.box.map { left(visibleFrame($0.view)) } ?? (row != nil ? listView.map { left(visibleFrame($0)?.intersection(frame)) } : nil)
        return (frame, visible, row, listView)
    }

    /// document.elementFromPoint(x, y) (CSS px of the viewport, web/document.js): the element a finger there would touch
    /// in the top page (its open modal's top layer, the fixed layer, then the page; an svg's shape painted there, as a
    /// tap targets it), and its ancestors: their ids, innermost first (JS takes the first an island rendered).
    /// Android: NNFormsBridge.kt elementAt (lockstep).
    @MainActor
    private static func elementAt(_ arg: String) -> String {
        let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
        guard let document = NNAppShell.router?.pages.last?.screen?.document, document.view.window != nil else { return "[]" }
        document.flushForRead()
        let inset = document.clientInset
        let point = CGPoint(x: (args["x"] as? Double ?? 0) + inset.left, y: (args["y"] as? Double ?? 0) + inset.top) // window coordinates
        var hit: NNElement?
        for host in [document.modalView, document.fixedView, document.view] where host.window != nil {
            if let el = document.element(at: host.convert(point, from: nil), in: host) { hit = el; break }
        }
        var ids: [Int] = []
        for e in sequence(first: hit, next: { $0?.parent }) { if let e { ids.append(e.id) } }
        return NNModuleRegistry.json(ids) ?? "[]"
    }

    /// document-lite's measuring <span> / <div> (web/document.js measureElement): `text` in one line with the font, letter-
    /// spacing and text-transform of `style` (React-style declarations) over the top page's <body>, white space collapsed
    /// unless `white-space` keeps it: {width, height} in CSS px, the box of that line (its line-height, `normal`: the
    /// font's), as Chrome gives an absolutely positioned span's. Android: NNFormsBridge.kt measureText (lockstep).
    @MainActor
    private static func measureText(_ arg: String) -> String {
        let args = (try? JSONSerialization.jsonObject(with: Data(arg.utf8))) as? [String: Any] ?? [:]
        guard let document = NNAppShell.router?.pages.last?.screen?.document else { return "" }
        let body = document.root.flatMap { r in r.tag == "body" ? r : r.children.first { $0.tag == "body" } }
        let declared = NNInlineStyle.decls(NNOrderedMap(args["style"] as? [String: Any] ?? [:]), fonts: document.styles.fonts, rem: document.rootRem)
        let s = NNStyleResolver.compute(NNRuleSet(entries: [], dependency: [], unknownClasses: []), inline: declared, table: document.styles,
                                        env: document.env, parent: body?.style ?? document.root?.style)
        var text = args["text"] as? String ?? ""
        let ws = s[.whiteSpace].keyword ?? "normal"
        if !["pre", "pre-wrap", "break-spaces", "pre-line"].contains(ws) {
            text = text.replacingOccurrences(of: "[\\t\\n\\f\\r ]+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        }
        text = NNInlineContent.transform(text, s[.textTransform].keyword, lang: s[.contentLanguage].keyword, previous: nil)
        guard !text.isEmpty else { return NNModuleRegistry.json(["width": 0, "height": 0]) ?? "" }
        let font = document.fonts.font(for: s)
        var a: [NSAttributedString.Key: Any] = [.font: font]
        if s.letterSpacing != 0 { a[.kern] = s.letterSpacing; a[.ligature] = 0 }
        let lineHeight = s.lineHeightPx.map { CGFloat($0) }
        if let lineHeight { a[.nnLineHeight] = lineHeight; a[.nnLineFont] = font }
        let size = NNTextLayout(NSAttributedString(string: text, attributes: a), chips: [], strut: .init(font: font, lineHeight: lineHeight))
            .measure(maxWidth: .greatestFiniteMagnitude)
        return NNModuleRegistry.json(["width": size.width, "height": size.height]) ?? ""
    }

    /// `display: none`: in the document, every size and position 0 (as Chrome's).
    private static let noBox: [String: Any] = ["x", "y", "width", "height", "offsetLeft", "offsetTop", "offsetWidth", "offsetHeight", "clientWidth", "clientHeight", "clientLeft", "clientTop",
        "contentWidth", "contentHeight", "scrollWidth", "scrollHeight", "scrollLeft", "scrollTop"].reduce(into: ["connected": true]) { $0[$1] = 0 }

    /// getBoundingClientRect and the element's sizes (forms.js, web/observers.js), in CSS px: the border box in viewport
    /// coordinates (the safe area's origin, as innerWidth/innerHeight count it; transformed: the bounding box of its
    /// transformed corners, as Chrome's), offset* (the untransformed border box: its size, its position in its
    /// offsetParent's padding box), the padding box (client), the content box (ResizeObserver) and the scrolled content
    /// (scroll*: an `overflow` box's, else the box; the line of a text box that does not wrap, which is wider when
    /// `truncate` cuts it off, as a browser's scrollWidth is). Android: NNFormsBridge.kt geometry (lockstep).
    @MainActor
    static func geometry(_ el: NNElement, in document: NNDocument, boundsOnly: Bool = false) -> [String: Any] {
        if document.hasNoBox(el) { return noBox }
        document.buildRow(around: el)
        guard let t = target(el, in: document, clip: !boundsOnly) else { return ["connected": false] }
        let (frame, row, listView) = (t.frame, t.row, t.listView)
        let inset = document.clientInset
        var out: [String: Any] = ["connected": true, "x": frame.minX - inset.left, "y": frame.minY - inset.top, "width": frame.width, "height": frame.height]
        if boundsOnly { return out } // getBoundingClientRect never needs scroll extents or offsetParent
        var size = frame.size, client = frame.size, content = frame.size, scroll = frame.size, offset = CGPoint.zero
        var position = CGPoint(x: frame.minX - inset.left, y: frame.minY - inset.top)
        var border0 = CGPoint.zero // clientLeft / clientTop: the left and top border widths
        if let box = el.box {
            let d = dimensions(box)
            let border = d.border, pad = d.pad
            size = d.size; client = d.client; content = d.content
            position = offsetPosition(of: box)
            // what the views around it that clip leave of it (IntersectionObserver's target rect)
            out["visible"] = (t.visible ?? nil).map { [$0.minX - inset.left, $0.minY - inset.top, $0.width, $0.height] as Any } ?? NSNull()
            border0 = CGPoint(x: border.left, y: border.top)
            // the content's extent (in the border box's coordinates, NNBox.applyLayout) for any box, as a browser's scroll*:
            // `height: 0; overflow: hidden` measured to animate open, a line clamp checked for a "more" button
            let extent = box.view.contentExtent
            scroll = CGSize(width: max(client.width, extent.width - border.left - border.right) + box.view.contentLeftOverflow, height: max(client.height, extent.height - border.top - border.bottom))
            if let host = box.view.contentHost as? UIScrollView, let carousel = box.view.carousel {
                let (o, target) = carousel.geometry(host) // a loop's logical offset; where a release or scrollTo heads
                offset = o
                out["scrollTarget"] = target.map { Double($0) } ?? NSNull()
                out["scrollHeld"] = carousel.held
            } else if let host = box.view.contentHost as? UIScrollView {
                #if NN_EXPERIMENTAL_JS_WORKER
                offset = reportedOffset(host)
                #else
                offset = host.contentOffset // (its content size is the extent above, NNBoxView.layoutSubviews)
                #endif
            } else if box.view.contentHost is NNClipView {
                offset = box.view.scriptOffset // overflow: hidden
            } else if box.kind == .text, box.items.isEmpty, let s = box.owner?.style, // a line that does not wrap (wrapped lines fit)
                      s[.whiteSpace].keyword == "nowrap" || s[.whiteSpace].keyword == "pre" || s[.textWrapMode].keyword == "nowrap",
                      let line = box.text?.measure(maxWidth: .greatestFiniteMagnitude) {
                scroll.width = max(scroll.width, ceil(line.width) + pad.left + pad.right)
            }
        } else if let row, let listView {
            size = row.size; client = size; content = size; scroll = size
            position = offsetPosition(row.origin, in: listView)
            out["visible"] = (t.visible ?? nil).map { [$0.minX - inset.left, $0.minY - inset.top, $0.width, $0.height] as Any } ?? NSNull()
        }
        out["offsetLeft"] = position.x; out["offsetTop"] = position.y
        out["offsetWidth"] = size.width; out["offsetHeight"] = size.height
        out["clientWidth"] = client.width; out["clientHeight"] = client.height
        out["clientLeft"] = border0.x; out["clientTop"] = border0.y
        out["contentWidth"] = content.width; out["contentHeight"] = content.height
        out["scrollWidth"] = scroll.width; out["scrollHeight"] = scroll.height
        out["scrollLeft"] = offset.x; out["scrollTop"] = offset.y
        return out
    }

    /// The view's bounds cut by every view around it that clips (overflow boxes' hosts, scroll views), in window
    /// coordinates; nil when nothing is left.
    @MainActor
    private static func visibleFrame(_ view: UIView) -> CGRect? {
        var r = view.bounds, cur: UIView = view
        while let s = cur.superview {
            r = cur.convert(r, to: s)
            if s.clipsToBounds { r = r.intersection(s.bounds); if r.isNull { return nil } }
            cur = s
        }
        return r
    }

    /// offsetLeft/offsetTop: the border box's position (layout: untransformed, unscrolled) in the padding box of its
    /// offsetParent (the nearest positioned or transformed ancestor, a table cell or table, as Chrome's; else `<body>`,
    /// whose offset* are relative to the document's origin). Box frames are in their parent box's coordinates. The walk
    /// follows the boxes while they have a parent box: a box with a z-index (Motion's dragged Reorder.Item) is painted by
    /// a stacking host (DOM/NNStacking), its view out of its parent's (walking the views, a Reorder list below the page's
    /// top measured the dragged item at its offset in the list and never re-ordered: go-showcase). A box without one (a
    /// virtual list's built row, the root) goes on up its views. Android: NNFormsBridge.kt (lockstep).
    @MainActor
    private static func offsetPosition(of box: NNBox) -> CGPoint {
        var p = box.layoutFrame.origin
        var cur = box
        while let parent = cur.parentBox {
            if let at = offsetParent(parent, p) { return at }
            p.x += parent.layoutFrame.minX; p.y += parent.layoutFrame.minY
            cur = parent
        }
        return offsetPosition(p, in: cur.view.superview)
    }

    /// `p` in `b`'s padding box when `b` is an offsetParent, else nil.
    @MainActor
    private static func offsetParent(_ b: NNBox, _ p: CGPoint) -> CGPoint? {
        guard !b.isAnonymous, let e = b.owner, let s = e.style,
              ["td", "th", "table"].contains(e.tag) || (s[.position].keyword ?? "static") != "static" || !NNTransform.isIdentity(s) else { return nil }
        return CGPoint(x: p.x - CGFloat(YGNodeLayoutGetBorder(b.yoga, .left)), y: p.y - CGFloat(YGNodeLayoutGetBorder(b.yoga, .top)))
    }

    /// Up the views from `view` (`start`: in its box's coordinates): a virtual list's row not built (from the list's view).
    @MainActor
    private static func offsetPosition(_ start: CGPoint, in view: UIView?) -> CGPoint {
        var p = start
        var v = view
        while let cur = v {
            if let b = (cur as? NNBoxView)?.box {
                if let at = offsetParent(b, p) { return at }
                p.x += b.layoutFrame.minX; p.y += b.layoutFrame.minY
            }
            v = cur.superview
        }
        return p
    }
}

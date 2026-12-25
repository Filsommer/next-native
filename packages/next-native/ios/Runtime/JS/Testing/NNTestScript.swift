// DEBUG builds only: drives the visible screen from a launch argument so islands can be verified without a human.
//   xcrun simctl launch <udid> <bundleId> -NNTestScript '[{"wait":300},{"tap":"Count:"},{"snapshot":"after"}]'
// Steps: {"wait": ms} · {"waitFor": "text", "timeout": ms} · {"tap": "text"} (`"reveal": true`: scrolled into view first; press, release, click on the deepest
// element containing the text: the same path as a touch; else a native button with that title, such as the OTA Reload
// prompt's) · {"type": "text", "name": "field", "index"?: 0} (keystrokes into the form field with that name, "\n" =
// Return) · {"swipe": 0.5 | "end" | "cancel"} (a back swipe: started and held at that fraction of the width, then
// lifted to complete or cancel it) · {"dismiss": true} (answers an open alert()/confirm()/prompt() with Cancel, else
// dismisses what is presented, a share sheet) · {"snapshot": "name"} (route, page text, image and override frames and
// whether each image is on screen,
// form fields' values by name, the router's history (and how each entry was opened), tabs and documents (NNDocumentStack), whether the OTA Reload prompt shows, `updates` (next-native/updates' state, reason, handle, deferred and whether the banner, the required card, G1's alert show), what is presented, the screen's status: "loading" / its message) ·
// {"tab": "/account"} (a tap on that tab of the bar on screen, NNRouter.benchTapTab) · {"open": "nn-<bundle id>://…"}
// (a deep link, as the scene delegate passes it) · {"network": true | false} (the network path came back / went down:
// error pages and stored pages retry on its return, NNRouter.networkChanged) · {"reload": true} (NNIslandsRuntime.reload with the current bundle) ·
// {"islands": true} (the web islands on screen, with a height, how many show their page's content, and `pending`:
// those in the window not shown yet) · {"islands": {"wait": ms}} (the same, once none is pending and each island page
// on screen drew a frame the app showed: two requestAnimationFrame callbacks in the page, then the app's next frame;
// `drawnMs`; at most ms: what a screenshot of web islands waits for) ·
// {"render": "slots"} (renders a synthetic tree with the compiler's test-fixture islands: a provider with server
// children and a nested island, and a counter; run it again to re-render) · {"agent": "tap", "params": {"testid": "x"}}
// (an agent automation method, NNAutomation: its result as `agent`) · {"eval": "js"} (a script in the islands' JS
// context, as client code's window / document / location / history: `value` (its JSON) or `error`) · {"dom": true}
// (the page's elements as {id, tag, attrs, children}, a form control's also `control` {value, checked, selectionStart /
// selectionEnd of a text field}, text as {tag "#text", text}: `tap` and `type` take an element's
// `node` (its id) instead of a text or a name) · {"clock": s} (the client cache's staleness clock fixed s seconds
// after the first clock step: NNClientCache.testNow) · {"inbox": true}
// (from here on, steps appended to Documents/nn-test-in.jsonl, one JSON object per line, run as they
// arrive, and each result is appended to nn-test-out.jsonl as one line). Each step's result is appended to
// Documents/nn-test.json. Taps, keystrokes, swipes and tab taps are user input for the OTA launch window
// (`NNDeployments.userInput`), as UIKit's events are.
// `-NNTestOpenURL <url>` launches the app as if iOS opened that deep link (cold launch, without the system's prompt).
// `-NNTestLog YES`: each result also printed on stdout (an iOS app on a Mac, whose container other processes cannot read).

#if DEBUG
import UIKit

enum NNTestScript {
    private static var results: [[String: Any]] = []
    private static var inboxRead = 0, streaming = false
    private static var clockBase: Double?
    private static var documents: URL? { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first }

    /// `-NNTestOpenURL <url>`: a deep link for the scene delegate to open at launch.
    static var launchURLs: [URL] {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-NNTestOpenURL"), i + 1 < args.count, let url = URL(string: args[i + 1]) else { return [] }
        return [url]
    }

    private static var captureLogs = false, logOverflow = false
    private static var capturedLogs: [[String: String]] = []

    static func recordLog(level: Int, message: String) {
        guard captureLogs else { return }
        guard capturedLogs.count < 500 else { logOverflow = true; return }
        let source: String = switch level {
        case 1: "info"
        case 2: "warning"
        case 3: "error"
        case 4: "debug"
        default: "log"
        }
        capturedLogs.append(["source": source, "message": message])
    }

    // Set the native cache clock before the launch response can seed entries.
    static func prepareLaunch() {
        if ProcessInfo.processInfo.environment["NN_TEST_CLOCK"] == "1" {
            clockBase = CACurrentMediaTime()
            NNClientCache.testNow = clockBase
        }
        if let header = ProcessInfo.processInfo.environment["NN_TEST_COOKIE"] {
            let url = URL(string: "http://localhost/")!
            for cookie in HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url) {
                HTTPCookieStorage.shared.setCookie(cookie)
            }
        }
    }

    static func startIfRequested(_ runtime: NNIslandsRuntime) {
        let args = ProcessInfo.processInfo.arguments // raw: UserDefaults would parse the value as a property list
        guard let i = args.firstIndex(of: "-NNTestScript"), i + 1 < args.count, case let script = args[i + 1],
              let steps = (try? JSONSerialization.jsonObject(with: Data(script.utf8))) as? [[String: Any]] else { return }
        // Mount effects can log before the first document is ready for inbox polling.
        captureLogs = steps.contains { $0["inbox"] != nil }
        capturedLogs.removeAll()
        logOverflow = false
        DispatchQueue.main.async { run(steps[...], runtime) }
    }

    /// Steps as a harness appends them (complete lines only), polled every 50 ms.
    private static func inbox(_ step: [String: Any], _ runtime: NNIslandsRuntime) {
        streaming = true
        let text = documents.flatMap { try? String(contentsOf: $0.appendingPathComponent("nn-test-in.jsonl"), encoding: .utf8) } ?? ""
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).dropLast() // (the last piece is unterminated)
        let fresh = lines.dropFirst(inboxRead).compactMap { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any] }
        inboxRead = max(inboxRead, lines.count)
        DispatchQueue.main.asyncAfter(deadline: .now() + (fresh.isEmpty ? 0.05 : 0)) { run(ArraySlice(fresh + [step]), runtime) }
    }

    private static func run(_ steps: ArraySlice<[String: Any]>, _ runtime: NNIslandsRuntime) {
        guard let step = steps.first else { return }
        let next = { (delay: Double) in
            DispatchQueue.main.asyncAfter(deadline: .now() + delay / 1000) { run(steps.dropFirst(), runtime) }
        }
        // a launch onto a document (a route handler, a pages-router page) shows it in the document sheet over a screen
        // with no page: while that sheet shows, a wait, a dom dump (empty) and the inbox answer (the harness's steps went
        // unanswered: next-conformance-11). Never before a page's first render (Android: its error page under the
        // document has a root, NNNavigator.leave)
        guard let document = runtime.visibleScreen?.document, let root = document.root else {
            let poll = { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { run(steps, runtime) } }
            guard MainActor.assumeIsolated({ NNFormResponseSheet.isShown }) else { return poll() }
            if step["inbox"] != nil { return inbox(step, runtime) }
            if let ms = step["wait"] as? Double {
                record(["step": step, "ms": NNBenchMarker.msSinceProcessStart()])
                return DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000) { run(steps.dropFirst(), runtime) }
            }
            if step["dom"] != nil {
                record(["step": step, "ms": NNBenchMarker.msSinceProcessStart(), "complete": true,
                        "route": runtime.visibleScreen?.controller?.route ?? NSNull()])
                return DispatchQueue.main.async { run(steps.dropFirst(), runtime) }
            }
            return poll()
        }
        var result: [String: Any] = ["step": step, "ms": NNBenchMarker.msSinceProcessStart()]
        defer { record(result) }

        if let ms = step["wait"] as? Double {
            next(ms)
        } else if let text = step["waitFor"] as? String {
            let deadline = step["deadline"] as? Double ?? NNBenchMarker.msSinceProcessStart() + (step["timeout"] as? Double ?? 5000)
            if root.textContent.contains(text) || NNBenchMarker.msSinceProcessStart() > deadline {
                result["found"] = root.textContent.contains(text)
                next(0)
            } else {
                var again = step
                again["deadline"] = deadline
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { run(ArraySlice([again]) + steps.dropFirst(), runtime) }
                result = [:]
            }
        } else if step["hover"] != nil {
            MainActor.assumeIsolated {
                guard NNPointer.isAvailable else { result["error"] = "no pointer"; return }
                guard let id = step["node"] as? Int, let target = elements(in: root, where: { $0.id == id }).first else {
                    result["error"] = "no hover target"; return
                }
                document.flushForRead()
                NNFormsBridge.scrollIntoView(target, in: document, block: "nearest", smooth: false)
                guard let frame = document.frames(of: target).first(where: { !$0.isEmpty }) else {
                    result["error"] = "no box"; return
                }
                let point = CGPoint(x: frame.midX, y: frame.midY)
                NNPointer.move(to: point, in: document.view, document: document)
                guard document.hovered?.closest({ $0 === target }) != nil else {
                    result["error"] = "pointer missed target"; return
                }
                result["at"] = [point.x, point.y]
            }
            next(0)
        } else if step["clearCookies"] != nil {
            let store = HTTPCookieStorage.shared
            for cookie in store.cookies ?? [] { store.deleteCookie(cookie) }
            result["cleared"] = store.cookies?.isEmpty ?? true
            next(0)
        } else if step["url"] != nil {
            MainActor.assumeIsolated {
                if let page = NNAppShell.router?.top, page.screen === runtime.visibleScreen?.controller {
                    result["documentURL"] = page.url
                }
            }
            next(0)
        } else if let text = step["tap"] as? String {
            MainActor.assumeIsolated { NNDeployments.shared.userInput(); NNAppShell.router?.navigateGuard.userActivated(lift: false) }
            let node = step["node"] as? Int
            guard let target = node.map({ id in elements(in: root) { $0.id == id }.first }) ?? deepest(containing: text, in: root) else {
                if node == nil, let button = window.flatMap({ native(UIButton.self, in: $0) { $0.configuration?.title == text } }) {
                    result["target"] = "native button"
                    button.sendActions(for: .primaryActionTriggered)
                } else {
                    result["error"] = node.map { "no element \($0)" } ?? "no element contains \(text)"
                }
                return next(0)
            }
            result["target"] = "\(target.tag)#\(target.id)"
            // `reveal`: scrolled into view first when it is not (CSSOM's `nearest`), as Playwright's click does
            if step["reveal"] as? Bool == true { MainActor.assumeIsolated { document.flushForRead(); NNFormsBridge.scrollIntoView(target, in: document, block: "nearest", smooth: false) } }
            document.setPressed(target, true)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                document.setPressed(target, false)
                let frame = document.frames(of: target).first ?? .zero
                document.click(target, payload: ["x": frame.midX, "y": frame.midY])
                next(0)
            }
        } else if let key = step["fieldKey"] as? String {
            // Page keyboard: never focus a field to deliver a key. Losing focus must lose the edit.
            MainActor.assumeIsolated { NNDeployments.shared.userInput() }
            result["fieldKey"] = key
            if let el = document.focusedElement, let field = NNForms.control(el, in: document) as? NNTextControl, field.acceptsFieldKey {
                if step["phase"] as? String == "up" {
                    _ = document.dispatch("keyUp", at: el, payload: ["key": key])
                } else {
                    field.fieldKeyDown(key)
                }
            } else if step["phase"] as? String == "down" {
                result["error"] = "no focused text field"
            }
            next(0)
        } else if let text = step["type"] as? String {
            let node = step["node"] as? Int
            let fields = elements(in: root) { el in node.map { el.id == $0 } ?? (el.props["name"]?.string == step["name"] as? String) }
            let index = node == nil ? step["index"] as? Int ?? 0 : 0
            MainActor.assumeIsolated { NNDeployments.shared.userInput() }
            if !fields.indices.contains(index) || !NNForms.type(text, into: fields[index], in: document) { result["error"] = "no field \(node.map(String.init) ?? step["name"] as? String ?? "")" }
            next(0)
        } else if let swipe = step["swipe"] {
            MainActor.assumeIsolated {
                NNDeployments.shared.userInput()
                guard let router = NNAppShell.router else { return }
                if let fraction = swipe as? Double {
                    router.swipeBegan()
                    router.swipeMoved(fraction)
                } else {
                    router.swipeEnded(velocity: swipe as? String == "end" ? 1000 : -1000)
                }
                result["route"] = router.top?.route
            }
            next(0)
        } else if step["dismiss"] != nil {
            MainActor.assumeIsolated {
                NNDeployments.shared.userInput()
                if !NNWebDialog.answer(accept: false, text: nil) { NNAppShell.router?.presentedViewController?.dismiss(animated: true) }
            }
            next(0)
        } else if step["snapshot"] != nil {
            let prompt = window.flatMap { native(NNReloadPrompt.self, in: $0) { _ in true } }
            result["prompt"] = prompt != nil
            result["reloading"] = MainActor.assumeIsolated { prompt?.busy == true } // a Reload tapped, its switch not yet run
            // next-native/updates' state and which built-in update UI shows (skew-lab-decisions; Android's snapshot has the same)
            result["updates"] = MainActor.assumeIsolated { () -> [String: Any] in
                let d = NNDeployments.shared, state = d.updateState()
                return ["state": state["state"] ?? "none", "reason": state["reason"] ?? NSNull(), "banner": d.prompt != nil, "card": d.requiredCard != nil,
                        "alert": d.goneAlert != nil, "handle": d.handled.sorted(), "deferred": d.deferred]
            }
            result["presented"] = MainActor.assumeIsolated { NNAppShell.router?.presentedViewController.map { "\(type(of: $0))" } } ?? ""
            result["route"] = runtime.visibleScreen?.controller?.route
            result["status"] = MainActor.assumeIsolated { NNAppShell.router?.screen?.statusForTests } ?? "" // the screen's spinner / message
            result["text"] = root.textContent
            // the page's scroll offset (CSS px from the top) and the headings' colour / background (`:target` styling)
            if let sv = runtime.visibleScreen?.controller?.scrollView { result["scrollY"] = (sv.contentOffset.y + sv.adjustedContentInset.top).rounded() }
            result["targets"] = Dictionary(elements(in: root) { $0.tag == "h2" && $0.props["id"]?.string != nil }.map { el -> (String, String) in
                let rgb = { (c: NNColor?) -> String in
                    let c = c ?? NNColor(r: 0, g: 0, b: 0, a: 0)
                    return "\(Int((c.r * 255).rounded())),\(Int((c.g * 255).rounded())),\(Int((c.b * 255).rounded())),\(c.a == 1 ? "1" : String(format: "%.2f", c.a))"
                }
                return (el.props["id"]?.string ?? "", rgb(el.style?[.color].color) + " / " + rgb(el.style?[.backgroundColor].color))
            }) { a, _ in a }
            result["images"] = elements(in: root) { $0.tag == "img" }.map {
                ["src": $0.props["src"]?.string ?? "", "frame": rect(document, $0), "shown": shown($0.boxView)] as [String: Any]
            }
            result["overrides"] = elements(in: root) { $0.tag == "nn-override" }.map { rect(document, $0) }
            result["fields"] = Dictionary(elements(in: root) { $0.props["name"]?.string != nil }.compactMap { el in
                NNForms.control(el, in: document).map { (el.props["name"]?.string ?? "", $0.value) }
            }) { first, _ in first }
            MainActor.assumeIsolated { // the router's history and tabs (next-native/tab-bar)
                guard let router = NNAppShell.router else { return }
                result["pages"] = router.pages.map(\.route)
                result["entries"] = router.pages.map { "\($0.route) \($0.entry.rawValue)" } // how each was opened
                if let tabs = router.tabs { result["tabs"] = router.tabsInfo(tabs) }
                if let info = router.documentsInfo { result["documents"] = info }
            }
            next(0)
        } else if let tab = step["tab"] as? String { // a tap on that tab of the bar on screen (the system tab bar's item)
            result["target"] = tab
            Task { @MainActor in
                NNDeployments.shared.userInput()
                await NNAppShell.router?.benchTapTab(tab)
                next(0)
            }
        } else if let link = step["open"] as? String, let url = URL(string: link) {
            MainActor.assumeIsolated { NNAppShell.open(url) }
            next(0)
        } else if let online = step["network"] as? Bool { // the network path went down / came back (NNRouter.networkChanged)
            runtime.engine?.call("__nnWebEvent", ["network", online ? "{\"online\":true}" : "{\"online\":false}"])
            MainActor.assumeIsolated { NNAppShell.router?.networkChanged(online: online) }
            result["online"] = online
            next(0)
        } else if step["render"] as? String == "slots", let screen = runtime.visibleScreen?.controller {
            screen.render(slotsFixture)
            next(0)
        } else if let method = step["agent"] as? String {
            // an agent automation method (SPEC §4.10: tap {testid}, navigate {path, hard}, back, forward, dismiss, tree…)
            // without a dev session: the Chromium oracle's steps on any DEBUG build (a bundled or server build's twin)
            var done = result
            result = [:] // (recorded when the method returns)
            Task { @MainActor in
                if method != "tree" { NNDeployments.shared.userInput() }
                var params = step["params"] as? [String: Any] ?? [:]
                if params["path"] as? String == "@current" { params["path"] = NNAppShell.router?.top?.route } // a reload
                do { done["agent"] = try await NNAutomation.perform(method, params) } catch {
                    done["error"] = error.localizedDescription
                }
                record(done)
                next(0)
            }
        } else if let node = step["computedStyle"] as? Int {
            document.flushForRead()
            if let el = elements(in: root, where: { $0.id == node }).first {
                result["style"] = MainActor.assumeIsolated {
                    NNFormsBridge.computedStyle(NNIslandScreen.lentChild(el) ?? el)
                }
            } else {
                result["error"] = "no element \(node)"
            }
            next(0)
        } else if step["pageOffset"] != nil {
            if let sv = runtime.visibleScreen?.controller?.scrollView {
                document.flushForRead()
                result["scrollY"] = sv.contentOffset.y + sv.adjustedContentInset.top
            }
            next(0)
        } else if step["dom"] != nil {
            if let id = step["lookupId"] as? String, document.element(withId: id) == nil {
                _ = document.revealServerRow(withID: id) // build only, no fragment navigation or scroll
            }
            result["dom"] = withHead(dump(root, document), NNHeadItem.forDocument(runtime.visibleScreen?.controller?.head ?? []))
            result["route"] = runtime.visibleScreen?.controller?.route
            result["reloadGeneration"] = runtime.visibleScreen?.controller?.reloadGeneration
            MainActor.assumeIsolated {
                if let page = NNAppShell.router?.top, page.isMounted, page.screen === runtime.visibleScreen?.controller,
                   page.route == page.screen?.route {
                    result["documentURL"] = page.url
                }
            }
            result["complete"] = runtime.visibleScreen?.controller?.payload?.isComplete ?? false // (its stream has ended)
            next(0)
        } else if step["inbox"] != nil {
            result = [:]
            inbox(step, runtime)
        } else if let source = step["eval"] as? String {
            let quoted = (try? JSONSerialization.data(withJSONObject: [source])).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
            let js = "(function(){try{var v=(0,eval)(\(quoted)[0]);return JSON.stringify({value:v===undefined?null:v})}catch(e){return JSON.stringify({error:String(e)})}})()"
            if let engine = runtime.engine, let out = engine.query("eval", [js], as: .stringOnly),
               let o = (try? JSONSerialization.jsonObject(with: Data(out.utf8))) as? [String: Any] {
                result["value"] = o["value"] ?? NSNull()
                if let e = o["error"] { result["error"] = e }
            } else {
                result["error"] = runtime.engine == nil ? "no JS context" : "eval failed"
            }
            next(0)
        } else if step["islands"] != nil { // the web islands on screen and how many show their page's content;
            // `pending`: islands in the window not shown yet (the screen's islands not mounted counts one). With
            // {"islands": {"wait": ms}} it answers once none is pending and their pages drew (or after ms): Android's twin
            let wait = (step["islands"] as? [String: Any])?["wait"] as? Double ?? 0
            let deadline = step["deadline"] as? Double ?? NNBenchMarker.msSinceProcessStart() + wait
            let views = NNWebIslandView.live.allObjects
            func webElements(_ el: NNElement) -> [NNElement] { (el.tag == "nn-web" ? [el] : []) + el.children.flatMap(webElements) }
            // an island whose view is not made yet counts while its element has a box
            let pending = ((runtime.visibleScreen?.pending.isEmpty ?? true) ? 0 : 1)
                + webElements(root).count { el in views.first { $0.hostElement === el }.map { $0.window != nil && $0.loading } ?? (el.box != nil) }
            if pending > 0, NNBenchMarker.msSinceProcessStart() < deadline {
                var again = step
                again["deadline"] = deadline
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { run(ArraySlice([again]) + steps.dropFirst(), runtime) }
                result = [:]
                return
            }
            let shown = views.filter { $0.window != nil && $0.distanceToScreen == 0 && $0.bounds.height > 1 }
            result["onScreen"] = shown.count
            result["showing"] = shown.count { $0.showsContent }
            result["pending"] = pending
            if wait > 0, pending == 0 { // answered once each island on screen drew after its reveal (afterPageDrawn)
                var answer = result
                result = [:]
                let pages = shown.compactMap(\.webView)
                var left = pages.count, answered = false
                let done = {
                    guard !answered else { return }
                    answered = true
                    answer["drawnMs"] = NNBenchMarker.msSinceProcessStart()
                    record(answer)
                    next(0)
                }
                if pages.isEmpty { MainActor.assumeIsolated { NNFirstFrame.after(done) } } // (the script runs on main)
                for page in pages { MainActor.assumeIsolated { afterPageDrawn(page, deadline: deadline) { left -= 1; if left == 0 { done() } } } }
                // (at most the step's time: a page that stopped drawing does not hold the script)
                DispatchQueue.main.asyncAfter(deadline: .now() + max(0, deadline - NNBenchMarker.msSinceProcessStart()) / 1000 + 0.1, execute: done)
            } else { next(0) }
        } else if let seconds = step["clock"] as? Double { // the client cache's clock fixed at `seconds` after the
            // first clock step (Playwright's page.clock: install / setFixedTime / fastForward)
            clockBase = clockBase ?? CACurrentMediaTime()
            NNClientCache.testNow = clockBase! + seconds
            result["clock"] = seconds
            next(0)
        } else if step["logs"] != nil {
            if !captureLogs { result["error"] = "console capture unavailable" }
            else if logOverflow { result["error"] = "console capture overflow" }
            else { result["logs"] = capturedLogs }
            next(0)
        } else if step["reload"] != nil, let bundle = runtime.bundle {
            result["reloadMs"] = runtime.reload(bundle: bundle, preserving: runtime.visibleScreen?.controller)
            next(0)
        } else {
            result["error"] = "unknown step"
            next(0)
        }
    }

    /// `test-fixtures/app/{theme,counter}.tsx`: ThemeProvider(server <p> + nested ThemedLabel island), Counter.
    private static var slotsFixture: NNRoutePayload {
        func island(_ file: String, _ export: String, _ props: NNObject = [:], _ children: [NNNode] = []) -> NNNode {
            .client(NNClientRef(id: file, modulePath: "[project]/app/\(file).tsx", exportName: export, builtin: nil),
                    key: nil, props: props, children: children)
        }
        let p = NNNode.element(tag: "p", key: nil, props: [:], children: [.text("server child")])
        let tree = NNNode.element(tag: "div", key: nil, props: ["style": .object(["padding": .number(40)])], children: [
            island("theme", "ThemeProvider", [:], [p, island("theme", "ThemedLabel", ["text": .string("nested")])]),
            island("counter", "default", ["label": .string("Taps")]),
        ])
        return NNRoutePayload(kind: .initial, buildId: nil, canonicalUrl: nil, tree: [tree], metadata: NNRouteMetadata(),
                              resources: NNRouteResources(), clientModules: [], isComplete: true)
    }

    /// The app's window (the router's).
    private static var window: UIView? { MainActor.assumeIsolated { NNAppShell.router?.view.window } }

    /// The first view of type `T` under `view` that `match` accepts.
    private static func native<T: UIView>(_ type: T.Type, in view: UIView, _ match: (T) -> Bool) -> T? {
        if let v = view as? T, match(v) { return v }
        for sub in view.subviews { if let v = native(type, in: sub, match) { return v } }
        return nil
    }

    private static func deepest(containing text: String, in el: NNElement) -> NNElement? {
        guard !el.isText, el.textContent.contains(text) else { return nil }
        // (a loop: `children.lazy.compactMap { … }.first` evaluates a child twice, exponential in the tree's depth)
        for c in el.children { if let d = deepest(containing: text, in: c) { return d } }
        return el
    }

    private static func elements(in el: NNElement, where match: (NNElement) -> Bool) -> [NNElement] {
        (match(el) ? [el] : []) + el.children.flatMap { elements(in: $0, where: match) }
    }

    /// Whether the view is on screen: in the window, not hidden or transparent up its superviews (a page left blank).
    private static func shown(_ view: UIView?) -> Bool {
        guard let view, let window = view.window, view.convert(view.bounds, to: window).intersects(window.bounds) else { return false }
        var v: UIView? = view
        while let cur = v { if cur.isHidden || cur.alpha < 0.01 { return false }; v = cur.superview }
        return true
    }

    private static func rect(_ document: NNDocument, _ el: NNElement) -> [Double] {
        let r = document.frames(of: el).first ?? .zero
        return [r.minX, r.minY, r.width, r.height].map { Double($0) }
    }

    /// `dom`'s shape (Kotlin's twin): string, number and true props as attributes (className → class, htmlFor → for;
    /// `data-` / `aria-` booleans as "true" / "false"), a
    /// style object as "name: value; …".
    /// The dump with the page's head (inert elements, SPEC §4.2) as <html>'s first child and the inert <body> elements at
    /// <body>'s end; their ids (from 1 900 000 000) are their places in the head list. Android's twin.
    private static func withHead(_ html: [String: Any], _ head: [NNHeadItem]) -> [String: Any] {
        func node(_ i: Int) -> [String: Any] {
            let p = head[i].plain, text = head[i].text
            return ["id": 1_900_000_000 + i, "tag": head[i].tag, "attrs": p["attrs"] ?? [:], "order": p["order"] ?? [],
                    "children": text.isEmpty ? [] : [["tag": "#text", "text": text]]]
        }
        var html = html, children = html["children"] as? [[String: Any]] ?? []
        if let b = children.firstIndex(where: { $0["tag"] as? String == "body" }) {
            children[b]["children"] = (children[b]["children"] as? [[String: Any]] ?? []) + head.indices.filter { head[$0].inBody }.map(node)
        }
        children.insert(["id": 1_899_999_999, "tag": "head", "attrs": [String: String](), "children": head.indices.filter { !head[$0].inBody }.map(node)], at: 0)
        html["children"] = children
        return html
    }

    private static func dump(_ el: NNElement, _ document: NNDocument) -> [String: Any] {
        if el.isText { return ["tag": "#text", "text": el.text ?? ""] }
        func plain(_ v: NNValue?) -> String? {
            switch v {
            case .string(let s): s
            case .number(let n): n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
            default: nil
            }
        }
        var attrs: [String: String] = [:]
        for (k, v) in el.props where k != "children" && !k.hasPrefix("$") {
            let name = k == "className" ? "class" : k == "htmlFor" ? "for" : k
            switch v {
            // (a `data-` / `aria-` boolean is "true" / "false" in the DOM, React DOM's serialization; next-conformance-2)
            case .bool(let b): if name.hasPrefix("data-") || name.hasPrefix("aria-") { attrs[name] = String(b) } else if b { attrs[name] = "" }
            case .object(let o) where k == "style": attrs[name] = o.compactMap { m in plain(m.value).map { "\(m.key): \($0)" } }.joined(separator: "; ")
            default: if let p = plain(v) { attrs[name] = p }
            }
        }
        if el.isHidden { attrs["hidden"] = "" } // (a kept boundary's content while its fallback shows: React's display: none)
        var out: [String: Any] = ["id": el.id, "tag": el.tag, "attrs": attrs, "children": el.children.map { dump($0, document) }]
        // a form control's live state (an uncontrolled field's typed text is in no prop): Playwright's inputValue / isChecked
        if let c = NNForms.control(el, in: document) {
            var state: [String: Any] = ["value": c.value, "checked": c.checked]
            if let s = c.selection { state["selectionStart"] = s.lowerBound; state["selectionEnd"] = s.upperBound }
            out["control"] = state
        }
        return out
    }

    private static var drawnWaits = 0

    /// `done` once an island page drew a frame after now, which the app showed (Android's twin:
    /// NNWebIslandView.afterPageDrawn, Chromium's visual-state callback, then a committed frame): two
    /// requestAnimationFrame callbacks in the page (WebKit ran a rendering update after the call and sent its layers to
    /// the app), then the app's next display-link frame, which composites them. Polled (evaluateJavaScript cannot await a
    /// promise), at most until `deadline` (ms since the process started).
    @MainActor private static func afterPageDrawn(_ page: UIView, deadline: Double, _ done: @escaping () -> Void) {
        drawnWaits += 1
        let token = drawnWaits
        NNWebKit.evaluate(page, "(function(){var d=window.__nnTestDrawn=window.__nnTestDrawn||{};"
            + "requestAnimationFrame(function(){requestAnimationFrame(function(){d[\(token)]=1})})})()")
        func poll() {
            NNWebKit.result(page, "(function(t){return !!(window.__nnTestDrawn&&window.__nnTestDrawn[t])})", token) { drawn in
                if (drawn as? Bool) == true || NNBenchMarker.msSinceProcessStart() > deadline {
                    NNFirstFrame.after(done)
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.008) { MainActor.assumeIsolated { poll() } }
                }
            }
        }
        poll()
    }

    /// `-NNTestLog YES`: each result also printed on stdout, one JSON line (an iOS app on a Mac: its data container is
    /// closed to other processes; `open --stdout <file>`)
    private static let printsResults = UserDefaults.standard.bool(forKey: "NNTestLog")

    private static func record(_ result: [String: Any]) {
        guard !result.isEmpty else { return }
        if printsResults, let line = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) {
            print(String(decoding: line, as: UTF8.self)); fflush(stdout)
        }
        if streaming, let dir = documents, let line = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) {
            let url = dir.appendingPathComponent("nn-test-out.jsonl")
            if let h = try? FileHandle(forWritingTo: url) {
                h.seekToEndOfFile(); h.write(line + Data("\n".utf8)); try? h.close()
            } else {
                try? (line + Data("\n".utf8)).write(to: url)
            }
            return
        }
        results.append(result)
        guard let dir = documents,
              let data = try? JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted, .sortedKeys]) else { return }
        try? data.write(to: dir.appendingPathComponent("nn-test.json"), options: .atomic)
    }
}
#endif

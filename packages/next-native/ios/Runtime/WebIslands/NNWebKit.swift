// WebKit for web islands, loaded on first use and reached through the Objective-C runtime. Linking WebKit puts it on
// every launch: +21 ms to content-ready and +5.3 MiB footprint on the iPhone 17 Pro simulator, whether or not a
// web island ever shows. So the runtime does not `import WebKit`: this file
// dlopens it off the main thread and calls the few WKWebView APIs it needs by selector. Handlers (script messages,
// the nn-web: scheme, window.open) are plain NSObjects with WebKit's selectors, also declared to conform to WebKit's
// protocols once it is loaded.

import ObjectiveC
import QuartzCore
import UIKit

@MainActor
enum NNWebKit {
    nonisolated private static let path = "/System/Library/Frameworks/WebKit.framework/WebKit"
    private static var loaded = false
    private static var waiting: [(Bool) -> Void]?
    /// WebKit soft-links ScreenTime (a public framework) when a web view first enters a window, on main: 54-156 ms on
    /// the simulator under load (webview-cold-start); the warm loads it with WebKit, off main.
    nonisolated static let screenTime = "/System/Library/Frameworks/ScreenTime.framework/ScreenTime"

    /// Loads WebKit (and `also`, if it is the first load) on a background thread; `done` runs on the main thread (false
    /// if WebKit is unavailable).
    static func load(also: String? = nil, _ done: @escaping (Bool) -> Void) {
        if loaded { return done(true) }
        if waiting != nil { waiting?.append(done); return }
        waiting = [done]
        let timings = NNWebIslands.shared.timings
        timings.mark("webKitLoadStart")
        DispatchQueue.global(qos: .userInitiated).async {
            let t0 = CACurrentMediaTime()
            let ok = dlopen(path, RTLD_NOW) != nil
            if ok, let also { _ = dlopen(also, RTLD_NOW) }
            let dlopenMs = (CACurrentMediaTime() - t0) * 1000
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    timings.set("webKitDlopenMs", dlopenMs)
                    let t1 = CACurrentMediaTime()
                    let finish = {
                        loaded = ok
                        timings.set("frameRulesMs", (CACurrentMediaTime() - t1) * 1000)
                        timings.mark("webKitReady")
                        let callbacks = waiting ?? []
                        waiting = nil
                        callbacks.forEach { $0(ok) }
                    }
                    if ok { compileFrameRules(finish) } else { finish() }  // the rules before any page loads
                }
            }
        }
    }

    /// A WKWebViewConfiguration: `schemeHandler` serves `scheme`, `messageHandler` gets `webkit.messageHandlers[name]`,
    /// `pullHandler` (a WKScriptMessageHandlerWithReply, the page world's) `webkit.messageHandlers[name + "Pull"]`,
    /// pages may window.open without a gesture.
    static func configuration(scheme: String, schemeHandler: NSObject, messageHandler: NSObject, name: String, pullHandler: NSObject? = nil) -> NSObject {
        declare(type(of: schemeHandler), "WKURLSchemeHandler")
        declare(type(of: messageHandler), "WKScriptMessageHandler")
        let configuration = (NSClassFromString("WKWebViewConfiguration") as! NSObject.Type).init()
        _ = configuration.perform(sel("setURLSchemeHandler:forURLScheme:"), with: schemeHandler, with: scheme)
        let contentController = configuration.value(forKey: "userContentController") as! NSObject
        _ = contentController.perform(sel("addScriptMessageHandler:name:"), with: messageHandler, with: name)
        if let pullHandler, let world = (NSClassFromString("WKContentWorld") as AnyObject?)?.perform(sel("pageWorld"))?.takeUnretainedValue() {
            declare(type(of: pullHandler), "WKScriptMessageHandlerWithReply")
            typealias Add = @convention(c) (AnyObject, Selector, AnyObject, AnyObject, NSString) -> Void
            let addSelector = sel("addScriptMessageHandlerWithReply:contentWorld:name:")
            unsafeBitCast(contentController.method(for: addSelector), to: Add.self)(contentController, addSelector, pullHandler, world, (name + "Pull") as NSString)
        }
        if let rules = frameRules { _ = contentController.perform(sel("addContentRuleList:"), with: rules) } // frames: below
        else { withoutFrameRules.append(contentController) }
        configuration.setValue(true, forKeyPath: "preferences.javaScriptCanOpenWindowsAutomatically")
        configuration.setValue(true, forKey: "allowsInlineMediaPlayback")
        return configuration
    }

    /// A WKWebViewConfiguration with only `messageHandler` as `webkit.messageHandlers[name]` (a page of the app server's
    /// origin that native loads itself: NNBodyMarkup).
    static func plainConfiguration(messageHandler: NSObject, name: String) -> NSObject {
        declare(type(of: messageHandler), "WKScriptMessageHandler")
        let configuration = (NSClassFromString("WKWebViewConfiguration") as! NSObject.Type).init()
        let contentController = configuration.value(forKey: "userContentController") as! NSObject
        _ = contentController.perform(sel("addScriptMessageHandler:name:"), with: messageHandler, with: name)
        configuration.setValue(true, forKey: "allowsInlineMediaPlayback")
        return configuration
    }

    /// `loadHTMLString:baseURL:` (the document's origin is `base`'s).
    static func load(_ webView: UIView, html: String, base: URL?) {
        _ = webView.perform(sel("loadHTMLString:baseURL:"), with: html, with: base)
    }

    /// `[[WKWebView alloc] initWithFrame:configuration:]`, with `uiDelegate`, which is also its navigation delegate (WebKit
    /// holds both weakly).
    static func webView(configuration: NSObject, uiDelegate: NSObject?) -> UIView {
        if let uiDelegate {
            declare(type(of: uiDelegate), "WKUIDelegate")
            declare(type(of: uiDelegate), "WKNavigationDelegate")
        }
        let cls: AnyClass = NSClassFromString("WKWebView")!
        let initializer = sel("initWithFrame:configuration:")
        typealias Init = @convention(c) (AnyObject, Selector, CGRect, AnyObject) -> Unmanaged<UIView>
        let initialize = unsafeBitCast(class_getMethodImplementation(cls, initializer), to: Init.self)
        let allocated = (cls as AnyObject).perform(sel("alloc"))! // +1, consumed by init
        let webView = initialize(allocated.takeUnretainedValue(), initializer, .zero, configuration).takeRetainedValue()
        if let uiDelegate {
            webView.setValue(uiDelegate, forKey: "UIDelegate")
            webView.setValue(uiDelegate, forKey: "navigationDelegate")
        }
        webView.setValue(NNWebPlatformIOS.userAgent, forKey: "customUserAgent") // the app's one user agent (WebKit's own: "WebKit")
        #if DEBUG
        if webView.responds(to: sel("setInspectable:")) { webView.setValue(true, forKey: "inspectable") }
        #endif
        return webView
    }

    static func load(_ webView: UIView, _ url: URL) {
        _ = webView.perform(sel("loadRequest:"), with: URLRequest(url: url))
    }

    /// Runs `script` in the page (results are not needed).
    static func evaluate(_ webView: UIView, _ script: String) {
        _ = webView.perform(sel("evaluateJavaScript:completionHandler:"), with: script, with: nil)
    }

    /// `function(arg1, …)` (a `__nnWebIsland` function, or window.open), arguments JSON values, in the island page's
    /// document only: not a script evaluated in whatever document the web view shows when it gets there, but a call
    /// over a channel bound to that document (NNWebIslands.send; props, replies and cookies never reach a document that
    /// replaced it, not even one sent while the form's navigation was under way).
    static func call(_ webView: UIView, _ function: String, _ arguments: Any...) {
        NNWebIslands.shared.send(webView, function, arguments)
    }

    #if DEBUG
    /// `function(arg1, …)` with its result (JSON values; nil for undefined or an error), on main. Agents only (a page's
    /// elements, a synthetic tap: no app data goes to the page).
    static func result(_ webView: UIView, _ function: String, _ arguments: Any..., done: @escaping (Any?) -> Void) {
        let completion: @convention(block) (Any?, Error?) -> Void = { value, _ in done(value) }
        let json = (try? JSONSerialization.data(withJSONObject: arguments)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        _ = webView.perform(sel("evaluateJavaScript:completionHandler:"), with: "\(function)(...\(json))", with: unsafeBitCast(completion, to: AnyObject.self))
    }
    #endif

    static func scrollView(of webView: UIView) -> UIScrollView { webView.value(forKey: "scrollView") as! UIScrollView }

    /// A WKScriptMessage's body, web view, and whether it comes from the main frame of an `nn-web://app` page (whether
    /// that document may use the bridge is NNWebIslands.admit's call).
    static func message(_ message: NSObject) -> (body: Any?, webView: UIView?, mainFrame: Bool) {
        (message.value(forKey: "body"), message.value(forKey: "webView") as? UIView, isPage(message.value(forKey: "frameInfo") as? NSObject))
    }

    /// The URL of the web view's main frame document (at didCommitNavigation: the document that just committed).
    static func url(of webView: UIView) -> URL? { webView.value(forKey: "URL") as? URL }

    /// A WKNavigationAction's request, whether it loads a top-level page (the main frame, or a new window), and whether
    /// the main frame of an `nn-web://app` page started it (its source frame; a frame's own navigation, a sandboxed
    /// frame's too, comes from that frame: an opaque origin has no protocol or host).
    static func navigation(_ action: NSObject) -> (request: URLRequest?, mainFrame: Bool, byPage: Bool) {
        let target = action.value(forKey: "targetFrame") as? NSObject
        return (action.value(forKey: "request") as? URLRequest, target == nil || target?.value(forKey: "mainFrame") as? Bool == true,
                isPage(action.value(forKey: "sourceFrame") as? NSObject))
    }

    /// A WKFrameInfo of the main frame of an `nn-web://app` page.
    static func isPage(_ frame: NSObject?) -> Bool {
        let origin = frame?.value(forKey: "securityOrigin") as? NSObject
        return frame?.value(forKey: "mainFrame") as? Bool == true
            && origin?.value(forKey: "protocol") as? String == "nn-web" && origin?.value(forKey: "host") as? String == "app"
    }

    // MARK: - WKURLSchemeTask

    static func request(of task: NSObject) -> URLRequest? { task.value(forKey: "request") as? URLRequest }

    static func respond(_ task: NSObject, _ response: URLResponse, _ data: Data) {
        head(task, response)
        body(task, data)
        finish(task)
    }

    /// A streamed answer: the response, then its bytes as they come, then its end (or `fail`).
    static func head(_ task: NSObject, _ response: URLResponse) { _ = task.perform(sel("didReceiveResponse:"), with: response) }
    static func body(_ task: NSObject, _ data: Data) { _ = task.perform(sel("didReceiveData:"), with: data) }
    static func finish(_ task: NSObject) { _ = task.perform(sel("didFinish")) }

    /// The error names the task's URL (NSURLErrorFailingURLErrorKey): WebKit passes a scheme task's error on as is, and
    /// a page whose document failed is known by it (NNWebIslands.provisionalFailed; a bare URLError reached it without one).
    static func fail(_ task: NSObject, _ error: Error) {
        let e = error as NSError
        var info = e.userInfo
        if let url = request(of: task)?.url {
            info[NSURLErrorFailingURLErrorKey] = url
            info[NSURLErrorFailingURLStringErrorKey] = url.absoluteString
        }
        _ = task.perform(sel("didFailWithError:"), with: NSError(domain: e.domain, code: e.code, userInfo: info))
    }

    // MARK: - frames

    /// A frame of an island page (an embed, a sandboxed frame of user HTML) must not reach the app's server as the page:
    /// the scheme handler sends the page's requests with the user's cookies (NNWebSchemeHandler). WebKit gives a scheme
    /// task no frame, and a frame's image or script carries neither an Origin nor a Referer, as the page's do; so a
    /// content rule list blocks every load of an `nn-web:` URL (any host: NNWebSchemeHandler serves `app` only) inside a child frame except the island's static stylesheet and navigations (a form the
    /// page posts into a frame, a frame's own form: an Origin tells them apart; a GET navigation: whether the page's main
    /// frame started it, `navigation(_:)`). A browser would send such a frame's subresource without the site's Lax/Strict
    /// cookies; WebKit's content rules can only block it (their `modify-headers` and `redirect` actions do not apply to
    /// scheme tasks:). Compiled once per process (3-7 ms on the simulator),
    /// before WebKit's first page; without it (a compile error, no answer within 2 s) a frame's subresources go as the
    /// page's, as before, until a late answer: the configurations made meanwhile get it then (`withoutFrameRules`; the
    /// islands' one configuration of the process was without it for good).
    private static var frameRules: NSObject?
    private static var withoutFrameRules: [NSObject] = [] // user content controllers configured before the rules came
    /// A snapshot library can clone the page into a child frame. Allow its stylesheet only at the exact
    /// bundled path (in dev, the companion). This URL never goes to the app server (NNWebSchemeHandler).
    private static let frameRulesJSON = #"[{"trigger":{"url-filter":"^nn-web:","load-context":["child-frame"],"resource-type":["image","style-sheet","script","font","raw","svg-document","media","popup","ping","fetch","websocket","other"]},"action":{"type":"block"}},{"trigger":{"url-filter":"^nn-web://app/__nn/web/islands[.]css$","url-filter-is-case-sensitive":true,"load-context":["child-frame"],"resource-type":["style-sheet"]},"action":{"type":"ignore-previous-rules"}}]"#

    private static func compileFrameRules(_ done: @escaping () -> Void) {
        guard let store = (NSClassFromString("WKContentRuleListStore") as AnyObject?)?.perform(sel("defaultStore"))?.takeUnretainedValue() as? NSObject else { return done() }
        typealias Compile = @convention(c) (AnyObject, Selector, NSString, NSString, @escaping @convention(block) (AnyObject?, NSError?) -> Void) -> Void
        let compileSelector = sel("compileContentRuleListForIdentifier:encodedContentRuleList:completionHandler:")
        let compile = unsafeBitCast(store.method(for: compileSelector), to: Compile.self)
        var answered = false
        let finish = { if !answered { answered = true; done() } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { finish() } // a compile that never answers: pages without the rules
        compile(store, compileSelector, "nn-web-frames", frameRulesJSON as NSString) { list, error in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    frameRules = list as? NSObject
                    if let rules = frameRules {
                        for controller in withoutFrameRules { _ = controller.perform(sel("addContentRuleList:"), with: rules) }
                        withoutFrameRules = []
                    }
                    if let error { NSLog("next-native: web islands: the frames' content rules did not compile: %@", error.localizedDescription) }
                    finish()
                }
            }
        }
    }

    // MARK: -

    private static func sel(_ name: String) -> Selector { NSSelectorFromString(name) }

    /// `cls` conforms to WebKit's protocol `name` (its methods are already there, under WebKit's selectors).
    private static func declare(_ cls: AnyClass, _ name: String) {
        if let proto = objc_getProtocol(name), !class_conformsToProtocol(cls, proto) { class_addProtocol(cls, proto) }
    }
}

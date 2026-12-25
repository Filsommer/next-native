// Elements a script in the islands' JS context built into <body> (src/runtime/web/body-markup.js: DataDome's tags.js
// challenge box, a fixed full-screen box with the captcha iframe), shown as Chrome shows them: over the app, in a page
// of the app server's origin (loadHTMLString with the server as base, as the box's document is the server's in
// Chrome: the captcha frame posts its result to that window). The page is body-markup.js's PAGE; native applies the
// islands' ops in it (`__nnBody.apply`) so a frame never reloads, takes touches only in the rects the page reports it
// draws (a hidden device check takes none), and hands a `message` the page's frames posted back to the islands
// (`__nnBodyMessage`, the frame's origin; only from the page's main frame: a frame cannot post as another origin).
// Android: web/NNBodyMarkup.kt.
import UIKit

@MainActor
final class NNBodyMarkup: NSObject {
    static let shared = NNBodyMarkup()
    private var view: NNBodyMarkupView?
    private var webView: UIView?
    private var ready = false
    private var initialNavigation = true
    private var pending: [String] = [] // ops (JSON arrays) that came before the page was ready
    private weak var host: NNWebHost?

    /// `json`: {ops, shown, page} from body-markup.js.
    func apply(_ json: String, host: NNWebHost, origin: URL?) {
        guard let batch = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any], let ops = batch["ops"] as? [Any],
              let data = try? JSONSerialization.data(withJSONObject: ops) else { return }
        if self.host !== host { close() } // another JS context (a dev reload): it starts without markup
        self.host = host
        guard batch["shown"] as? Bool == true else { return close() } // nothing left in <body>: no page
        let opsJSON = String(decoding: data, as: UTF8.self)
        guard let origin, ["https", "http"].contains(origin.scheme?.lowercased() ?? ""), origin.host != nil else { return close() }
        if view == nil { open(page: batch["page"] as? String ?? "", origin: origin) }
        if let view { view.superview?.bringSubviewToFront(view) }
        if ready, let webView { NNWebKit.evaluate(webView, "__nnBody.apply(\(opsJSON))") } else { pending.append(opsJSON) }
    }

    private func open(page: String, origin: URL?) {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard let window = windows.first(where: \.isKeyWindow) ?? windows.first else { return }
        let view = NNBodyMarkupView(frame: window.bounds)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(view)
        self.view = view
        NNWebKit.load { [weak self] ok in
            guard ok, let self, self.view === view else { return }
            let webView = NNWebKit.webView(configuration: NNWebKit.plainConfiguration(messageHandler: NNBodyMessageHandler(self), name: "nnBody"), uiDelegate: self)
            webView.frame = view.bounds
            webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            webView.isOpaque = false
            webView.backgroundColor = .clear
            let scroll = NNWebKit.scrollView(of: webView)
            scroll.backgroundColor = .clear
            scroll.contentInsetAdjustmentBehavior = .never // the whole screen, as Chrome's box covers the viewport (E-142)
            scroll.bounces = false
            view.addSubview(webView)
            self.webView = webView
            NNWebKit.load(webView, html: page, base: origin)
        }
    }

    // The bridge belongs exclusively to the bootstrap document. Do not let a link or
    // a frame navigate the top window to a new document with the same handler.
    @objc(webView:decidePolicyForNavigationAction:decisionHandler:)
    func decidePolicy(_ webView: UIView, action: NSObject, decisionHandler: @escaping @convention(block) (Int) -> Void) {
        guard webView === self.webView else { return decisionHandler(0) }
        let (_, mainFrame, _) = NNWebKit.navigation(action)
        if mainFrame {
            guard initialNavigation else { return decisionHandler(0) }
            initialNavigation = false
        }
        decisionHandler(1)
    }

    func closeIfDetached() { if host == nil { close() } }

    private func close() {
        initialNavigation = true
        if let webView {
            let controller = webView.value(forKeyPath: "configuration.userContentController") as? NSObject
            _ = controller?.perform(NSSelectorFromString("removeScriptMessageHandlerForName:"), with: "nnBody")
        }
        view?.removeFromSuperview()
        (view, webView, ready, pending) = (nil, nil, false, [])
    }

    fileprivate func received(_ message: NSObject) {
        let frame = message.value(forKey: "frameInfo") as? NSObject
        guard frame?.value(forKey: "mainFrame") as? Bool == true, let webView, message.value(forKey: "webView") as? UIView === webView,
              let text = message.value(forKey: "body") as? String,
              let body = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return }
        if body["ready"] as? Bool == true, !ready {
            ready = true
            for ops in pending { NNWebKit.evaluate(webView, "__nnBody.apply(\(ops))") }
            pending = []
        } else if let rects = body["rects"] as? [[Double]] {
            view?.rects = rects.filter { $0.count == 4 }.map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }
        } else if ready, let m = body["message"] as? [String: Any], let origin = body["origin"] as? String,
                  let data = try? JSONSerialization.data(withJSONObject: m) {
            host?.call("__nnBodyMessage", [String(decoding: data, as: UTF8.self), origin])
        }
    }
}

/// The page's place over the window: a touch inside what it draws is its, elsewhere the app's below.
private final class NNBodyMarkupView: UIView {
    var rects: [CGRect] = []
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { rects.contains { $0.contains(point) } }
}

/// WebKit holds a script message handler strongly: this one holds the markup weakly.
private final class NNBodyMessageHandler: NSObject {
    private weak var target: NNBodyMarkup?
    init(_ target: NNBodyMarkup) { self.target = target }

    @objc(userContentController:didReceiveScriptMessage:)
    func didReceive(_ controller: NSObject, message: NSObject) {
        MainActor.assumeIsolated { target?.received(message) }
    }
}

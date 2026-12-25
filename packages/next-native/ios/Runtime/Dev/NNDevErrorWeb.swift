#if DEBUG
// Next's own dev error overlay in a web view: when `next dev` reports a build or
// server error, or JS of the app's client components throws in the islands runtime, a page sheet over the app loads the
// dev server's page for the route, where Next's dev client shows its overlay (title, file, code frame, call stack,
// copy, paging) as on mobile web, in the app's light/dark scheme. Errors thrown natively are rethrown in the page, so
// Next lists them there too. The dev client dismisses the sheet when the error is fixed; the close button and a swipe
// down dismiss it too (the dev button's panel then keeps the error, a tap on it reopens the sheet). Debug builds only.

import UIKit
import WebKit

@MainActor
final class NNDevErrorWeb: NSObject, WKNavigationDelegate, WKScriptMessageHandler, UIAdaptivePresentationControllerDelegate {
    /// `build`: next dev's compile errors (cleared by a clean build); `route`: the route's payload holds a thrown error
    /// or its fetch answered 5xx (cleared by a clean load); `runtime`: the islands runtime threw (cleared by Fast Refresh).
    enum Kind { case build, route, runtime }
    /// An error thrown natively, rethrown in the page.
    struct JSError {
        var name: String, message: String, stack: String?
        /// a promise rejection nothing handled: the page gets the browser's `unhandledrejection` event
        var rejection = false
    }

    private final class Sheet: UIViewController {}

    /// The sheet is over `window`'s page, one on its way in or out too.
    static func covers(_ window: UIWindow) -> Bool {
        var vc = window.rootViewController
        while let top = vc, !(top is Sheet) { vc = top.presentedViewController }
        return vc != nil
    }

    /// The companion's `/__nn/stack-frames`: Next's overlay maps the islands bundle's frames there (the page script).
    var stackFrames: URL?
    private(set) var kind: Kind?
    /// The user closed the sheet on this error: it does not come back by itself until another error arrives.
    private var dismissed: String?
    private var last: (kind: Kind, url: URL, error: JSError?, signature: String)?
    private var controller: UIViewController? {
        didSet { onShown?(controller != nil) }
    }
    /// The sheet is up (NNDevClient: the dev button goes under it).
    var onShown: ((Bool) -> Void)?
    private var webView: WKWebView?
    private var url: URL?
    private var ready = false
    private var queued: [JSError] = []
    private var t0 = 0.0

    /// Shows the dev server's page for `url` (or rethrows `error` in the one shown). `signature` names the error.
    /// `popUp: false` (an error the app's own boundary caught): only into the sheet already shown, else kept for a tap in the dev button's panel.
    func show(_ kind: Kind, url: URL, error: JSError? = nil, signature: String, from host: UIViewController, popUp: Bool = true) {
        guard signature != dismissed else { return }
        dismissed = nil
        last = (kind, url, error, signature)
        if controller != nil, url == self.url {
            if kind != .runtime || self.kind == .runtime { self.kind = kind } // a runtime error does not hide a build error
            if let error { forward(error) }
            return
        }
        guard popUp else { return }
        self.kind = kind
        self.url = url
        t0 = CACurrentMediaTime()
        queued = error.map { [$0] } ?? []
        if let webView { load(url, in: webView); return }
        present(url, from: host)
    }

    /// A tap on the error in the dev button's panel: the last error again, even one the user closed.
    func reopen(from host: UIViewController) {
        guard let last, controller == nil else { return }
        dismissed = nil
        show(last.kind, url: last.url, error: last.error, signature: last.signature, from: host)
    }

    /// The error is fixed (only one of `kind`, when given): the sheet goes away.
    func hide(_ kind: Kind? = nil) {
        guard kind == nil || kind == self.kind else { return }
        dismissed = nil
        last = nil
        controller?.presentingViewController?.dismiss(animated: true)
        teardown()
    }

    private func present(_ url: URL, from host: UIViewController) {
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "nnDevError")
        // at document start: WebKit holds a document-end script until every parser-blocking <script src> has run (a hung
        // one = no dialog, no "none" exit); the script needs no DOM (its ready() polls for Next's overlay host)
        config.userContentController.addUserScript(WKUserScript(source: Self.pageScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.isInspectable = true
        let vc = Sheet()
        vc.view.backgroundColor = .systemBackground
        let close = UIButton(type: .close, primaryAction: UIAction { [weak self] _ in self?.closedByUser() })
        close.accessibilityIdentifier = "nn-dev-error-close"
        for v in [web, close] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            vc.view.addSubview(v)
        }
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: vc.view.topAnchor),
            web.bottomAnchor.constraint(equalTo: vc.view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor),
            close.topAnchor.constraint(equalTo: vc.view.topAnchor, constant: 14),
            close.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor, constant: -14),
        ])
        vc.modalPresentationStyle = .pageSheet // swipe down dismisses
        vc.sheetPresentationController?.prefersGrabberVisible = true
        vc.presentationController?.delegate = self
        controller = vc
        webView = web
        load(url, in: web)
        var top = host
        while let p = top.presentedViewController, !p.isBeingDismissed { top = p }
        if let leaving = top.presentedViewController, let coordinator = leaving.transitionCoordinator { // a sheet still closing
            coordinator.animate(alongsideTransition: nil) { [weak self] _ in if self?.controller === vc { top.present(vc, animated: true) } }
        } else {
            top.present(vc, animated: true)
        }
    }

    /// Loads the page with the app's cookies (a signed-in route renders as in the app).
    private func load(_ url: URL, in web: WKWebView) {
        ready = false
        let store = web.configuration.websiteDataStore.httpCookieStore
        let cookies = HTTPCookieStorage.shared.cookies(for: url) ?? []
        Task {
            for c in cookies { await store.setCookie(c) }
            web.load(URLRequest(url: url))
        }
    }

    private func forward(_ e: JSError) {
        guard ready, let webView else { queued.append(e); return }
        let args = [e.name, e.message, e.stack ?? "\(e.name): \(e.message)", stackFrames?.absoluteString ?? ""].map { s in
            (try? String(decoding: JSONSerialization.data(withJSONObject: s, options: .fragmentsAllowed), as: UTF8.self)) ?? "\"\""
        }
        webView.evaluateJavaScript("window.__nnDevError && __nnDevError.forward(\(args.joined(separator: ",")),\(e.rejection))")
    }

    private func closedByUser() {
        controller?.presentingViewController?.dismiss(animated: true)
        userDismissed()
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { userDismissed() }

    private func userDismissed() {
        dismissed = last?.signature
        NNDevLog.shared.add("info", "next-native: dev error overlay closed (the dev button reopens it)")
        teardown()
    }

    private func teardown() {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "nnDevError")
        webView?.stopLoading()
        webView = nil
        controller = nil
        kind = nil
        url = nil
        queued = []
    }

    // MARK: - WKNavigationDelegate, WKScriptMessageHandler

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        NNDevLog.shared.add("info", String(format: "next-native: dev error overlay: page loaded in %.0f ms", (CACurrentMediaTime() - t0) * 1000))
        let pending = queued
        queued = []
        pending.forEach(forward)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { pageFailed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { pageFailed(error) }

    /// The page did not load (next dev is down): the dev button's panel says why.
    private func pageFailed(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        NNDevLog.shared.add("error", "next-native: dev error overlay: \(error.localizedDescription)")
        hide()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        switch message.body as? String {
        case "ready": // the page script is in this document (at its start): errors queued so far go in, without
            // waiting for the load event (a late image or third-party script: vela-android-sweep)
            ready = true
            let pending = queued
            queued = []
            pending.forEach(forward)
        case "shown":
            NNDevLog.shared.add("info", String(format: "next-native: dev error overlay shown in %.0f ms", (CACurrentMediaTime() - t0) * 1000))
        case "none": // the page has no error to show (fixed meanwhile): the dev button keeps what the app saw
            NNDevLog.shared.add("warn", "next-native: dev error overlay: the page shows no error")
            hide()
        default:
            break
        }
    }

    /// Opens Next's dialog (an error that only raised the issues badge, as an uncaught handler error does) and tells
    /// the app when it is on screen; `forward` reports an error of the app's JS in the page. The Kotlin twin has the
    /// same script (dev/NNDevErrorWeb.kt).
    static let pageScript = """
    (() => {
      if (window.__nnDevError) return;
      const post = (m) => { try { window.webkit ? webkit.messageHandlers.nnDevError.postMessage(m) : nnDevErrorHost.post(m); } catch (_) {} };
      // The issues badge toggles Next's overlay: a click while the dialog is still rendering (a starved device) closes it.
      // So one loop (the forwarded error's open beside the script's own clicked twice in one tick) and a click at most every
      // 2 s (Next keeps a closed dialog mounted, hidden: its presence says nothing); a later call restarts the countdown
      let n = 0, t = 0, clicked = 0;
      const open = () => {
        n = 0;
        if (t) return;
        t = setInterval(() => {
          const r = document.querySelector("nextjs-portal")?.shadowRoot, d = r?.querySelector("[data-nextjs-dialog]");
          if (d && d.getBoundingClientRect().height > 0) { clearInterval(t); t = 0; post("shown"); return; }
          if (++n > 200) { clearInterval(t); t = 0; post("none"); return; }
          const b = n >= 4 && Date.now() - clicked > 2000 && r?.querySelector("[data-issues-open]");
          if (b) { clicked = Date.now(); b.click(); }
        }, 50);
      };
      // Next's dev client listens for errors once the app hydrated: its overlay's host is on the page by then
      const ready = (f) => { let n = 0; const t = setInterval(() => { if (document.querySelector("nextjs-portal") || ++n > 200) { clearInterval(t); f(); } }, 50); };
      window.__nnDevError = {
        forward(name, message, stack, frames, rejection) {
          if (frames) this.frames = frames;
          const e = new Error(message);
          e.name = name;
          e.stack = stack;
          // an event, not a throw: errors of evaluated scripts reach onerror muted ("Script error.", no error object);
          // a rejection nothing handled as the browser reports one (its promise handled here, so the page adds none)
          const event = () => {
            if (!rejection) return new ErrorEvent("error", { error: e, message: e.message });
            const promise = Promise.reject(e);
            promise.catch(() => {});
            return new PromiseRejectionEvent("unhandledrejection", { promise, reason: e });
          };
          ready(() => { window.dispatchEvent(event()); open(); });
        },
      };
      // Next's overlay asks next dev to map an error's frames: those in the islands bundle (next-native://…) go to the
      // companion instead, which has the bundle's source map and answers with Next's code frames (cli/dev/stack-frames.ts)
      const fetch0 = window.fetch;
      window.fetch = function (input, init) {
        const to = window.__nnDevError.frames;
        if (to && input === "/__nextjs_original-stack-frames" && typeof init?.body === "string" && init.body.includes("next-native://"))
          return fetch0.call(this, to, { method: "POST", body: init.body });
        return fetch0.apply(this, arguments);
      };
      post("ready");
      // the "none" countdown from when Next's dev client is on the page, not from the script's start (hydration
      // can take longer than 10 s on a starved device)
      ready(open);
    })();
    """
}
#endif

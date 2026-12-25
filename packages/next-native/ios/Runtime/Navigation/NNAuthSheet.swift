// Sign-in flows that leave the app's origin and come back to it (SPEC §14 "OAuth sign-in").
//
// Auth.js's signIn(), Supabase's signInWithOAuth() or a provider link send the user to another site whose URL names
// the way back to the app's origin: OAuth 2.0's `redirect_uri`, Supabase's `redirect_to` (`returnParameters`). A
// browser follows that in the tab and comes back to the app's callback with the cookies the sign-in request set there
// (state, PKCE verifier). The Safari app has none of the app's cookies (the app's are in its own HTTPCookieStorage),
// so such a URL opens here instead: a sheet with a web view for the provider's pages. The sheet never loads the
// app's origin: the first navigation back to it (the provider's redirect to the callback) closes the sheet, and the
// app navigates to that URL itself, with its own cookies, so the session cookie the callback sets lands in the app's
// jar and the page it redirects to renders natively. Provider cookies stay in WebKit's default store, as a browser
// keeps them (the provider remembers the user next time). Closing the sheet cancels the flow: the page stays.
// Providers that refuse embedded web views (Google, Facebook) open in the system's authentication session instead
// (NNSystemSignIn, next-native.config.json `signIn.systemBrowser`); one that refuses the sheet anyway (its page says
// `disallowed_useragent`) gets a log line and a dev-overlay hint naming the fix. WebKit loads on first use (NNWebKit):
// no cost at launch. Android: app/NNAuthSheet.kt.

import UIKit

@MainActor
final class NNAuthSheet: NSObject, UIAdaptivePresentationControllerDelegate {
    /// Query parameters naming where a flow returns: OAuth 2.0 / OIDC, Supabase, Clerk, common return URLs.
    static let returnParameters: Set<String> = ["redirect_uri", "redirect_to", "redirect_url", "return_to", "returnTo"]
    private static var current: NNAuthSheet?

    private let origin: URL
    private weak var router: NNRouter?
    private let controller: UIViewController
    private var webView: UIView?
    private var pending: URL?
    /// The flows' callbacks (`returnPaths`): the only paths of the app's origin the sheet hands back
    private var callbacks: Set<String> = []

    /// Whether `url` (http(s), another origin) names a way back to `origin` in one of `returnParameters`.
    static func returnsToApp(_ url: URL, origin: URL) -> Bool { !returnPaths(url, origin: origin).isEmpty }

    /// The paths (decoded) of the ways back to `origin` that `url` (http(s), another origin) names in
    /// `returnParameters`: the flow's callbacks.
    static func returnPaths(_ url: URL, origin: URL) -> Set<String> {
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? ""), !NNRouter.isSameOrigin(url, origin),
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return [] }
        return Set(items.compactMap { item in
            guard returnParameters.contains(item.name), let back = item.value.flatMap(URL.init(string:)), NNRouter.isSameOrigin(back, origin) else { return nil }
            return callbackPath(back)
        })
    }

    static func callbackPath(_ url: URL) -> String { url.path(percentEncoded: false).isEmpty ? "/" : url.path(percentEncoded: false) }

    /// Opens `url` in the sheet when it starts a flow that returns to the app (true), else leaves it to the caller.
    static func open(_ url: URL, router: NNRouter) -> Bool {
        if NNSystemSignIn.open(url, router: router) { return true } // Google, Facebook, the app's `signIn.systemBrowser`
        guard let origin = router.bundle?.origin, returnsToApp(url, origin: origin) else { return false }
        if let current { // a second flow while one shows: it takes the sheet
            current.callbacks.formUnion(returnPaths(url, origin: origin))
            current.load(url)
            return true
        }
        let sheet = NNAuthSheet(origin: origin, router: router)
        sheet.callbacks = returnPaths(url, origin: origin)
        current = sheet
        sheet.present(url)
        return true
    }

    private init(origin: URL, router: NNRouter) {
        self.origin = origin
        self.router = router
        let root = UIViewController()
        root.view.backgroundColor = .systemBackground
        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.startAnimating()
        root.view.addSubview(spinner)
        NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: root.view.centerXAnchor),
                                     spinner.centerYAnchor.constraint(equalTo: root.view.centerYAnchor)])
        controller = UINavigationController(rootViewController: root)
        super.init()
        root.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.cancel() })
        controller.modalPresentationStyle = .pageSheet
        controller.presentationController?.delegate = self // a swipe down cancels
        controller.view.accessibilityIdentifier = "nn-auth-sheet"
    }

    private func present(_ url: URL) {
        title(url)
        var top = router?.view.window?.rootViewController
        while let p = top?.presentedViewController, !p.isBeingDismissed { top = p }
        top?.present(controller, animated: true)
        pending = url
        NNWebKit.load { [weak self] ok in
            guard let self, Self.current === self else { return }
            guard ok else { // no WebKit: the system browser, as before
                self.close()
                return UIApplication.shared.open(url)
            }
            let configuration = (NSClassFromString("WKWebViewConfiguration") as! NSObject.Type).init()
            let web = NNWebKit.webView(configuration: configuration, uiDelegate: self)
            web.frame = self.rootView.bounds
            web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            self.rootView.addSubview(web)
            self.webView = web
            if let pending = self.pending { self.load(pending) }
        }
    }

    private var rootView: UIView { (controller as? UINavigationController)?.viewControllers.first?.view ?? controller.view }

    private func load(_ url: URL) {
        title(url)
        guard let webView else { pending = url; return }
        pending = nil
        NNWebKit.load(webView, url)
    }

    private func title(_ url: URL) {
        (controller as? UINavigationController)?.viewControllers.first?.navigationItem.title = url.host
    }

    /// The flow came back to the app's origin: the sheet closes and the app requests `url` (the callback) with its own
    /// cookies, redirects not followed, as the browser tab would have loaded it. Every entry loads again when shown
    /// (signed in or out, pages may differ). The callback's redirect (Auth.js's, to the page the user wanted) takes the
    /// place of the page the flow left (that page loads again when it is the target); an app page's answer is that page;
    /// any other answer (a route handler's error text) shows as a document, as a form post's does.
    private func finish(_ url: URL) {
        close()
        if let router { Self.handBack(url, router: router) }
    }

    /// The hand-back (the sheet's and the system browser's, NNSystemSignIn): the app requests the callback `url` with its
    /// own cookies and shows what it answers (`finish`). `key`: a sealed form_post's key; the first request is then a
    /// POST of the sealed answer (`nn-sealed=…`, off the URL) to the callback, the key in a header (src/auth/server.ts).
    static func handBack(_ url: URL, router: NNRouter, key: String? = nil) {
        router.markStale(except: nil)
        router.invalidatePrefetches()
        var start = url
        var sealed: String?
        if key != nil, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let i = parts.percentEncodedQueryItems?.firstIndex(where: { $0.name == NNSystemSignIn.sealedParam }) {
            sealed = parts.percentEncodedQueryItems?.remove(at: i).value // (base64url: no encoding to undo)
            if parts.percentEncodedQueryItems?.isEmpty == true { parts.percentEncodedQueryItems = nil }
            start = parts.url ?? url
        }
        Task { @MainActor [weak router] in
            var current = start
            do {
                for _ in 0..<5 {
                    var request = URLRequest(url: current)
                    request.setValue("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", forHTTPHeaderField: "Accept")
                    NNDeployments.decorate(&request)
                    if let key, let sealed, current == start {
                        request.httpMethod = "POST"
                        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
                        request.httpBody = Data("\(NNSystemSignIn.sealedParam)=\(sealed)".utf8)
                        request.setValue(key, forHTTPHeaderField: NNSystemSignIn.keyHeader)
                    }
                    let (data, response) = try await NNRouteFetch.session.data(for: request, delegate: NNAuthNoRedirects.shared)
                    NNScriptCookies.received(response) // http://localhost's Secure cookies, as Chrome keeps them
                    guard let router, let page = router.top else { return }
                    let res = response as? HTTPURLResponse
                    let isPage = { (t: String) in router.appRoute(t, from: page.route).flatMap { router.bundle?.routeTable?.match($0) } != nil }
                    var target = current.absoluteString
                    if let status = res?.statusCode, (300..<400).contains(status), let location = res?.value(forHTTPHeaderField: "Location") {
                        target = URL(string: location, relativeTo: current)?.absoluteString ?? location
                        // a redirect to another route handler of the app (Better Auth's /api/auth/error, which redirects
                        // again): requested here too, as the browser follows it (the router has no page for it)
                        if let next = URL(string: target), let origin = router.bundle?.origin, NNRouter.isSameOrigin(next, origin), !isPage(target) {
                            current = next
                            continue
                        }
                    } else if !isPage(target) {
                        return NNFormResponseSheet.show(data, type: NNFormResponseSheet.declaredType(res), encoding: res?.textEncodingName, url: current)
                    }
                    if router.appRoute(target, from: page.route) == page.route {
                        router.refresh(page)
                        NNWebIslands.shared.reloadShownPages() // (a new document on the web: its islands start over too)
                    }
                    else { router.navigate(target, replace: true) }
                    return
                }
            } catch {
                NSLog("next-native: sign-in: the callback %@ failed: %@", current.path, error.localizedDescription)
            }
        }
    }

    private func cancel() {
        close()
    }

    private func close() {
        if Self.current === self { Self.current = nil }
        _ = webView?.perform(NSSelectorFromString("stopLoading"))
        if controller.presentingViewController != nil, !controller.isBeingDismissed { controller.dismiss(animated: true) }
    }

    /// A provider that refuses embedded web views (Google's `Error 403: disallowed_useragent`, also when reached through
    /// another site in the sheet): the fix, in the log and on the dev overlay.
    @objc(webView:didFinishNavigation:)
    func didFinish(_ webView: UIView, navigation: NSObject?) {
        let host = (webView.value(forKey: "URL") as? URL)?.host ?? "the provider"
        let check: @convention(block) (Any?, Error?) -> Void = { result, _ in
            guard result as? Bool == true else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { NNAuthSheet.refused(host) } }
        }
        _ = webView.perform(NSSelectorFromString("evaluateJavaScript:completionHandler:"),
                            with: "!!document.body && document.body.innerText.indexOf('disallowed_useragent') >= 0", with: check)
    }

    static func refused(_ host: String) {
        let message = "\(host) refuses sign-in in an embedded web view (disallowed_useragent): open it in the system browser. "
            + "Add \"\(host)\" to signIn.systemBrowser in next-native.config.json (Google and Facebook are there by default) and "
            + "withNativeSignIn (@next-native/core/auth) to the app's callback route (docs/guides/sign-in-with-google.md)."
        NSLog("next-native: sign-in: %@", message)
        #if DEBUG
        NNDevClient.shared?.notice("Sign-in refused", message)
        #endif
    }

    nonisolated func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        MainActor.assumeIsolated { close() }
    }

    // MARK: - WKNavigationDelegate / WKUIDelegate (by selector: the runtime does not link WebKit)

    @objc(webView:decidePolicyForNavigationAction:decisionHandler:)
    func decidePolicy(_ webView: UIView, action: NSObject, decisionHandler: @escaping @convention(block) (Int) -> Void) {
        let (request, mainFrame, _) = NNWebKit.navigation(action)
        guard mainFrame, let url = request?.url else { return decisionHandler(1) }
        let scheme = url.scheme?.lowercased() ?? ""
        if ["http", "https"].contains(scheme), NNRouter.isSameOrigin(url, origin) {
            decisionHandler(0)
            // only the flow's callback, as NNSystemSignIn: a link on a page in the sheet to another path of the app's
            // origin does not make the app request it with its cookies (SameSite=Strict ones too; antigravity-security M7)
            guard callbacks.contains(Self.callbackPath(url)) else {
                return NSLog("next-native: sign-in: a page in the sheet went to %@, not the flow's callback: not followed", url.path) // (never the query)
            }
            if (request?.httpMethod ?? "GET").uppercased() != "GET" {
                // a callback POSTed (a form_post the authorize URL did not announce: such flows open in the system
                // browser, NNSystemSignIn.formPost): its body is not readable here
                NSLog("next-native: sign-in: the provider POSTs back to %@ (form_post) from the sheet: add its host to signIn.systemBrowser; the sheet closed", url.path) // (never the query: a code)
                return close()
            }
            return finish(url)
        }
        if !["http", "https", "about", "blob", "data"].contains(scheme) { // a provider's own app or another scheme
            decisionHandler(0)
            return confirmOpen(url)
        }
        decisionHandler(1)
        title(url)
    }

    /// Another app (a custom scheme) opens only once the user says so, as Safari asks "Open in “App”?": a page in the
    /// sheet must not launch apps by itself (Android: NNAuthSheet.confirmOpen).
    private func confirmOpen(_ url: URL) {
        let scheme = url.scheme ?? ""
        let alert = UIAlertController(title: "Open in another app?", message: "This page wants to open a “\(scheme):” link.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Open", style: .default) { _ in UIApplication.shared.open(url) })
        var top: UIViewController = controller
        while let p = top.presentedViewController { top = p }
        top.present(alert, animated: true)
    }

    /// A provider page's window.open (a popup): loaded in the sheet's web view.
    @objc(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:)
    func createWebView(_ webView: UIView, configuration: NSObject, action: NSObject, features: NSObject) -> UIView? {
        if let request = NNWebKit.navigation(action).request { _ = webView.perform(NSSelectorFromString("loadRequest:"), with: request) }
        return nil
    }
}

/// The callback's own answer, not the page it redirects to (the router loads that).
private final class NNAuthNoRedirects: NSObject, URLSessionTaskDelegate {
    static let shared = NNAuthNoRedirects()
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

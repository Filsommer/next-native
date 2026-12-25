// Sign-in flows that must run in the system's browser session (SPEC §14 "OAuth sign-in", docs/guides/
// sign-in-with-google.md; Android: app/NNSystemSignIn.kt, lockstep).
//
// Google and Facebook refuse embedded web views (the in-app sheet, NNAuthSheet): a flow to them opens in an
// ASWebAuthenticationSession instead, whose cookies are Safari's, not the app's. The flow is marked: `~nn-sign-in`
// appended to the authorize URL's `state` (OAuth's `redirect_uri` returns to the app; providers send `state` back
// as it was), or `nn-sign-in=1` added to a broker's return URL (Supabase's `redirect_to`). The provider redirects to
// the app's callback in that browser; the server's helper (next-native/auth, one line in the route file) answers a
// marked request with a redirect to `<scheme>:/<callback path>?<its query, the mark off>`, which the session hands to
// this app only. The app then requests the callback with its own cookie jar (NNAuthSheet.handBack, as after the
// sheet), where the sign-in started: the library's state / PKCE / nonce checks run unchanged and the session cookie
// lands in the app. Cancel, a dismissed sheet or an error leave the page as it was (the sheet's states).
// A provider that answers with a POST (`response_mode=form_post`: Sign in with Apple's web flow) always opens here (the
// sheet cannot hand a POST back): the mark carries a random key per flow (`~nn-sign-in.<key>`); the helper seals the
// POSTed form with it and answers `<scheme>:/<path>?nn-sealed=…`; the hand-back sends the key in a header and the
// helper gives the form to the library's POST handler.
// While the session's sheet is up the page is "away", as a browser page the user left for the provider: `visibilitychange`
// (hidden) and `pagehide` (persisted); when it closes, `visibilitychange` (visible) and `pageshow` (persisted: the page
// is still the one that called location.assign, as a browser's back-forward cache gives it back), then the outcome as
// next-native/auth `onSystemSignInEnd` sees it (`nn-system-sign-in`, NNModuleEvents: success / cancel / error), before
// a success hands the callback back (Android: the activity's own lifecycle, NNSystemSignIn.kt; juno-native-apis).
// next-native.config.json `signIn` (src/cli/sign-in.ts) arrives as Info.plist `NNSignIn`; without it the defaults.
// AuthenticationServices loads on first use (dlopen) and is reached by selector, as WebKit is (NNWebKit): nothing at
// launch.

import ObjectiveC
import Security
import UIKit

@MainActor
enum NNSystemSignIn {
    static let stateMark = "~nn-sign-in"
    static let returnParam = "nn-sign-in"
    static let defaultHosts = ["accounts.google.com", "facebook.com", "appleid.apple.com", "provider=google", "provider=facebook", "provider=apple"]
    static let keyHeader = "X-Next-Native-Sign-In"
    static let sealedParam = "nn-sealed"
    /// The page is away while the session's sheet is up / back when it closed (NNWebPlatformIOS "lifecycle").
    nonisolated static let didPresent = Notification.Name("NNSystemSignInDidPresent")
    nonisolated static let didReturn = Notification.Name("NNSystemSignInDidReturn")
    /// The outcome's window event (next-native/auth onSystemSignInEnd): detail `{type: "success" | "cancel" | "error", message?}`.
    static let endEvent = "nn-system-sign-in"

    /// A flow's key: 32 random bytes, base64url (43 characters, unreserved in a URL).
    static func newKey() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        arc4random_buf(&bytes, bytes.count) // (the system's CSPRNG; cannot fail, where SecRandomCopyBytes' failure left zeros)
        return Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// Whether the flow asks the provider to answer with a POST (`response_mode=form_post`).
    static func formPost(_ url: URL) -> Bool {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains { $0.name == "response_mode" && $0.value == "form_post" } == true
    }

    struct Config {
        /// hosts (and below) / `name=value` query parameters; nil = every sign-in flow
        var systemBrowser: [String]? = NNSystemSignIn.defaultHosts
        var scheme = NNDeepLink.scheme
        var ephemeral = false
        var https = false
    }

    static let config: Config = {
        var c = Config()
        guard let d = Bundle.main.object(forInfoDictionaryKey: "NNSignIn") as? [String: Any] else { return c }
        if d["systemBrowser"] as? String == "all" { c.systemBrowser = nil }
        else if let list = d["systemBrowser"] as? [String] { c.systemBrowser = list.map { $0.lowercased() } }
        if let s = d["scheme"] as? String, !s.isEmpty { c.scheme = s.lowercased() }
        c.ephemeral = d["ephemeral"] as? Bool ?? false
        c.https = d["callback"] as? String == "https"
        return c
    }()

    /// The way back to `origin` that `url` names (a `NNAuthSheet.returnParameters` query item), if it is a flow.
    static func returnItem(_ url: URL, origin: URL) -> (name: String, url: URL)? {
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? ""), !NNRouter.isSameOrigin(url, origin),
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        for item in items where NNAuthSheet.returnParameters.contains(item.name) {
            if let value = item.value, let back = URL(string: value), NNRouter.isSameOrigin(back, origin) { return (item.name, back) }
        }
        return nil
    }

    /// Whether the flow `url` opens in the system browser: its host is an entry or below one, one of its query
    /// parameters is an entry `name=value`, or the app said "all".
    static func wants(_ url: URL, list: [String]?) -> Bool {
        guard let list else { return true }
        let host = url.host?.lowercased() ?? ""
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        return list.contains { entry in
            if let eq = entry.firstIndex(of: "=") {
                let name = entry[..<eq], value = entry[entry.index(after: eq)...]
                return items.contains { $0.name.lowercased() == name && $0.value?.lowercased() == String(value) }
            }
            return host == entry || host.hasSuffix("." + entry)
        }
    }

    /// `url` with the mark: `state` + `~nn-sign-in.<key>` when the way back is OAuth's `redirect_uri` (a `state` of its
    /// own when there is none), else `nn-sign-in=1` added to the return URL in `returnName`.
    static func marked(_ url: URL, returnName: String, key: String) -> URL {
        guard var c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        var items = c.percentEncodedQueryItems ?? []
        if returnName == "redirect_uri" {
            let mark = stateMark + "." + key
            if let i = items.firstIndex(where: { $0.name == "state" }) { items[i].value = (items[i].value ?? "") + mark }
            else { items.append(URLQueryItem(name: "state", value: mark)) }
        } else if let i = items.firstIndex(where: { $0.name == returnName }), let raw = items[i].value?.removingPercentEncoding {
            let back = raw + (raw.contains("?") ? "&" : "?") + returnParam + "=1"
            items[i].value = back.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-._~")))
        }
        c.percentEncodedQueryItems = items
        return c.url ?? url
    }

    /// The callback URL on the app's origin for the session's answer `answer`, when it is the flow's way back `back`:
    /// `<scheme>:/<path>?<query>` (the helper's) or, with `signIn.callback` https, the callback itself.
    static func callback(_ answer: URL, back: URL, scheme: String) -> URL? {
        if answer.scheme?.lowercased() == scheme {
            var c = URLComponents()
            c.scheme = back.scheme; c.host = back.host; c.port = back.port
            c.percentEncodedPath = answer.path(percentEncoded: true)
            c.percentEncodedQuery = answer.query(percentEncoded: true)
            guard c.percentEncodedPath == back.path(percentEncoded: true) else { return nil } // only the flow's own callback
            return c.url
        }
        guard NNRouter.isSameOrigin(answer, back), answer.path(percentEncoded: true) == back.path(percentEncoded: true) else { return nil }
        return answer
    }

    // MARK: - The session

    private static var session: NSObject?
    private static var flow = 0
    private static let anchor = NNSignInAnchor()

    /// Opens `url` in the system's browser session when it is a flow that needs it (true), else leaves it to the sheet.
    static func open(_ url: URL, router: NNRouter) -> Bool {
        guard let origin = router.bundle?.origin, let (name, back) = returnItem(url, origin: origin),
              wants(url, list: config.systemBrowser) || formPost(url) else { return false }
        guard dlopen("/System/Library/Frameworks/AuthenticationServices.framework/AuthenticationServices", RTLD_NOW) != nil,
              let cls = NSClassFromString("ASWebAuthenticationSession") else { return false } // (the sheet, as before)
        flow += 1
        let id = flow
        if let session {
            // a second sign-in replaces the first; its session starts once the first one's sheet is gone (started at
            // once, while that one is still being dismissed, it never shows: measured, report §4.1 case 11)
            _ = session.perform(NSSelectorFromString("cancel"))
            self.session = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { MainActor.assumeIsolated { if id == flow { _ = open(url, router: router) } } }
            return true
        }
        // (a form_post cannot be caught as an https callback: it is a POST the browser must make; the scheme path)
        let https = config.https && back.scheme == "https" && !formPost(url) && NSClassFromString("ASWebAuthenticationSessionCallback") != nil
        let key = newKey()
        let start = https ? url : marked(url, returnName: name, key: key)
        let scheme = config.scheme
        let done: @convention(block) (NSURL?, NSError?) -> Void = { answer, error in
            DispatchQueue.main.async { MainActor.assumeIsolated { finished(id, answer as URL?, error, back: back, scheme: scheme, key: key, router: router) } }
        }
        let block = unsafeBitCast(done, to: AnyObject.self)
        let made: NSObject?
        if https, let callbackClass = NSClassFromString("ASWebAuthenticationSessionCallback") as? NSObject.Type,
           (callbackClass as AnyObject).responds(to: NSSelectorFromString("callbackWithHTTPSHost:path:")),
           let cb = (callbackClass as AnyObject).perform(NSSelectorFromString("callbackWithHTTPSHost:path:"), with: back.host ?? "", with: back.path)?.takeUnretainedValue() {
            made = initialize(cls, "initWithURL:callback:completionHandler:", start, cb, block)
        } else {
            made = initialize(cls, "initWithURL:callbackURLScheme:completionHandler:", start, scheme as NSString, block)
        }
        guard let s = made else { return false }
        if let proto = objc_getProtocol("ASWebAuthenticationPresentationContextProviding"), !class_conformsToProtocol(NNSignInAnchor.self, proto) {
            class_addProtocol(NNSignInAnchor.self, proto)
        }
        anchor.window = router.view.window
        s.setValue(anchor, forKey: "presentationContextProvider")
        s.setValue(config.ephemeral, forKey: "prefersEphemeralWebBrowserSession")
        typealias Start = @convention(c) (AnyObject, Selector) -> Bool
        let startSel = NSSelectorFromString("start")
        guard let imp = NNObjC.instanceMethod(cls, startSel), unsafeBitCast(imp, to: Start.self)(s, startSel) else {
            NSLog("next-native: sign-in: the system's authentication session did not start; %@ opens in the sheet", url.host ?? "")
            return false
        }
        session = s
        NotificationCenter.default.post(name: didPresent, object: nil)
        NSLog("next-native: sign-in: %@ in the system browser (returns to %@ by %@)", url.host ?? "", back.path, https ? "https" : scheme)
        return true
    }

    /// `[[cls alloc] <selector>url, second, completion]`
    private static func initialize(_ cls: AnyClass, _ selector: String, _ url: URL, _ second: AnyObject, _ done: AnyObject) -> NSObject? {
        let sel = NSSelectorFromString(selector)
        guard let imp = NNObjC.instanceMethod(cls, sel) else { return nil }
        typealias Init = @convention(c) (AnyObject, Selector, NSURL, AnyObject, AnyObject) -> Unmanaged<NSObject>?
        let allocated = (cls as AnyObject).perform(NSSelectorFromString("alloc"))! // +1, consumed by init
        return unsafeBitCast(imp, to: Init.self)(allocated.takeUnretainedValue(), sel, url as NSURL, second, done)?.takeRetainedValue()
    }

    private static func finished(_ id: Int, _ answer: URL?, _ error: NSError?, back: URL, scheme: String, key: String, router: NNRouter?) {
        guard id == flow else { return } // a replaced flow
        session = nil
        NotificationCenter.default.post(name: didReturn, object: nil)
        guard let answer else {
            // ASWebAuthenticationSessionError.canceledLogin (1): Cancel, or the sheet swiped away: the page stays
            if error?.code != 1 { NSLog("next-native: sign-in: the session ended: %@", error?.localizedDescription ?? "?") }
            return ended(error?.code == 1 ? "cancel" : "error", error?.code == 1 ? nil : error?.localizedDescription ?? "the sign-in session ended")
        }
        guard let url = callback(answer, back: back, scheme: scheme), let router else {
            ended("error", "the sign-in did not come back to its callback")
            return NSLog("next-native: sign-in: %@:%@ is not the flow's way back (%@): ignored", answer.scheme ?? "", answer.path, back.path) // (never the query: the code)
        }
        ended("success", nil)
        // a sealed form_post: the helper opens it with the flow's key (a header: never in a URL)
        let sealed = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains { $0.name == sealedParam } == true
        NNAuthSheet.handBack(url, router: router, key: sealed ? key : nil)
    }
}

extension NNSystemSignIn {
    /// The flow's outcome on the page's window (next-native/auth onSystemSignInEnd; Android: NNSystemSignIn.ended).
    static func ended(_ type: String, _ message: String?) {
        var detail: [String: Any] = ["type": type]
        if let message { detail["message"] = message }
        NNModuleEvents.emit(endEvent, detail: detail)
    }
}

/// ASWebAuthenticationPresentationContextProviding: the app's window.
final class NNSignInAnchor: NSObject {
    weak var window: UIWindow?
    @objc(presentationAnchorForWebAuthenticationSession:)
    func presentationAnchor(_ session: NSObject) -> UIWindow {
        guard Thread.isMainThread else { return DispatchQueue.main.sync { presentationAnchor(session) } } // (NS_SWIFT_UI_ACTOR: main)
        return MainActor.assumeIsolated {
            window ?? UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? UIWindow()
        }
    }
}

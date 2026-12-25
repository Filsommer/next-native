// navigator.credentials' native half on iOS (src/runtime/web/credentials.js holds WebAuthn's checks): passkeys through
// AuthenticationServices' platform provider (ASAuthorizationPlatformPublicKeyCredentialProvider + ASAuthorizationController),
// the system's passkey sheet (iCloud Keychain, a password manager's provider, a phone nearby by QR / hybrid).
// `__nnWeb.webauthn(kind, json, callback)`:
//   "create" / "get": json is PublicKeyCredentialCreationOptionsJSON / …RequestOptionsJSON; resolves
//     RegistrationResponseJSON / AuthenticationResponseJSON, or rejects with a DOMException name;
//   "available": resolves "true" when the device can verify its owner (a passcode / Face ID: LAContext);
//   "cancel": ends the ceremony on screen (ASAuthorizationController.cancel); "supported": true (a sync answer).
// The system checks the rp id against the app's associated domains (the `webcredentials:<domain>` entitlement:
// next-native.config.json `passkeys.domains`, and the domain's apple-app-site-association naming the app): without
// both the sheet does not show and the call rejects NotAllowedError with iOS's reason. clientDataJSON is the system's
// (origin `https://<rp id>`). ES256 only (the platform authenticator's one algorithm); prf / largeBlob are not passed.
//
// AuthenticationServices and LocalAuthentication are not linked: the first call dlopens them (an app that never uses a
// passkey does not load them, as AppleSignInModule).

import Foundation
import JavaScriptCore
import ObjectiveC
import UIKit

final class NNWebAuthn: NSObject {
    private static let services = "/System/Library/Frameworks/AuthenticationServices.framework/AuthenticationServices"
    private static let localAuth = "/System/Library/Frameworks/LocalAuthentication.framework/LocalAuthentication"
    private static var handle: UnsafeMutableRawPointer? = {
        let h = dlopen(services, RTLD_NOW)
        for name in ["ASAuthorizationControllerDelegate", "ASAuthorizationControllerPresentationContextProviding"] {
            if let p = objc_getProtocol(name), !class_conformsToProtocol(NNWebAuthn.self, p) { class_addProtocol(NNWebAuthn.self, p) }
        }
        return h
    }()
    private static var current: NNWebAuthn? // the ceremony on screen (the controller holds its delegate weakly)
    /// The start JS asked for while `current` (cancelled) goes away: only the last one (JS has rejected the ones before it).
    private static var queued: (create: Bool, json: String, done: (String?, String) -> Void)?

    private var done: ((String?, String) -> Void)?
    private var controller: NSObject?
    private var cancelled = false // JS has rejected it (abort / timeout); the controller's cancel may wait for the sheet
    private var cancelSent = false
    private var shown = false // the app resigned active since performRequests: the system's sheet is up
    private var create = false
    private var credProps = false

    /// Adds `webauthn` to the context's `__nnWeb` (NNWebPlatformIOS.install).
    static func install(host: NNWebHost, context: JSContext) {
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ [weak host] (kind: String, json: String, callback: Int) -> NSObject in
            if kind == "supported" { return NSNumber(value: true) }
            DispatchQueue.main.async {
                let finish: (String?, String) -> Void = { error, value in host?.call("__nnWebResolve", [callback, error ?? NSNull(), value]) }
                switch kind {
                case "cancel": cancel()
                case "available": finish(nil, available() ? "true" : "false")
                default: start(kind == "create", json, finish)
                }
            }
            return NSNull()
        } as @convention(block) (String, String, Int) -> NSObject, forKeyedSubscript: "webauthn" as NSString)
    }

    /// isUserVerifyingPlatformAuthenticatorAvailable: the owner can be verified (LAPolicyDeviceOwnerAuthentication).
    private static func available() -> Bool {
        guard dlopen(localAuth, RTLD_NOW) != nil, let type = NSClassFromString("LAContext") as? NSObject.Type else { return false }
        let context = type.init()
        let sel = NSSelectorFromString("canEvaluatePolicy:error:")
        guard let imp = NNObjC.instanceMethod(type, sel) else { return false }
        typealias Can = @convention(c) (AnyObject, Selector, Int, UnsafeMutablePointer<NSError?>?) -> Bool
        return unsafeBitCast(imp, to: Can.self)(context, sel, 2, nil)
    }

    private static func start(_ create: Bool, _ json: String, _ done: @escaping (String?, String) -> Void) {
        observe()
        // JS aborted the one on screen (a new startRegistration / startAuthentication aborts the last): this one starts
        // when iOS has ended it and its sheet is gone (a controller performing while another's sheet is up shows both)
        if let c = current {
            guard c.cancelled else { return done("OperationError", "A request is already pending.") }
            queued?.done("AbortError", "The operation was aborted.") // (settled in JS already: JS has one ceremony)
            queued = (create, json, done)
            return
        }
        guard handle != nil, let providerClass = NSClassFromString("ASAuthorizationPlatformPublicKeyCredentialProvider"),
              let controllerClass = NSClassFromString("ASAuthorizationController"),
              let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
              let challenge = bytes(o["challenge"]) else { return done("NotSupportedError", "The platform authenticator is not available.") }
        let rpId = create ? (o["rp"] as? [String: Any])?["id"] as? String : o["rpId"] as? String
        guard let rpId, !rpId.isEmpty else { return done("SecurityError", "The relying party ID is not a valid domain.") }
        guard let provider = initialize(providerClass, "initWithRelyingPartyIdentifier:", rpId as NSString) else {
            return done("NotSupportedError", "The platform authenticator is not available.")
        }
        let request: NSObject?
        var credProps = false
        if create {
            let user = o["user"] as? [String: Any] ?? [:]
            let params = (o["pubKeyCredParams"] as? [[String: Any]] ?? []).compactMap { $0["alg"] as? Int }
            guard params.contains(-7) else {
                return done("NotSupportedError", "The platform authenticator supports ES256 (-7) only: pubKeyCredParams lists none of it.")
            }
            request = send(provider, "createCredentialRegistrationRequestWithChallenge:name:userID:",
                           challenge as NSData, (user["name"] as? String ?? "") as NSString, (bytes(user["id"]) ?? Data()) as NSData)
            if let r = request {
                if let name = user["displayName"] as? String, !name.isEmpty { set(r, "displayName", name) }
                set(r, "attestationPreference", o["attestation"] as? String ?? "none")
                set(r, "userVerificationPreference", (o["authenticatorSelection"] as? [String: Any])?["userVerification"] as? String ?? "preferred")
                set(r, "excludedCredentials", descriptors(o["excludeCredentials"])) // iOS 17.4+
            }
            credProps = ((o["extensions"] as? [String: Any])?["credProps"] as? Bool) == true
        } else {
            request = send(provider, "createCredentialAssertionRequestWithChallenge:", challenge as NSData)
            if let r = request {
                set(r, "userVerificationPreference", o["userVerification"] as? String ?? "preferred")
                if let allowed = descriptors(o["allowCredentials"]), !allowed.isEmpty { set(r, "allowedCredentials", allowed) }
            }
        }
        guard let request, let controller = initialize(controllerClass, "initWithAuthorizationRequests:", [request] as NSArray) else {
            return done("NotSupportedError", "The platform authenticator is not available.")
        }
        let ceremony = NNWebAuthn()
        ceremony.done = done
        ceremony.create = create
        ceremony.credProps = credProps
        ceremony.controller = controller
        current = ceremony
        controller.setValue(ceremony, forKey: "delegate")
        controller.setValue(ceremony, forKey: "presentationContextProvider")
        _ = controller.perform(NSSelectorFromString("performRequests"))
    }

    /// JS's abort / timeout of its ceremony: the queued start when there is one (the last JS started), else the one on screen.
    private static func cancel() {
        if let q = queued { queued = nil; return q.done("AbortError", "The operation was aborted.") }
        current?.cancel()
    }

    // A controller cancelled before its sheet is up ends at once (didCompleteWithError), yet the system still shows the
    // sheet afterwards, with nothing left to dismiss it (passkeys-skeptic §2.1: an abort 200 ms after the start). So the
    // cancel waits for the sheet (the app resigns active as it comes up; 30 s at most: a starved simulator took more than
    // 10 s to show it), and a queued start waits for the sheet to go (the app active again; 10 s at most): one sheet at a
    // time, none left behind.
    private func cancel() {
        guard !cancelled else { return }
        cancelled = true
        guard let c = controller, c.responds(to: NSSelectorFromString("cancel")) else { return finish("AbortError", "The operation was aborted.") }
        if shown || MainActor.assumeIsolated({ UIApplication.shared.applicationState }) != .active { return sendCancel() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in self?.sendCancel() }
    }

    private func sendCancel() {
        guard cancelled, !cancelSent, let c = controller else { return }
        cancelSent = true
        _ = c.perform(NSSelectorFromString("cancel")) // didCompleteWithError (canceled) follows
    }

    private func finish(_ error: String?, _ value: String) {
        if Self.current === self { Self.current = nil }
        controller = nil
        done?(error, value)
        done = nil
        guard Self.queued != nil else { return }
        if MainActor.assumeIsolated({ UIApplication.shared.applicationState }) == .active { return Self.startQueued() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { Self.startQueued() } // (else didBecomeActive starts it)
    }

    /// The queued start, once the cancelled ceremony's sheet is gone.
    private static func startQueued() {
        guard current == nil, let q = queued else { return }
        queued = nil
        start(q.create, q.json, q.done)
    }

    /// The sheet's coming and going, as the app sees it (the sheet is another process's: AuthenticationServicesUI).
    private static var observing = false
    private static func observe() {
        guard !observing else { return }
        observing = true
        NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            guard let c = current else { return }
            c.shown = true
            c.sendCancel()
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            startQueued()
        }
    }

    // MARK: ASAuthorizationControllerDelegate / PresentationContextProviding (by selector)

    // The SDK declares both protocols NS_SWIFT_UI_ACTOR (their calls come on main); one that came elsewhere goes to main
    // (finish and the anchor read UIKit; the ceremony's state is main's).

    @objc(authorizationController:didCompleteWithAuthorization:)
    func didComplete(_ controller: NSObject, authorization: NSObject) {
        guard Thread.isMainThread else { return DispatchQueue.main.async { self.didComplete(controller, authorization: authorization) } }
        guard let c = authorization.value(forKey: "credential") as? NSObject,
              let id = Self.read(c, "credentialID"), let clientData = Self.read(c, "rawClientDataJSON") else {
            return finish("UnknownError", "The authenticator answered without a credential.")
        }
        let crossPlatform = c.responds(to: NSSelectorFromString("attachment")) && (c.value(forKey: "attachment") as? Int) == 1
        var out: [String: Any] = ["id": Self.b64url(id), "rawId": Self.b64url(id), "type": "public-key",
                                  "authenticatorAttachment": crossPlatform ? "cross-platform" : "platform"]
        if create {
            guard let attestation = Self.read(c, "rawAttestationObject") else { return finish("UnknownError", "The authenticator answered without an attestation object.") }
            out["response"] = ["clientDataJSON": Self.b64url(clientData), "attestationObject": Self.b64url(attestation),
                               "transports": crossPlatform ? [] : ["hybrid", "internal"]]
            out["clientExtensionResults"] = credProps ? ["credProps": ["rk": true]] : [:] // platform passkeys are discoverable
        } else {
            guard let authData = Self.read(c, "rawAuthenticatorData"), let signature = Self.read(c, "signature") else {
                return finish("UnknownError", "The authenticator answered without a signature.")
            }
            var response: [String: Any] = ["clientDataJSON": Self.b64url(clientData), "authenticatorData": Self.b64url(authData), "signature": Self.b64url(signature)]
            if let user = Self.read(c, "userID"), !user.isEmpty { response["userHandle"] = Self.b64url(user) }
            out["response"] = response
            out["clientExtensionResults"] = [String: Any]()
        }
        finish(nil, NNWebHost.json(out))
    }

    @objc(authorizationController:didCompleteWithError:)
    func didFail(_ controller: NSObject, error: NSError) {
        guard Thread.isMainThread else { return DispatchQueue.main.async { self.didFail(controller, error: error) } }
        NSLog("next-native: passkey %@: %@ %ld %@", create ? "create" : "get", error.domain, error.code, error.localizedDescription)
        // ASAuthorizationError: 1001 canceled (also a sheet with no passkey to offer, as Safari), 1006 matchedExcludedCredential
        // (iOS 18); 1004 failed (the app is not associated with the rp id's domain: iOS's text in the message)
        switch error.code {
        case 1001: finish("NotAllowedError", "")
        case 1006: finish("InvalidStateError", "The user attempted to register an authenticator that contains one of the credentials already registered with the relying party.")
        default: finish("NotAllowedError", error.localizedDescription)
        }
    }

    @objc(presentationAnchorForAuthorizationController:)
    func presentationAnchor(_ controller: NSObject) -> UIWindow {
        guard Thread.isMainThread else { return DispatchQueue.main.sync { presentationAnchor(controller) } }
        return MainActor.assumeIsolated {
            NNIslandsRuntime.shared.presentingViewController?.view.window
                ?? UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? UIWindow()
        }
    }

    // MARK: helpers

    private static func b64url(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private static func bytes(_ v: Any?) -> Data? {
        guard var s = v as? String else { return nil }
        s = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        s += String(repeating: "=", count: (4 - s.count % 4) % 4)
        return Data(base64Encoded: s)
    }

    private static func read(_ o: NSObject, _ key: String) -> Data? {
        o.responds(to: NSSelectorFromString(key)) ? o.value(forKey: key) as? Data : nil
    }

    /// KVC set, only where the class has the property (excludedCredentials: iOS 17.4).
    private static func set(_ o: NSObject, _ key: String, _ value: Any?) {
        guard let value else { return }
        let setter = "set" + key.prefix(1).uppercased() + key.dropFirst() + ":"
        if o.responds(to: NSSelectorFromString(setter)) { o.setValue(value, forKey: key) }
    }

    /// PublicKeyCredentialDescriptorJSON list → ASAuthorizationPlatformPublicKeyCredentialDescriptor list.
    private static func descriptors(_ v: Any?) -> [NSObject]? {
        guard let list = v as? [[String: Any]], let type = NSClassFromString("ASAuthorizationPlatformPublicKeyCredentialDescriptor") else { return nil }
        return list.compactMap { d in bytes(d["id"]).flatMap { initialize(type, "initWithCredentialID:", $0 as NSData) } }
    }

    /// [[cls alloc] <sel>arg]
    private static func initialize(_ cls: AnyClass, _ sel: String, _ arg: AnyObject) -> NSObject? {
        let s = NSSelectorFromString(sel)
        guard let imp = NNObjC.instanceMethod(cls, s), let allocated = (cls as AnyObject).perform(NSSelectorFromString("alloc")) else { return nil }
        typealias Init = @convention(c) (AnyObject, Selector, AnyObject) -> Unmanaged<NSObject>?
        return unsafeBitCast(imp, to: Init.self)(allocated.takeUnretainedValue(), s, arg)?.takeRetainedValue()
    }

    /// [o <sel>a] / [o <sel>a name:b userID:c]: the provider's request factories (+0 results).
    private static func send(_ o: NSObject, _ sel: String, _ a: AnyObject, _ b: AnyObject? = nil, _ c: AnyObject? = nil) -> NSObject? {
        let s = NSSelectorFromString(sel)
        guard o.responds(to: s), let imp = NNObjC.instanceMethod(type(of: o), s) else { return nil }
        if let b, let c {
            typealias Three = @convention(c) (AnyObject, Selector, AnyObject, AnyObject, AnyObject) -> Unmanaged<NSObject>?
            return unsafeBitCast(imp, to: Three.self)(o, s, a, b, c)?.takeUnretainedValue()
        }
        typealias One = @convention(c) (AnyObject, Selector, AnyObject) -> Unmanaged<NSObject>?
        return unsafeBitCast(imp, to: One.self)(o, s, a)?.takeUnretainedValue()
    }
}

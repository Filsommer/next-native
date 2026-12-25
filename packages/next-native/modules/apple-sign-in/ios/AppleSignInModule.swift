// `next-native/auth` signInWithApple on iOS (docs/guides/sign-in-with-apple.md; the
// twin of ../android/AppleSignInModule.kt, which runs Apple's web flow): Sign in with Apple's native sheet through
// AuthenticationServices (ASAuthorizationAppleIDProvider + ASAuthorizationController), loaded on first use (dlopen) and
// reached by selector, as the system browser's session is (Navigation/NNSystemSignIn.swift): nothing at launch, no
// framework linked. Needs next-native.config.json `signIn.apple` (the com.apple.developer.applesignin entitlement;
// Info.plist NNSignIn.apple says so): without it the call rejects ERR_NOT_CONFIGURED before any sheet.
//
// signIn({scopes, nonce, state}) resolves expo-apple-authentication's credential shape; ASAuthorizationError codes reject
// with Expo's names. credentialState(user): getCredentialStateForUserID, by state. isAvailable: the sheet can show here.

import ObjectiveC
import UIKit

final class AppleSignInModule: NSObject, NNModule {
    static let moduleName = "AppleSignIn"
    private static let framework = "/System/Library/Frameworks/AuthenticationServices.framework/AuthenticationServices"

    private weak var context: NNModuleContext?
    private var pending: NNPromise?
    private var controller: NSObject?

    init(context: NNModuleContext) {
        self.context = context
    }

    private static var configured: Bool {
        (Bundle.main.object(forInfoDictionaryKey: "NNSignIn") as? [String: Any])?["apple"] as? Bool == true
    }

    private static var handle: UnsafeMutableRawPointer? = { dlopen(framework, RTLD_NOW) }()

    private static func loaded() -> Bool { handle != nil && NSClassFromString("ASAuthorizationAppleIDProvider") != nil }

    /// An NSString constant of the framework (ASAuthorizationScopeFullName, …).
    private static func constant(_ name: String) -> String? {
        guard let h = handle, let p = dlsym(h, name) else { return nil }
        return p.assumingMemoryBound(to: NSString?.self).pointee as String?
    }

    func call(_ method: String, args: [Any], promise: NNPromise) {
        switch method {
        case "isAvailable": promise.resolve(Self.configured && Self.loaded())
        case "signIn": signIn(args.first as? [String: Any] ?? [:], promise)
        case "credentialState": credentialState(args.first as? String ?? "", promise)
        default: promise.reject("E_NO_METHOD", "AppleSignIn.\(method) does not exist")
        }
    }

    private func signIn(_ options: [String: Any], _ promise: NNPromise) {
        guard Self.configured else {
            return promise.reject("ERR_NOT_CONFIGURED", "Sign in with Apple needs \"signIn\": { \"apple\": true } in next-native.config.json (the com.apple.developer.applesignin entitlement): rebuild the app after adding it")
        }
        guard pending == nil else { return promise.reject("ERR_BUSY", "a Sign in with Apple sheet is already showing") }
        guard Self.loaded(), let providerClass = NSClassFromString("ASAuthorizationAppleIDProvider") as? NSObject.Type,
              let controllerClass = NSClassFromString("ASAuthorizationController") else {
            return promise.reject("ERR_REQUEST_UNKNOWN", "AuthenticationServices is not available")
        }
        guard let request = providerClass.init().perform(NSSelectorFromString("createRequest"))?.takeUnretainedValue() as? NSObject else {
            return promise.reject("ERR_REQUEST_UNKNOWN", "could not make the request")
        }
        let scopes = (options["scopes"] as? [String] ?? []).compactMap { scope -> String? in
            scope == "name" ? Self.constant("ASAuthorizationScopeFullName") : scope == "email" ? Self.constant("ASAuthorizationScopeEmail") : nil
        }
        request.setValue(scopes, forKey: "requestedScopes")
        if let nonce = options["nonce"] as? String { request.setValue(nonce, forKey: "nonce") }
        if let state = options["state"] as? String { request.setValue(state, forKey: "state") }

        // [[ASAuthorizationController alloc] initWithAuthorizationRequests:@[request]]
        let sel = NSSelectorFromString("initWithAuthorizationRequests:")
        guard let imp = class_getMethodImplementation(controllerClass, sel) else { return promise.reject("ERR_REQUEST_UNKNOWN", "no controller") }
        typealias Init = @convention(c) (AnyObject, Selector, NSArray) -> Unmanaged<NSObject>?
        let allocated = (controllerClass as AnyObject).perform(NSSelectorFromString("alloc"))!
        guard let made = unsafeBitCast(imp, to: Init.self)(allocated.takeUnretainedValue(), sel, [request] as NSArray)?.takeRetainedValue() else {
            return promise.reject("ERR_REQUEST_UNKNOWN", "no controller")
        }
        for name in ["ASAuthorizationControllerDelegate", "ASAuthorizationControllerPresentationContextProviding"] {
            if let proto = objc_getProtocol(name), !class_conformsToProtocol(Self.self, proto) { class_addProtocol(Self.self, proto) }
        }
        made.setValue(self, forKey: "delegate")
        made.setValue(self, forKey: "presentationContextProvider")
        pending = promise
        controller = made
        _ = made.perform(NSSelectorFromString("performRequests"))
    }

    private func settle(_ body: (NNPromise) -> Void) {
        guard let p = pending else { return }
        pending = nil
        controller = nil
        body(p)
    }

    // MARK: ASAuthorizationControllerDelegate / PresentationContextProviding (by selector)

    @objc(authorizationController:didCompleteWithAuthorization:)
    func didComplete(_ controller: NSObject, authorization: NSObject) {
        guard let credential = authorization.value(forKey: "credential") as? NSObject,
              credential.responds(to: NSSelectorFromString("identityToken")) else {
            return settle { $0.reject("ERR_INVALID_RESPONSE", "the authorization is not an Apple ID credential") }
        }
        let text = { (key: String) in (credential.value(forKey: key) as? Data).flatMap { String(data: $0, encoding: .utf8) } }
        var name: Any = NSNull()
        if let n = credential.value(forKey: "fullName") as? PersonNameComponents,
           [n.givenName, n.familyName, n.middleName, n.namePrefix, n.nameSuffix, n.nickname].contains(where: { $0 != nil }) {
            let v = { (s: String?) -> Any in s ?? NSNull() }
            name = ["givenName": v(n.givenName), "familyName": v(n.familyName), "middleName": v(n.middleName),
                    "namePrefix": v(n.namePrefix), "nameSuffix": v(n.nameSuffix), "nickname": v(n.nickname)]
        }
        let result: [String: Any] = [
            "user": credential.value(forKey: "user") as? String ?? "",
            "state": credential.value(forKey: "state") as? String ?? NSNull(),
            "fullName": name,
            "email": credential.value(forKey: "email") as? String ?? NSNull(),
            "realUserStatus": (credential.value(forKey: "realUserStatus") as? NSNumber)?.intValue ?? 1,
            "identityToken": text("identityToken") ?? NSNull(),
            "authorizationCode": text("authorizationCode") ?? NSNull(),
        ]
        settle { $0.resolve(result) }
    }

    @objc(authorizationController:didCompleteWithError:)
    func didFail(_ controller: NSObject, error: NSError) {
        NSLog("next-native: Sign in with Apple: %@ %ld", error.domain, error.code)
        settle { $0.reject(Self.code(error), error.localizedDescription) }
    }

    @objc(presentationAnchorForAuthorizationController:)
    func presentationAnchor(_ controller: NSObject) -> UIWindow {
        MainActor.assumeIsolated {
            context?.presentingViewController?.view.window
                ?? UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? UIWindow()
        }
    }

    /// ASAuthorizationError (AuthenticationServices/ASAuthorizationError.h) → expo-apple-authentication's codes.
    static func code(_ error: NSError) -> String {
        guard error.domain == constant("ASAuthorizationErrorDomain") else { return "ERR_REQUEST_UNKNOWN" }
        switch error.code {
        case 1001: return "ERR_REQUEST_CANCELED"
        case 1002: return "ERR_INVALID_RESPONSE"
        case 1003: return "ERR_REQUEST_NOT_HANDLED"
        case 1004: return "ERR_REQUEST_FAILED"
        case 1005: return "ERR_REQUEST_NOT_INTERACTIVE"
        default: return "ERR_REQUEST_UNKNOWN" // 1000: also no Apple Account on the device, or the entitlement missing
        }
    }

    // MARK: credential state

    private func credentialState(_ user: String, _ promise: NNPromise) {
        guard Self.loaded(), let providerClass = NSClassFromString("ASAuthorizationAppleIDProvider") as? NSObject.Type else {
            return promise.reject("ERR_REQUEST_UNKNOWN", "AuthenticationServices is not available")
        }
        guard !user.isEmpty else { return promise.reject("E_ARGS", "getAppleCredentialState: pass the credential's user") }
        let provider = providerClass.init()
        let sel = NSSelectorFromString("getCredentialStateForUserID:completion:")
        guard let imp = class_getMethodImplementation(providerClass, sel) else { return promise.reject("ERR_REQUEST_UNKNOWN", "no credential state") }
        let done: @convention(block) (Int, NSError?) -> Void = { state, error in Self.settleState(state, error, promise) }
        typealias Get = @convention(c) (AnyObject, Selector, NSString, AnyObject) -> Void
        unsafeBitCast(imp, to: Get.self)(provider, sel, user as NSString, unsafeBitCast(done, to: AnyObject.self))
    }

    /// The state decides: Apple passes an error along with NotFound (ASAuthorizationAppleIDProvider.h; also on a device or
    /// simulator without an Apple Account: notFound + AuthorizationError 1000), and Expo's getCredentialStateAsync
    /// ignores it too. Rejects only without a known state.
    static func settleState(_ state: Int, _ error: NSError?, _ promise: NNPromise) {
        if let name = [0: "revoked", 1: "authorized", 2: "notFound", 3: "transferred"][state] { return promise.resolve(name) }
        if let error { return promise.reject(code(error), error.localizedDescription) }
        promise.resolve("unknown")
    }
}

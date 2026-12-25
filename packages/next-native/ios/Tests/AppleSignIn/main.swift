// ios/Tests/AppleSignIn: modules/apple-sign-in/ios/AppleSignInModule.swift as it ships.
// getAppleCredentialState settles by Apple's state: the completion passes an error along with NotFound
// (ASAuthorizationAppleIDProvider.h), so an error alone must not reject; Expo's getCredentialStateAsync resolves it too.
// Then one live getCredentialStateForUserID through the module (a simulator: no Apple Account → notFound).
import Foundation
import UIKit

final class Context: NNModuleContext { var presentingViewController: UIViewController? { nil } }

var fails = 0, n = 0
func answer(_ body: (NNPromise) -> Void) -> String {
    var out = "none"
    body(NNPromise(resolve: { out = "resolve \($0 ?? "nil")" }, reject: { c, _ in out = "reject \(c)" }))
    return out
}
func expect(_ what: String, _ got: String, _ want: String) {
    n += 1
    if got == want { print("ok   \(what): \(got)") } else { print("FAIL \(what): got '\(got)', want '\(want)'"); fails += 1 }
}

let domain = "com.apple.AuthenticationServices.AuthorizationError"
let unknown = NSError(domain: domain, code: 1000), failed = NSError(domain: domain, code: 1004)
expect("notFound + AuthorizationError 1000 (no Apple Account; Apple's NotFound error)", answer { AppleSignInModule.settleState(2, unknown, $0) }, "resolve notFound")
expect("authorized", answer { AppleSignInModule.settleState(1, nil, $0) }, "resolve authorized")
expect("revoked", answer { AppleSignInModule.settleState(0, nil, $0) }, "resolve revoked")
expect("transferred", answer { AppleSignInModule.settleState(3, nil, $0) }, "resolve transferred")
expect("no known state + 1004", answer { AppleSignInModule.settleState(9, failed, $0) }, "reject ERR_REQUEST_FAILED")
expect("no known state, no error", answer { AppleSignInModule.settleState(9, nil, $0) }, "resolve unknown")
expect("1002 → Expo's code", AppleSignInModule.code(NSError(domain: domain, code: 1002)), "ERR_INVALID_RESPONSE")

// live: the module's call → AuthenticationServices on this simulator
let module = AppleSignInModule(context: Context())
var live: String?
module.call("credentialState", args: ["001234.6772616365"], promise: NNPromise(resolve: { live = "resolve \($0 ?? "nil")" }, reject: { c, m in live = "reject \(c) (\(m))" }))
let until = Date().addingTimeInterval(30)
while live == nil && Date() < until { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
print("live getCredentialStateForUserID: \(live ?? "no answer in 30 s")")
expect("live call resolves a state", (live ?? "").hasPrefix("resolve ") ? "resolve" : live ?? "timeout", "resolve")

print("apple-sign-in: \(n - fails)/\(n) passed")
exit(fails == 0 ? 0 : 1)

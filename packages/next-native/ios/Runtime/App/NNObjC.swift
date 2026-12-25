// Calls by selector into frameworks the runtime does not link (AuthenticationServices, LocalAuthentication: NNWebAuthn,
// NNSystemSignIn). class_getMethodImplementation never answers nil: for a selector the class lacks (an SDK that renamed
// or dropped it) it answers the forwarder, whose call raises "unrecognized selector" and ends the app. So every lookup
// asks the class first (stability-native ios §1).

import ObjectiveC

enum NNObjC {
    /// The IMP of instance method `sel` of `cls`; nil when instances of `cls` do not respond to it.
    static func instanceMethod(_ cls: AnyClass, _ sel: Selector) -> IMP? {
        guard class_respondsToSelector(cls, sel) else { return nil }
        return class_getMethodImplementation(cls, sel)
    }
}

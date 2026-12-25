// `@next-native/core/app-store` on iOS (SPEC §14; the twin of ../android/AppStoreModule.kt): the App Store's rating
// prompt (the system decides whether it shows and never says whether it did; always in a debug build, never in
// TestFlight), the app's App Store page (next-native.config.json `updates.ios.appStoreId`, as the update screen's) and
// the app's page in Settings (openSettingsURLString).
//
// StoreKit is loaded on the first requestReview (dlopen) and reached by name, as AuthenticationServices is for Sign in
// with Apple: a Swift `import StoreKit` (AppStore.requestReview(in:)) makes dyld load StoreKit at every launch, ~1,050
// more images in a process with the app's frameworks. Its Objective-C
// entry point, +[SKStoreReviewController requestReviewInScene:] (deprecated since iOS 18 for the Swift one, still in
// the iOS 27.1 SDK), shows the same system prompt; without it requestReview resolves false.

import ObjectiveC
import UIKit

final class AppStoreModule: NNModule {
    static let moduleName = "AppStore"
    private weak var context: NNModuleContext?

    init(context: NNModuleContext) {
        self.context = context
    }

    func call(_ method: String, args: [Any], promise: NNPromise) {
        MainActor.assumeIsolated { // (NNModule methods run on the main thread)
            switch method {
            case "requestReview":
                DispatchQueue.global(qos: .userInitiated).async { // (the first load of StoreKit: not on the main thread)
                    let loaded = Self.storeKitLoaded
                    DispatchQueue.main.async {
                        MainActor.assumeIsolated {
                            // (no window in the foreground: false)
                            promise.resolve(loaded && self.scene().map { Self.requestReview(in: $0) } == true)
                        }
                    }
                }
            case "storeUrl":
                let id = NNAppConfig.appStoreId.flatMap { Int($0) } ?? 0
                promise.resolve(id > 0 ? "https://apps.apple.com/app/id\(id)" : nil)
            case "openSettings":
                guard let url = URL(string: UIApplication.openSettingsURLString) else { return promise.reject("E_OPEN", "no settings URL") }
                UIApplication.shared.open(url) { opened in
                    if opened { promise.resolve(nil) } else { promise.reject("E_OPEN", "the Settings app did not open") }
                }
            default:
                promise.reject("E_NO_METHOD", "AppStore.\(method) does not exist")
            }
        }
    }

    /// StoreKit, loaded once on first use (a static's initializer runs once, on any thread).
    private static let storeKitLoaded = dlopen("/System/Library/Frameworks/StoreKit.framework/StoreKit", RTLD_NOW) != nil

    /// +[SKStoreReviewController requestReviewInScene:] (StoreKit loaded); false when the class or method is gone.
    @MainActor private static func requestReview(in scene: UIWindowScene) -> Bool {
        let selector = NSSelectorFromString("requestReviewInScene:")
        guard let type = NSClassFromString("SKStoreReviewController") as AnyObject?,
              type.responds(to: selector) else { return false }
        _ = type.perform(selector, with: scene)
        return true
    }

    /// The scene the prompt shows in: the app's window's, else the foreground one.
    @MainActor private func scene() -> UIWindowScene? {
        context?.presentingViewController?.view.window?.windowScene
            ?? UIApplication.shared.connectedScenes.first { $0.activationState == .foregroundActive } as? UIWindowScene
    }
}

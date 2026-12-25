// The native Lottie player of an element (SPEC §4.9.3): the `lottie` op of the lottie-web / dotlottie-web shims
// (src/runtime/shims/lottie-player.js) on a view hosted in the element's box (the container <div> lottie-web would draw
// its <svg> in, dotLottie's <canvas>), measured by Yoga through its sizeThatFits. The player is ios/Lottie/NNLottieView.swift,
// compiled into the shell with lottie-ios only for an app that depends on a Lottie engine (src/cli/lottie.ts); found by
// its Objective-C name, as App/NNSplash finds the splash's. Without it `load` answers `unlinked` (the shim warns once).
// Android: render/NNLottieHost.kt (lockstep).

import UIKit

public protocol NNLottiePlayer: AnyObject { // public: ios/Lottie/NNLottieView.swift is compiled into the app's module
    init(element: NNElement, document: NNDocument)
    /// The op's arguments (`do`: load, play, pause, seek, state, listen) → its answer.
    func op(_ args: [String: Any]) -> [String: Any]
}

/// What ios/Lottie/NNLottieView.swift needs of the runtime beyond NNLottiePlayer: it is compiled into the app's module,
/// which sees NNRuntime's public declarations only (an internal name there fails every Lottie app's build).
public enum NNLottieRuntime {
    /// A file: URL the app may read (its own files: NNWebFetch.allowedAssetFile).
    public static func allowedFile(_ url: URL) -> Bool { NNWebFetch.allowedAssetFile(url) }

    /// An animation's request: the app's User-Agent (URLSession.shared's own is CFNetwork's), on the app's server its
    /// headers and the pin (NNDeployments.decorate), as pictures'.
    public static func decorate(_ request: inout URLRequest) {
        request.setValue(NNWebPlatformIOS.userAgent, forHTTPHeaderField: "User-Agent")
        NNDeployments.decorate(&request)
    }
}

enum NNLottieHost {
    private static let type = NSClassFromString("NNLottieView") as? (UIView & NNLottiePlayer).Type

    static func op(_ el: NNElement, _ document: NNDocument, _ args: [String: Any]) -> [String: Any] {
        let what = args["do"] as? String
        if let player = document.hostedView(for: el) as? (UIView & NNLottiePlayer) {
            if what == "destroy" { document.setHostedView(nil, for: el); return [:] }
            return player.op(args)
        }
        guard what == "load" else { return [:] }
        guard let type else { return ["unlinked": true] }
        let player = type.init(element: el, document: document)
        let answer = player.op(args)
        document.setHostedView(player, for: el) // after the load: measured with the animation's (or the canvas's) ratio
        return answer
    }
}

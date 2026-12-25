// A Lottie splash intro (SPEC §4.12): compiled into the shell only for an app whose splash.animation is a Lottie JSON,
// with lottie-ios linked (ios/scripts/build-lottie.sh, src/cli/ios/lottie.ts). App/NNSplash finds it by its Objective-C
// name. Its first frame shows from init (the launch image's picture); it plays once and keeps its last frame.

import Lottie
import UIKit

@objc(NNSplashLottieView)
final class NNSplashLottieView: UIView, NNSplashPlayer {
    private let animation: LottieAnimationView

    init(file: URL) {
        animation = LottieAnimationView(filePath: file.path)
        super.init(frame: .zero)
        animation.contentMode = .scaleAspectFit
        animation.loopMode = .playOnce
        animation.backgroundBehavior = .pauseAndRestore
        animation.frame = bounds
        animation.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(animation)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func play(_ done: @escaping () -> Void) {
        guard animation.animation != nil else { return done() }
        animation.play { _ in done() }
    }
}

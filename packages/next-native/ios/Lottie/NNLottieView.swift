// The native Lottie player (SPEC §4.9.3; DOM/NNLottieHost.swift hosts it, src/runtime/shims/lottie-player.js drives
// it): compiled into the shell only for an app that depends on a Lottie engine (lottie-web, dotlottie-web or a package
// depending on one: src/cli/lottie.ts), with lottie-ios linked (ios/scripts/build-lottie.sh). Its LottieAnimationView
// uses the automatic rendering engine: Core Animation (the frames are interpolated by the render server, off the main
// thread) unless the animation needs the main-thread engine. Android: android/lottie/NNLottieView.kt (lockstep).
//
// Size: while the box's height is auto, the width it is offered times the ratio (`natural` [w, h], a canvas's; else
// the animation's), its natural width when unconstrained; nothing (0 × 0) before an animation by URL has loaded, as
// lottie-web's container is empty until then. The animation is drawn by `fit` (contain, cover, fill, none), centered,
// clipped to the box; taps go to the element (no touch handling of its own).
//
// Play requests (`play` {from, to, at, loops, speed, events}) run at → to once, then from → to `loops` more times
// (-1: forever) at `speed`; from > to plays backwards. With `events` every cycle is its own run and each wrap sends a
// `loop` event (a counted loop, a listened one); without, lottie-ios loops alone (`.loop` / `.repeat`). The end of a
// request sends `end`; a newer request, a pause or a seek makes the older one's completion stale (`serial`).

import Lottie
import UIKit

@objc(NNLottieView)
final class NNLottieView: UIView, NNLottiePlayer {
    private let animationView = LottieAnimationView(configuration: LottieConfiguration(renderingEngine: .automatic))
    private weak var element: NNElement?
    private weak var document: NNDocument?
    /// The box's ratio while its height is auto (a canvas: its width / height attributes); nil: the animation's.
    private var natural: CGSize?
    private var animationSize = CGSize.zero
    private var serial = 0
    private var task: URLSessionDataTask?
    private struct Request { var from: CGFloat; var to: CGFloat; var events: Bool }
    private var request: Request?
    private var listensFrames = false
    private var link: CADisplayLink?

    init(element: NNElement, document: NNDocument) {
        self.element = element
        self.document = document
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        clipsToBounds = true
        animationView.frame = bounds
        animationView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        animationView.contentMode = .scaleAspectFit
        animationView.backgroundBehavior = .pauseAndRestore
        addSubview(animationView)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    deinit {
        task?.cancel()
        link?.invalidate()
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let n = natural ?? animationSize
        guard n.width > 0, n.height > 0 else { return .zero }
        let w = size.width < .greatestFiniteMagnitude ? size.width : n.width
        return CGSize(width: w, height: w * n.height / n.width)
    }

    func op(_ args: [String: Any]) -> [String: Any] {
        switch args["do"] as? String {
        case "load": return load(args)
        case "play": play(args)
        case "pause":
            stopRequest()
            animationView.pause()
            return ["frame": Double(animationView.realtimeAnimationFrame)]
        case "seek":
            stopRequest()
            animationView.currentFrame = Self.number(args["frame"]) // (stops it there)
        case "state": return ["frame": Double(animationView.realtimeAnimationFrame), "playing": request != nil]
        case "listen":
            listensFrames = args["frame"] as? Bool ?? false
            updateLink()
        default: break
        }
        return [:]
    }

    // MARK: - Loading

    private func load(_ args: [String: Any]) -> [String: Any] {
        task?.cancel()
        stopRequest()
        animationView.contentMode = switch args["fit"] as? String {
        case "cover": .scaleAspectFill
        case "fill": .scaleToFill
        case "none": .center
        default: .scaleAspectFit
        }
        natural = (args["natural"] as? [Double]).flatMap { $0.count == 2 && $0[0] > 0 && $0[1] > 0 ? CGSize(width: $0[0], height: $0[1]) : nil }
        if let text = args["data"] as? String {
            guard let animation = try? LottieAnimation.from(data: Data(text.utf8)) else { return ["error": "not a Lottie animation"] }
            animationView.animation = animation
            animationSize = animation.size
            return Self.info(animation)
        }
        guard let src = args["src"] as? String, let url = URL(string: src),
              (!url.isFileURL || NNLottieRuntime.allowedFile(url)) else { return ["error": "no animation"] }
        let id = (args["animationId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        var request = URLRequest(url: url)
        NNLottieRuntime.decorate(&request) // the app's User-Agent; its server: X-Next-Native (docs/guides/web-and-app.md)
        task = URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            // parsed here, off the main thread: a .lottie (a zip) or a JSON animation
            var file: DotLottieFile?, animation: LottieAnimation?, failure = error?.localizedDescription
            if let data, failure == nil {
                if let status = (response as? HTTPURLResponse)?.statusCode, status >= 400 { failure = "HTTP \(status)" }
                else if data.starts(with: [0x50, 0x4B]) {
                    switch DotLottieFile.SynchronouslyBlockingCurrentThread.loadedFrom(data: data, filename: url.deletingPathExtension().lastPathComponent) {
                    case .success(let f): file = f
                    case .failure(let e): failure = "\(e)"
                    }
                } else {
                    do { animation = try LottieAnimation.from(data: data) } catch { failure = "\(error)" }
                }
            }
            DispatchQueue.main.async {
                guard let self, (error as? URLError)?.code != .cancelled else { return }
                if let file { self.animationView.loadAnimation(id, from: file) } else if let animation { self.animationView.animation = animation }
                guard let loaded = self.animationView.animation, failure == nil else {
                    return self.send(["type": "error", "message": failure ?? "no animation in the file"])
                }
                self.animationSize = loaded.size
                if let el = self.element { self.document?.setHostedView(self, for: el) } // measured again
                self.send(Self.info(loaded).merging(["type": "load"]) { a, _ in a })
            }
        }
        task?.resume()
        return ["pending": true]
    }

    private static func info(_ a: LottieAnimation) -> [String: Any] {
        let markers: [[String: Any]] = a.markerNames.compactMap { name in
            a.frameTime(forMarker: name).map { ["cm": name, "tm": Double($0), "dr": Double(a.durationFrameTime(forMarker: name) ?? 0)] }
        }
        return ["w": Double(a.size.width), "h": Double(a.size.height), "ip": Double(a.startFrame), "op": Double(a.endFrame), "fr": a.framerate, "markers": markers]
    }

    // MARK: - Playing

    private func play(_ args: [String: Any]) {
        guard animationView.animation != nil else { return }
        let r = Request(from: Self.number(args["from"]), to: Self.number(args["to"]), events: args["events"] as? Bool ?? false)
        let loops = args["loops"] as? Int ?? 0
        let at = args["at"] == nil ? r.from : Self.number(args["at"])
        stopRequest()
        request = r
        animationView.animationSpeed = max(Self.number(args["speed"] ?? 1), 0.0001)
        let s = serial
        // (at the cycle's start, or at its end: a whole cycle; a run of nothing would end at once)
        if abs(at - r.from) < 0.01 || abs(at - r.to) < 0.5 { cycles(loops, s) } else { run(from: at, mode: .playOnce, s) { [weak self] in self?.wrapped(loops, s) } }
        updateLink()
    }

    /// A cycle and `left` more (-1: forever).
    private func cycles(_ left: Int, _ s: Int) {
        guard let r = request else { return }
        if left != 0, r.events { return run(from: r.from, mode: .playOnce, s) { [weak self] in self?.wrapped(left, s) } }
        run(from: r.from, mode: left < 0 ? .loop : left == 0 ? .playOnce : .repeat(Float(left + 1)), s) { [weak self] in self?.end(s) }
    }

    private func wrapped(_ left: Int, _ s: Int) {
        guard left != 0, let r = request else { return end(s) }
        send(["type": "loop", "frame": Double(r.from)])
        cycles(left < 0 ? -1 : left - 1, s)
    }

    private func run(from: CGFloat, mode: LottieLoopMode, _ s: Int, then: @escaping () -> Void) {
        guard let r = request else { return }
        animationView.play(fromFrame: from, toFrame: r.to, loopMode: mode) { [weak self] finished in
            guard let self, finished, s == self.serial else { return }
            then()
        }
    }

    private func end(_ s: Int) {
        guard s == serial else { return }
        request = nil
        updateLink()
        send(["type": "end", "frame": Double(animationView.currentFrame)])
    }

    private func stopRequest() {
        serial += 1
        request = nil
        updateLink()
    }

    // MARK: - Events

    /// Each drawn frame's `frame` event while JS listens (lottie-web's enterFrame, dotLottie's frame) and it plays.
    private func updateLink() {
        let on = listensFrames && request != nil
        if on, link == nil {
            let l = CADisplayLink(target: NNLottieTick(self), selector: #selector(NNLottieTick.tick))
            l.add(to: .main, forMode: .common)
            link = l
        } else if !on, let l = link {
            l.invalidate()
            link = nil
        }
    }

    fileprivate func tick() { send(["type": "frame", "frame": Double(animationView.realtimeAnimationFrame)]) }

    private func send(_ detail: [String: Any]) {
        guard let el = element, el.id > 0 else { return }
        NNEventLoop.afterEvent { [weak self, weak el] in
            guard let el, let document = self?.document else { return }
            _ = document.dispatchHere("nnLottie", at: el, payload: ["detail": detail])
        }
    }

    private static func number(_ v: Any?) -> CGFloat { CGFloat((v as? Double) ?? Double(v as? Int ?? 0)) }
}

/// The display link's target (a CADisplayLink retains its target).
private final class NNLottieTick: NSObject {
    weak var view: NNLottieView?
    init(_ view: NNLottieView) { self.view = view }
    @objc func tick() { view?.tick() }
}

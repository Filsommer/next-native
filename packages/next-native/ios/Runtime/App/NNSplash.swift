// The splash after the launch screen (SPEC §4.12). The launch screen is the OS's (Info.plist UILaunchScreen: the asset
// catalog's NNSplashBackground and NNSplashImage, src/cli/splash.ts) and ends with the first frame, the prerendered page.
// When the app wants more (Info.plist NNSplash: `until: content`, an animation, an exit), the window gets an overlay in
// that first frame drawn from the same assets, so the handoff cannot be seen: it plays the intro (an animated image on
// ImageIO, a video on AVPlayer, a Lottie JSON when the app links Lottie: ios/Splash/NNSplashLottie.swift) from its first
// frame, waits for the launch route's content (`timeout` at most), then leaves (`fade`, `zoom`) and is gone. A
// `<Splash.Root>` (next-native/splash) of the first page is lifted into it: its own markup, CSS animations running, over
// everything (the system tab bar too) until its animation ends, the content is ready or `Splash.done()` is called. After
// that Splash.Root renders nothing.
// A release launch with nothing to draw in its first frame (the launch route is not in the bundle: it comes from the
// server) holds the splash for any app until the route paints (`holdsPaint`): its
// first rows, its loading state, the page, the page kept from an earlier session offline or its error page, never an
// empty screen; a spinner under the image after 0.6 s; `paintDeadline` at most, then the error page in the splash's
// colours, retried as any. The first launch's update check waits in the same overlay.

import AVFoundation
import ImageIO
import UIKit

/// An intro player (ImageIO, AVPlayer, Lottie): shows its first frame from init, plays once, keeps its last frame.
@objc public protocol NNSplashPlayer { // public: ios/Splash/NNSplashLottie.swift is compiled into the app's module
    init(file: URL)
    func play(_ done: @escaping () -> Void)
}

@MainActor
enum NNSplash {
    struct Settings {
        var until = "first-frame", exit = "none", timeout = 3.0
        var animation: String?, file: String?, animationWidth: CGFloat = 0, imageSize: CGSize?
    }

    /// Info.plist `NNSplash` (only an app with an overlay has it).
    static let settings: Settings? = {
        guard let d = Bundle.main.object(forInfoDictionaryKey: "NNSplash") as? [String: Any] else { return nil }
        var s = Settings()
        s.until = d["until"] as? String ?? s.until
        s.exit = d["exit"] as? String ?? s.exit
        s.timeout = ((d["timeout"] as? NSNumber)?.doubleValue ?? 3000) / 1000
        s.animation = d["animation"] as? String
        s.file = d["file"] as? String
        s.animationWidth = CGFloat((d["animationWidth"] as? NSNumber)?.doubleValue ?? 0)
        if let w = d["imageWidth"] as? NSNumber, let h = d["imageHeight"] as? NSNumber { s.imageSize = CGSize(width: w.doubleValue, height: h.doubleValue) }
        return s
    }()

    private static var overlay: NNSplashOverlay?
    private static var window: UIWindow?
    /// A Splash.Root was taken for the overlay (or the splash is over): later renders leave it out.
    /// (Read and written on the main thread: the tree renderer builds screens there.)
    nonisolated(unsafe) private(set) static var rootTaken = false
    /// The Splash.Root element of the first page (NNTreeRenderer), lifted at its first layout.
    nonisolated(unsafe) static var pendingRoot: (element: NNElement, document: NNDocument)?

    /// This launch's splash waits for the first launch's check (NNDeployments.launched holds only when it does).
    private(set) static var holdsFirstLaunch = false

    /// This launch's splash waits for the launch route's first paint (NNAppShell.launchAwaitsServer).
    private(set) static var holdsPaint = false

    /// How long a launch waits for its route's first paint before its error page (NNServerHints.slow): NNHttp's 15 s
    /// connect timeout, and Android's former first-frame hold. Tests: `-NNSplashDeadline <ms>`.
    static var paintDeadline: Double { NNAppShell.testArgument("NNSplashDeadline").flatMap(Double.init).map { $0 / 1000 } ?? 15 }

    /// What the window shows where no page draws: the launch screen's colour (NNSplashBackground: a web manifest's
    /// `background_color`, "the background before the stylesheet loads"), else the system background. The router's
    /// background, a bare error page's, the update card's.
    static let canvas = UIColor(named: "NNSplashBackground") ?? .systemBackground
    static let hasCanvas = UIColor(named: "NNSplashBackground") != nil

    /// Whether text on `c` reads best light: its relative luminance below 0.179, where white and black contrast equally
    /// (WCAG 2's formula).
    static func isDark(_ c: UIColor) -> Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard c.getRed(&r, green: &g, blue: &b, alpha: &a) else { return false }
        func lin(_ v: CGFloat) -> CGFloat { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) < 0.179
    }

    /// Text and controls readable on `canvas`, in either appearance.
    static let ink = UIColor { isDark(canvas.resolvedColor(with: $0)) ? .white : .black }

    /// A bare error page's colours (NNSegments.errorPayload without the app's layouts), as CSS `light-dark()` pairs: the
    /// splash's background (nil without one: the page's canvas, white or dark by the appearance) and text readable on it.
    static let errorColors: (background: String?, color: String) = {
        let light = UITraitCollection(userInterfaceStyle: .light), dark = UITraitCollection(userInterfaceStyle: .dark)
        func css(_ c: UIColor) -> String {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            c.getRed(&r, green: &g, blue: &b, alpha: &a)
            return "rgb(\(Int((r * 255).rounded())), \(Int((g * 255).rounded())), \(Int((b * 255).rounded())))"
        }
        let ink = { (t: UITraitCollection) in isDark(canvas.resolvedColor(with: t)) ? "#fff" : "#000" }
        let background = hasCanvas ? "light-dark(\(css(canvas.resolvedColor(with: light))), \(css(canvas.resolvedColor(with: dark))))" : nil
        return (background, "light-dark(\(ink(light)), \(ink(dark)))")
    }()

    /// The status bar's style while the splash covers the screen (NNRouter): readable on its colour; nil when none does.
    static var statusBarStyle: UIStatusBarStyle? {
        guard let overlay, let bg = overlay.backgroundColor, !overlay.isLeaving else { return nil }
        return isDark(bg.resolvedColor(with: overlay.traitCollection)) ? .lightContent : .darkContent
    }

    /// The window is visible with the first screen in it (its first layout not done yet): the overlay of an app that
    /// has one goes over it, and over any app's when a new binary's first launch waits for its check
    /// (NNDeployments.willHoldFirstLaunch: the launch screen's colour and image, or the plain background).
    static func install(in window: UIWindow) {
        self.window = window
        holdsFirstLaunch = NNDeployments.shared.willHoldFirstLaunch()
        holdsPaint = NNAppShell.launchAwaitsServer
        let coversIslands = NNIslandsRuntime.shared.coverLaunchFrame()
        guard settings != nil || holdsFirstLaunch || holdsPaint || coversIslands else { return }
        let o = NNSplashOverlay(frame: window.bounds, settings: settings, held: holdsFirstLaunch || holdsPaint || coversIslands)
        window.addSubview(o)
        overlay = o
        o.wait("frame") // it leaves after the first frame at the earliest (an exit after a prerendered page)
        // the launch screen's client components: it leaves in their mount's commit, `launchHoldMs` after the first frame at
        // most (firstFrame: they mount after it)
        if coversIslands { o.wait("islands") }
        if settings?.until == "content" { o.wait("content", timeout: settings!.timeout) }
        if holdsFirstLaunch { o.waitForFirstLaunch() }
        if holdsPaint { o.waitForPaint() }
        window.rootViewController?.setNeedsStatusBarAppearanceUpdate()
    }

    /// A page's render is on screen (NNPage.show): the launch route has painted once the top page shows something of
    /// its own: not a payload that only redirects (an in-band redirect() to /login: the splash stays until the target
    /// paints; an HTTP redirect's target is a page of its own), nor an empty one (the loading state of nothing an
    /// adopted deployment's page shows first: NNRouter.adopt). The splash leaves after that frame.
    static func painted(_ page: NNPage, _ payload: NNRoutePayload) {
        guard let overlay, overlay.waits(for: "paint"), page === NNAppShell.router?.top, paints(payload.tree),
              NNRouter.redirect(in: payload.tree) == nil else { return }
        NNFirstFrame.after { overlay.resolve("paint") }
    }

    /// Whether `nodes` draw anything: more than segment markers without content (NNRoutePayload.empty). Android
    /// NNSplash.paints.
    static func paints(_ nodes: [NNNode]) -> Bool {
        nodes.contains { node in
            if case .element(let tag, _, _, let children) = node, tag == NNSegments.tag { return paints(children) }
            return true
        }
    }

    /// The longest launch wait after which a `<Splash.Root>` intro still plays (Android: the same).
    static let introAfterWait = 0.8

    /// The deadline passed with the launch route still unpainted: its error page (retried as any), then the splash goes.
    fileprivate static func paintDeadlinePassed() {
        if let router = NNAppShell.router, let page = router.top, page.payload == nil { router.launchTimedOut(page) }
        NNFirstFrame.after { overlay?.resolve("paint") }
    }

    /// The first-launch OTA check settled (latest confirmed, adopted, or fell back): release the splash hold.
    static func resolveFirstLaunch() { overlay?.resolveFirstLaunch() }

    /// The window hosting the splash (used when presenting the first-launch retry card over it).
    static var hostWindow: UIWindow? { window }

    /// The first screen's first frame is on screen (NNAppShell.didShowFirstFrame): the intro starts.
    static func firstFrame() {
        overlay?.play()
        overlay?.resolve("frame")
        if let overlay, overlay.waits(for: "islands") {
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(NNIslandsRuntime.launchHoldMs) / 1000) { [weak overlay] in overlay?.resolve("islands") }
        }
    }

    /// An overlay is up: renders tell it when a page's content is complete (NNPage.show).
    static var waitsForContent: Bool { overlay != nil }

    /// A page's render is on screen: the launch route's content is once it is complete, its loading state and a
    /// prerendered shell's dynamic holes filled (later than the launch's content-ready mark for a shell).
    static func contentShown(_ page: NNPage?) {
        guard let overlay, let page, let payload = page.payload, page.completes(payload, source: page.source) else { return }
        overlay.resolve("content")
    }

    /// `Splash.done()` from an island.
    static func done() { overlay?.resolve("done") }

    /// The launch screen's client components mounted (NNIslandsRuntime.coverLaunchFrame): the overlay leaves in the
    /// mount's commit (a cut: the launch screen's picture, then the complete page).
    static func launchIslandsMounted() { overlay?.resolve("islands") }

    /// After the first page's layout: a Splash.Root in it moves to the overlay (made for it if the app has none), where
    /// it stays, laid out as it was, until what its `until` says.
    static func liftRoot() {
        guard let (el, document) = pendingRoot else { return }
        pendingRoot = nil
        guard !rootTaken, let window, let view = el.box?.view, let from = view.superview else { return }
        rootTaken = true
        // a launch that held the splash for its route: an intro (`until` animation) after a wait over `introAfterWait`
        // would be a second wait, so it is left out (the splash leaves as for any page); content / done still lift
        if holdsPaint, (el.props["data-nn-until"]?.string ?? "animation") == "animation", let overlay,
           CACurrentMediaTime() - overlay.installed > introAfterWait {
            document.detachElement(el)
            return
        }
        let o = overlay ?? {
            let o = NNSplashOverlay(frame: window.bounds, settings: nil)
            window.addSubview(o)
            overlay = o
            return o
        }()
        // its old parent, the fixed layer (the safe area unless viewport-fit=cover), centred on the window as the launch
        // image is: in place, a CSS-centred logo sits (top − bottom inset) / 2 under it (14 pt on an iPhone 17 Pro)
        let layer = from.convert(from.bounds, to: o)
        let at = from.convert(view.center, to: o)
        let fits = layer.width <= o.bounds.width + 1 && layer.height <= o.bounds.height + 1 // not a page taller than the window
        let center = fits ? CGPoint(x: at.x + o.bounds.midX - layer.midX, y: at.y + o.bounds.midY - layer.midY) : at
        document.detachElement(el) // re-renders of the page no longer see it (they leave Splash.Root out)
        o.adopt(view, center: center)
        let p = el.props
        if let exit = p["data-nn-exit"]?.string { o.exit = exit }
        let timeout = (p["data-nn-timeout"]?.string).flatMap(Double.init).map { $0 / 1000 } ?? 3
        switch p["data-nn-until"]?.string ?? "animation" {
        case "content": o.wait("content", timeout: timeout)
        case "done": o.wait("done", timeout: timeout)
        default: o.waitForAnimations(of: view)
        }
    }

    fileprivate static func finished(_ o: NNSplashOverlay) {
        if overlay === o { overlay = nil }
        rootTaken = true
        window?.rootViewController?.setNeedsStatusBarAppearanceUpdate()
    }
}

/// The overlay: the launch screen's colour and image (from the asset catalog, as the launch screen), the intro over it
/// or a lifted Splash.Root. It leaves once nothing is waited for.
final class NNSplashOverlay: UIView {
    var exit: String
    private var waits: Set<String> = []
    private var content: UIView?
    private var player: (UIView & NNSplashPlayer)?
    private var spinner: UIActivityIndicatorView?
    private var done = false
    /// The exit runs (the status bar follows the page again).
    private(set) var isLeaving = false
    /// A launch's paint hold that ended within `quick` of the install cuts (as the launch screen does), else fades.
    private var cutsIfQuick = false
    let installed = CACurrentMediaTime()
    private static let quick = 0.25

    /// `held`: a launch's wait (the first launch's check, the route's first paint): the splash's picture without an
    /// overlay of the app's own, leaving with a fade.
    init(frame: CGRect, settings s: NNSplash.Settings?, held: Bool = false) {
        exit = s?.exit ?? "fade"
        if held, exit == "none" { exit = "fade" }
        cutsIfQuick = held && s == nil
        super.init(frame: frame)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        guard s != nil || held else { return } // a Splash.Root's: its markup draws everything
        backgroundColor = NNSplash.canvas
        if let image = UIImage(named: "NNSplashImage") {
            let v = UIImageView(image: image)
            v.frame.size = s?.imageSize ?? image.size
            addCentered(v)
            content = v
        }
        if let s, let kind = s.animation, let name = s.file, let url = Bundle.main.url(forResource: name, withExtension: nil),
           let type = Self.playerType(kind) {
            let p = type.init(file: url)
            let base = s.imageSize ?? UIImage(named: "NNSplashImage")?.size ?? CGSize(width: 120, height: 120)
            if s.animationWidth > 0 { p.frame.size = CGSize(width: s.animationWidth, height: s.animationWidth * base.height / max(base.width, 1)) } else { p.frame = bounds; p.autoresizingMask = [.flexibleWidth, .flexibleHeight] }
            addCentered(p)
            player = p
            waits.insert("animation") // played from the first frame (play)
        }
    }

    /// Until the first launch's check ends (`resolveFirstLaunch`); 30 s after the launch at the latest (a launch that
    /// never reaches `NNDeployments.launched` must not keep a silent splash), unless a require-latest hold still runs
    /// (`NNDeployments.splashCapReached`: its own end, or the retry card over it, takes the splash away).
    func waitForFirstLaunch() {
        waits.insert("ota")
        cutsIfQuick = false
        DispatchQueue.main.asyncAfter(deadline: .now() + left(30)) { [weak self] in
            guard let self, !self.done, self.waits.contains("ota"), NNDeployments.shared.splashCapReached() else { return }
            self.resolve("ota")
        }
        spinnerAfterDelay()
    }

    /// Until the launch route paints (NNSplash.painted), `paintDeadline` after the launch at the latest.
    func waitForPaint() {
        waits.insert("paint")
        DispatchQueue.main.asyncAfter(deadline: .now() + left(NNSplash.paintDeadline)) { [weak self] in
            guard let self, !self.done, self.waits.contains("paint") else { return }
            NNSplash.paintDeadlinePassed()
        }
        spinnerAfterDelay()
    }

    func waits(for what: String) -> Bool { !done && waits.contains(what) }

    /// What is left of `seconds` after the launch: counted from this overlay's install (the window's first screen), not
    /// from the process's start: a prewarmed process, or one held before main (a debugger), is older than its launch.
    private func left(_ seconds: Double) -> Double { max(seconds - (CACurrentMediaTime() - installed), 0) }

    /// A subtle spinner under the image when a launch's wait takes more than 0.6 s (a fast check or server never
    /// flashes one), in the colour that reads on the splash's.
    private func spinnerAfterDelay() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            guard let self, !self.done, self.waits.contains("ota") || self.waits.contains("paint"), self.spinner == nil else { return }
            let indicator = UIActivityIndicatorView(style: .medium)
            indicator.color = NNSplash.ink.withAlphaComponent(0.7)
            indicator.alpha = 0
            let yOffset: CGFloat = self.content.map { $0.frame.height / 2 + 32 } ?? 0
            indicator.center = CGPoint(x: self.bounds.midX, y: self.bounds.midY + yOffset)
            indicator.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
            self.addSubview(indicator)
            indicator.startAnimating()
            self.spinner = indicator
            UIView.animate(withDuration: 0.2) { indicator.alpha = 1 }
        }
    }

    func resolveFirstLaunch() {
        if !waits.contains("paint") { spinner?.stopAnimating() } // (the route's wait goes on under the same spinner)
        resolve("ota")
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    private static func playerType(_ kind: String) -> (UIView & NNSplashPlayer).Type? {
        switch kind {
        case "image": return NNSplashImagePlayer.self
        case "video": return NNSplashVideoPlayer.self
        default: return NSClassFromString("NNSplashLottieView") as? (UIView & NNSplashPlayer).Type // linked when used
        }
    }

    private func addCentered(_ v: UIView) {
        v.center = CGPoint(x: bounds.midX, y: bounds.midY)
        v.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
        addSubview(v)
    }

    /// The intro starts: its first frame is the launch image, which goes (a transparent intro would show it through; a
    /// video, opaque, covers it once its first frame is ready).
    func play() {
        guard let player else { return }
        if !(player is NNSplashVideoPlayer) { content?.isHidden = true }
        player.play { [weak self] in self?.resolve("animation") }
    }

    /// A Splash.Root's view, where it was on screen.
    func adopt(_ view: UIView, center: CGPoint) {
        addSubview(view)
        view.center = center
        content?.isHidden = true
        player?.isHidden = true
    }

    func wait(_ what: String, timeout: Double? = nil) {
        waits.insert(what)
        guard let timeout else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + left(timeout)) { [weak self] in
            self?.resolve(what)
        }
    }

    /// Until the CSS animations of a Splash.Root's subtree end (their end is known once they were committed).
    func waitForAnimations(of view: UIView) {
        waits.insert("animation")
        var polls = 0
        func check() {
            var end: CFTimeInterval? = 0
            func walk(_ v: UIView) {
                if let box = v as? NNBoxView {
                    guard let e = box.animationsEnd() else { end = nil; return }
                    end = end.map { max($0, e) }
                }
                v.subviews.forEach { if end != nil { walk($0) } }
            }
            walk(view)
            polls += 1
            guard let end else { return polls < 120 ? DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 60, execute: check) : resolve("animation") }
            DispatchQueue.main.asyncAfter(deadline: .now() + max(end - CACurrentMediaTime(), 0)) { [weak self] in self?.resolve("animation") }
        }
        NNFirstFrame.after(check)
    }

    func resolve(_ what: String) {
        guard waits.remove(what) != nil, waits.isEmpty, !done else { return }
        done = true
        isLeaving = true
        isUserInteractionEnabled = false // the page takes touches during the exit
        NNSplash.finished(self)
        let remove = { [weak self] in self?.removeFromSuperview() }
        if cutsIfQuick, exit == "fade", CACurrentMediaTime() - installed < Self.quick { exit = "none" }
        switch exit {
        case "fade":
            UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseOut], animations: { self.alpha = 0 }) { _ in remove() }
        case "zoom":
            let logo = subviews.last { !$0.isHidden }
            UIView.animate(withDuration: 0.4, delay: 0, options: [.curveEaseIn], animations: {
                logo?.transform = CGAffineTransform(scaleX: 2.5, y: 2.5)
                self.alpha = 0
            }) { _ in remove() }
        default:
            remove()
        }
    }
}

/// An animated WebP, PNG (APNG) or GIF on ImageIO: the first frame decoded in init (it is in the first frame on
/// screen), then CGAnimateImageAtURLWithBlock plays it once.
final class NNSplashImagePlayer: UIImageView, NNSplashPlayer {
    private let url: URL

    init(file: URL) {
        url = file
        super.init(frame: .zero)
        contentMode = .scaleAspectFit
        if let src = CGImageSourceCreateWithURL(file as CFURL, nil), let first = CGImageSourceCreateImageAtIndex(src, 0, nil) { image = UIImage(cgImage: first) }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func play(_ done: @escaping () -> Void) {
        var last = -1, ended = false
        let status = CGAnimateImageAtURLWithBlock(url as CFURL, nil) { [weak self] index, frame, stop in
            if ended || self == nil { stop.pointee = true; return }
            if index < last { ended = true; stop.pointee = true; done(); return } // looped: the file's loop count is not ours
            last = index
            self?.image = UIImage(cgImage: frame)
        }
        if status != noErr { done(); return }
        // played once: the sum of the frame delays (the last frame stays)
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.duration(url)) { if !ended { ended = true; done() } }
    }

    private static func duration(_ url: URL) -> Double {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return 0 }
        var total = 0.0
        for i in 0..<CGImageSourceGetCount(src) {
            let props = CGImageSourceCopyPropertiesAtIndex(src, i, nil) as? [CFString: Any] ?? [:]
            let dict = [kCGImagePropertyGIFDictionary, kCGImagePropertyPNGDictionary, kCGImagePropertyWebPDictionary].lazy.compactMap { props[$0] as? [CFString: Any] }.first ?? [:]
            let keys = [kCGImagePropertyGIFUnclampedDelayTime, kCGImagePropertyGIFDelayTime, kCGImagePropertyAPNGUnclampedDelayTime, kCGImagePropertyAPNGDelayTime,
                        kCGImagePropertyWebPUnclampedDelayTime, kCGImagePropertyWebPDelayTime]
            let delay = keys.lazy.compactMap { (dict[$0] as? NSNumber)?.doubleValue }.first { $0 > 0 } ?? 0.1
            total += delay
        }
        return total
    }
}

/// A short muted video on AVPlayer, aspect fit (aspect fill full screen). Until its first frame is ready the launch
/// image under it shows (the same picture); it ends on its last frame.
final class NNSplashVideoPlayer: UIView, NNSplashPlayer {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
    private let player: AVPlayer

    init(file: URL) {
        player = AVPlayer(url: file)
        player.isMuted = true
        player.preventsDisplaySleepDuringVideoPlayback = false
        super.init(frame: .zero)
        let layer = self.layer as! AVPlayerLayer
        layer.player = player
        layer.videoGravity = .resizeAspect
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        (layer as! AVPlayerLayer).videoGravity = autoresizingMask.contains(.flexibleWidth) ? .resizeAspectFill : .resizeAspect
    }

    func play(_ done: @escaping () -> Void) {
        for name in [AVPlayerItem.didPlayToEndTimeNotification, AVPlayerItem.failedToPlayToEndTimeNotification] {
            _ = NotificationCenter.default.addObserver(forName: name, object: player.currentItem, queue: .main) { _ in done() }
        }
        player.play()
    }
}

/// `Splash.done()` (next-native/splash in the islands): a `<Splash.Root until="done">` leaves.
final class NNSplashModule: NSObject, NNModule {
    static let moduleName = "Splash"
    init(context: NNModuleContext) {}

    func call(_ method: String, args: [Any], promise: NNPromise) {
        guard method == "done" else { return promise.reject("E_NO_METHOD", "Splash.\(method) does not exist") }
        DispatchQueue.main.async {
            NNSplash.done()
            promise.resolve(nil)
        }
    }
}

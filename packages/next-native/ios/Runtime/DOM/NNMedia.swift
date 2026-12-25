// `<video>` and `<audio>` (HTMLMediaElement) on AVPlayer. The element's box is an image box (DOM/NNImageView): CSS
// replaced sizing, object-fit and the poster through the image loader come with it; the frames are an AVPlayerLayer
// above the poster, placed by object-fit and object-position, as images. Natural size: the video's once its
// metadata is known, else the width/height attributes', else the poster's, else 300 × 150 (HTML §4.8.9, Chrome's
// LayoutVideo); `<audio controls>` is Chrome's 300 × 54 bar without a ratio, `<audio>` without controls has no box (UA).
//
// State and events follow HTML's media element (Chrome's order): loadstart, durationchange, loadedmetadata, loadeddata,
// canplay, canplaythrough; play then playing; timeupdate at 4 Hz while playing; timeupdate + pause; seeking, timeupdate,
// seeked; timeupdate, pause, ended (a `loop` seeks to 0 instead); volumechange, ratechange, error. Each is a queued task
// (NNEventLoop.afterEvent) dispatched to the element (islands only see events of the elements they render).
//
// Autoplay as Mobile Safari: muted playback (the `autoplay` attribute or play()) needs nothing; with sound it needs a
// tap within the last 5 s (a click/pointerup/keydown dispatched to JS, or the native controls) or an element the user
// already started; otherwise play() rejects with NotAllowedError and `autoplay` does nothing. Unmuting a playing element
// without one pauses it (Chrome). Playback is always inline; fullscreen from the controls or requestFullscreen() (AVKit's
// AVPlayerViewController, loaded with dlopen on first use: AVKit is not in the launch closure, AVFoundation is, SwiftUI
// links it). The audio session is touched only when something plays: ambient while every playing element is muted (the
// user's music keeps playing), playback while one has sound.
//
// Lifecycle: an element whose box leaves the window (a navigation, a tab switch) or an app going to the background
// pauses (with its events); a muted one paused so resumes when it is shown again (Safari's autoplay videos do). A muted
// `autoplay` video plays only while its box is in the viewport (Safari's and Chrome's rule): it waits there, pauses when
// scrolled out and resumes when back. Players are made with the element (preload=none waits for play()/load()) and
// released when it is freed; at most `NNMedia.cap` at once, more elements wait for one (in order). Only a paused player
// that has loaded and shows its first frame gives its own up (off the viewport first, then the least recently used): the
// element keeps its state (readyState, metadata, position) and its frame (a still read from the asset); play() or a seek
// makes a player again.

import AVFoundation
import UIKit

final class NNMedia: NSObject {
    private weak var element: NNElement?
    private weak var document: NNDocument?
    private(set) weak var view: NNImageView?
    let isVideo: Bool

    // HTMLMediaElement state (what the DOM shim reads: forms.js `media`)
    private(set) var paused = true
    private(set) var ended = false
    private(set) var seeking = false
    private(set) var muted = false
    private(set) var volume: Float = 1
    private(set) var rate: Float = 1
    private(set) var readyState = 0
    private(set) var networkState = 0 // EMPTY, IDLE, LOADING, NO_SOURCE
    private(set) var errorCode = 0
    private(set) var duration = Double.nan
    /// The video's display size once its metadata is known (layout's natural size).
    private(set) var videoSize: CGSize?
    private(set) var source: URL?

    private(set) var player: AVPlayer?
    private var layer: AVPlayerLayer?
    private var observations: [NSKeyValueObservation] = []
    /// Chrome's timeupdate timer: 250 ms of wall-clock time while the media time moves (not the media clock's 250 ms:
    /// at playbackRate 0.5 that was 2 Hz; none at rate 0, as Chrome). Runs only while playing (lockstep with Android
    /// NNMedia.kt: paused/parked videos must not wake RunLoop.main at 4 Hz).
    private var ticker: Timer?
    var hasActiveTicker: Bool { ticker != nil }

    private func startTicker() {
        guard ticker == nil else { return }
        let tick = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self, !self.paused, !self.seeking, self.readyState > 0, self.player?.timeControlStatus == .playing,
                  CACurrentMediaTime() - self.lastTick > 0.2 else { return }
            self.queue("timeUpdate")
        }
        RunLoop.main.add(tick, forMode: .common) // also while a scroll view tracks
        ticker = tick
    }

    private func stopTicker() {
        ticker?.invalidate()
        ticker = nil
    }
    private var endObserver: NSObjectProtocol?
    private var controls: NNMediaControls?
    /// HTML's "show poster" flag: until play() or a seek, a poster (when there is one) stands for the video.
    private var showPoster = true
    private var hasPoster = false
    /// The user started it (a gesture): it may play with sound from then on (Safari's per-element rule).
    private var allowed = false
    /// play() was called and `playing` is still to be fired.
    private var awaitingPlaying = false
    /// Paused by the lifecycle (off screen, background), to resume when shown again.
    private var resumeOnShow = false
    /// Where a seek before the metadata (or a released player) starts.
    private var startPosition: Double = 0
    private var mutedProp: Bool?
    private var lastUse = CACurrentMediaTime()
    /// Its box intersects the viewport (videos, after each layout and scroll): muted autoplay waits for it.
    private var inViewport = false
    /// Playing (or waiting to) by muted autoplay: it pauses out of the viewport and starts again in it.
    private var autoMuted = false
    private var waitsForViewport = false
    /// The cap took its player: its state and frame stay until a player is made again (and is ready).
    private var suspended = false
    /// preload=none held its load back (HTML's resource fetch waits): a preload raised later, or play()/load(), starts it.
    private var deferredLoad = false
    /// The player shows its first frame (or cannot show one): the cap may take it.
    private var framed = false
    /// A frame of this source showed (the still the cap leaves is of it).
    private var drew = false
    /// The frame the cap's release left (a layer in the frames' holder) until the next player shows one.
    private var still: CALayer?
    /// Its box is within a screen of the viewport (videos, after each layout and scroll). A still is a full frame (8 MB
    /// for a 1080 × 1920 clip, about twice that once Core Animation holds it): farther away it goes, and it is read from
    /// the asset again when the box comes back within a screen (reels-clone: 20 clips of a feed scrolled through kept
    /// 477 MB on the simulator, 201 MB of it large mallocs and 142 MB Core Animation).
    private var nearViewport = false
    private var stillDropped = false
    /// How far its box is from the viewport in screens (videos, after each layout and scroll): 0 on it, n within n
    /// screens, 3 beyond. The cap takes the farthest player first (evictOne).
    private(set) var screens = 3
    /// A seek while the cap had taken the player fired `seeking`: its seeked follows once the player is made again.
    private var resumeSeekEvents = false
    private var lastTick: CFTimeInterval = 0

    init(element: NNElement, document: NNDocument) {
        self.element = element
        self.document = document
        isVideo = element.tag == "video"
        super.init()
        muted = Self.flag(element, "muted")
        mutedProp = muted
    }

    /// Resource selection starts with the element when it has a `src` (HTML: at the next stable state; `<source>`
    /// children are only known once appended, at the box's first sync).
    static func make(for el: NNElement, document: NNDocument) -> NNMedia? {
        guard el.tag == "video" || el.tag == "audio" else { return nil }
        let m = NNMedia(element: el, document: document)
        if m.isVideo { _ = watchesLayout; videos.add(m) }
        if el.props["src"]?.string?.isEmpty == false { m.load(m.chosenSource()) }
        return m
    }

    // MARK: - Attributes

    /// A boolean attribute (React's `autoPlay={true}`, an HTML fragment's `autoplay=""`).
    static func flag(_ el: NNElement, _ name: String) -> Bool {
        for key in [name, name.lowercased()] {
            switch el.props[key] {
            case .bool(let b)?: return b
            case .string?: return true
            case .number(let n)?: return n != 0
            default: continue
            }
        }
        return false
    }
    private var autoplay: Bool { element.map { Self.flag($0, "autoPlay") } ?? false }
    private var loops: Bool { element.map { Self.flag($0, "loop") } ?? false }
    private var hasControls: Bool { element.map { Self.flag($0, "controls") } ?? false }
    private var preloadNone: Bool { element?.props["preload"]?.string?.lowercased() == "none" }
    /// `preload="auto"` (or `""`, its HTML alias): the page wants it buffered.
    private var preloadAuto: Bool { element?.props["preload"]?.string.map { ["auto", ""].contains($0.lowercased()) } ?? false }

    /// `canPlayType`: "probably" for a type with codecs AVFoundation plays, "maybe" without codecs, "" otherwise.
    static func canPlayType(_ type: String) -> String {
        let t = type.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, AVURLAsset.isPlayableExtendedMIMEType(t) else { return "" }
        return t.lowercased().contains("codecs=") ? "probably" : "maybe"
    }

    /// HTML's resource selection: the `src` attribute, else the first `<source>` whose type this platform plays.
    private func chosenSource() -> URL? {
        guard let el = element, let doc = document else { return nil }
        if let src = el.props["src"]?.string { return src.isEmpty ? nil : doc.resolveAsset(src) }
        for c in el.children where c.tag == "source" {
            guard let src = c.props["src"]?.string, !src.isEmpty else { continue }
            if let t = c.props["type"]?.string, !t.isEmpty, Self.canPlayType(t).isEmpty { continue }
            return doc.resolveAsset(src)
        }
        return nil
    }

    // MARK: - Sync (NNDocument, at each flush of the element's box)

    func sync(view: NNImageView, style s: NNComputedStyle, poster: Bool) {
        if view !== self.view {
            self.view?.media = nil
            self.view = view
            view.media = self
            if let still { view.mediaLayer(still) }
            if let layer { view.mediaLayer(layer) }
            if let controls { view.addSubview(controls) }
        }
        hasPoster = poster
        fit = s[.objectFit].keyword ?? "contain"
        if case .list(let l) = s[.objectPosition], l.count == 4 { objectPosition = l.map { CGFloat($0.number ?? 0) } }
        let m = element.map { Self.flag($0, "muted") } ?? false
        if m != mutedProp { mutedProp = m; setMuted(m) } // React's `muted` prop changed (else JS's value stays)
        let url = chosenSource()
        if url != source { load(url) }
        // preload raised from none (a feed's next clip): the deferred load starts, as Chrome's StartDeferredLoad
        else if deferredLoad, !preloadNone { makePlayer() }
        if hasControls, controls == nil {
            let c = NNMediaControls(media: self)
            controls = c
            view.addSubview(c)
        } else if !hasControls, let c = controls { c.removeFromSuperview(); controls = nil }
        controls?.update()
        if isVideo, let el = element, let doc = document {
            textTracks.sync(el, document: doc)
            captionStyle = Self.captionStyle(el, document: doc)
            cuesChanged()
        }
        view.setNeedsLayout()
        updateLayerVisibility()
    }

    // MARK: - Captions (DOM/NNCaptions)

    /// The `<track>` children's text tracks (videos).
    private(set) lazy var textTracks = NNTextTracks(media: self)
    private var captionsView: NNCaptionsView?
    private var captionStyle = NNCaptionsView.Style()

    /// The video's `::cue` style: the UA's (white on rgba(0,0,0,.8) in sans-serif), the user's caption preferences over it
    /// (NNSystemCaptions: Chrome on macOS and Mobile Safari apply MediaAccessibility's; the default is white text on a
    /// black 50 % window with 8 px corners, which replaces the cue background, an author's too), author `::cue` rules over
    /// the text's colour and font. The size is Chrome's 5 % of the video's smaller side × the user's scale unless a
    /// `::cue` rule sets one.
    private static func captionStyle(_ el: NNElement, document doc: NNDocument) -> NNCaptionsView.Style {
        var out = NNCaptionsView.Style()
        guard let rules = el.rules, let parent = el.style else { return out }
        let s = NNStyleResolver.compute(rules, table: doc.styles, env: doc.env, state: el.styleState.union(.cue), node: el, parent: parent, pseudo: .cue)
        let prefs = NNSystemCaptions.prefs
        let ua = UIColor.white
        if let c = s[.color].color { out.color = s.colorMatrix.apply(c).uiColor }
        if out.color == ua, let t = prefs?.text { out.color = t } // the author's colour stays
        out.background = s[.backgroundColor].color.map { s.colorMatrix.apply($0).uiColor } ?? .clear
        if let p = prefs { // the window, else the user's background (none: transparent), over the author's
            if let w = p.window { out.background = w; out.radius = p.radius } else { out.background = p.background ?? .clear }
            out.scale = p.scale
        }
        out.family = s[.fontFamily].keyword ?? "sans-serif"
        if s.fontSize != parent.fontSize { out.size = CGFloat(s.fontSize) }
        out.weight = s.fontWeight
        out.italic = s[.fontStyle].keyword == "italic" || s[.fontStyle].keyword == "oblique"
        if let first = s[.textShadow].list?.first, case .object(let o) = first { // the first shadow
            let shadow = NSShadow()
            shadow.shadowOffset = CGSize(width: o["x"]?.number ?? 0, height: o["y"]?.number ?? 0)
            shadow.shadowBlurRadius = CGFloat(o["blur"]?.number ?? 0)
            shadow.shadowColor = s.colorMatrix.apply(o["color"]?.color ?? s.color).uiColor
            out.shadow = shadow
        }
        return out
    }

    /// The media time moved since the source loaded (playback, a seek): Chrome works out active cues only from then on (a
    /// cue at 0 does not show on a paused video that never played or seeked).
    private var timeMarched = false

    /// The time or the tracks changed: the active cues again (cuechange), drawn over the frames.
    func cuesChanged(timeEvent: Bool = false) {
        guard isVideo else { return }
        if timeEvent { timeMarched = true }
        guard timeMarched else { return }
        let shown = textTracks.update(time: currentTime, playing: !paused && readyState > 0, rate: Double(rate))
        guard let view, !shown.isEmpty || captionsView != nil else { return }
        let c = captionsView ?? NNCaptionsView()
        if captionsView == nil {
            captionsView = c
            view.addSubview(c)
            view.setNeedsLayout()
        }
        c.fonts = document?.fonts
        if c.style != captionStyle { c.style = captionStyle }
        c.cues = shown
    }

    /// A text track's `load` / `error` (at its <track>) or `cuechange` (forms.js's TextTrack, through the video).
    func trackEvent(_ event: String, _ track: NNTextTracks.Track) {
        guard let video = element, video.id > 0, let i = textTracks.index(of: track.element ?? video) else { return }
        let target = event == "nnCueChange" ? video : track.element
        NNEventLoop.afterEvent { [weak self, weak target] in
            guard let target, let doc = self?.document else { return }
            doc.dispatchHere(event, at: target, payload: event == "nnCueChange" ? ["track": i] : [:])
        }
    }

    private(set) var fit = "contain"
    /// `object-position`: x %, x px, y %, y px (CSS Images 3 §5.5).
    private var objectPosition: [CGFloat] = [50, 0, 50, 0]

    /// The frames' rect in the content box `bounds` by object-fit, placed by object-position.
    func videoRect(in bounds: CGRect) -> CGRect {
        guard let n = videoSize, n.width > 0, n.height > 0, bounds.width > 0, bounds.height > 0 else { return bounds }
        let sx = bounds.width / n.width, sy = bounds.height / n.height
        let scale: CGFloat
        switch fit {
        case "fill": return bounds
        case "cover": scale = max(sx, sy)
        case "none": scale = 1
        case "scale-down": scale = min(1, min(sx, sy))
        default: scale = min(sx, sy)
        }
        let w = n.width * scale, h = n.height * scale
        return CGRect(x: bounds.minX + (bounds.width - w) * objectPosition[0] / 100 + objectPosition[1],
                      y: bounds.minY + (bounds.height - h) * objectPosition[2] / 100 + objectPosition[3], width: w, height: h)
    }

    // MARK: - Loading

    /// Resource selection for a new source (`src` changed, load()): the old player is gone, events from loadstart.
    func load(_ url: URL?) {
        let wasPlaying = !paused
        releasePlayer()
        suspended = false; waitsForViewport = false; autoMuted = false; drew = false; deferredLoad = false
        dropStill()
        source = url
        if readyState > 0 || networkState != 0 { queue("emptied") }
        readyState = 0; duration = .nan; videoSize = nil; ended = false; errorCode = 0; startPosition = 0; showPoster = true
        if wasPlaying { paused = true; queue("pause") }
        view?.mediaSizeChanged()
        guard url != nil else { networkState = element?.props["src"] != nil ? 3 : 0; return }
        networkState = 2
        queue("loadStart")
        if preloadNone && !autoplay { networkState = 1; deferredLoad = true; return } // suspended until play()/load()/a preload
        makePlayer()
    }

    /// A player for the source: at the cap it waits for one to be given up, unless playback needs it now (`force`).
    private func makePlayer(force: Bool = false) {
        guard player == nil, let url = source else { return }
        deferredLoad = false
        // (an object URL, `<audio src={URL.createObjectURL(clip)}>`: its file, JS/Web/NNBlobURLs). A revoked object URL
        // or a file: URL outside the app's own files fails as a source Chrome cannot load (MEDIA_ERR_SRC_NOT_SUPPORTED;
        // Android: NNMediaPlayer's FileNotFoundException), not a load that never ends
        let resolved = url.scheme == "blob" ? NNBlobURLs.file(url.absoluteString) : url.isFileURL && !NNWebFetch.allowedAssetFile(url) ? nil : url
        guard let resolved else {
            errorCode = 4
            networkState = 3
            return queue("error")
        }
        Self.started()
        // nothing far enough to take: one load at a time runs past the cap (metadata and a frame for every element, as
        // Chrome); once it has a frame the cap takes the farthest player back (rebalance)
        if !force, Self.all.allObjects.count >= Self.cap, !Self.evictOne(for: self), Self.all.allObjects.count > Self.cap {
            if !Self.waiting.contains(where: { $0 === self }) { Self.waiting.append(self) }
            return
        }
        Self.waiting.removeAll { $0 === self }
        Self.all.add(self)
        framed = false
        layerShownAt = nil
        let item = AVPlayerItem(asset: AVURLAsset(url: resolved, options: Self.assetOptions(resolved)))
        let p = AVPlayer(playerItem: item)
        p.actionAtItemEnd = .none // the end is handled here (pause + ended, or loop)
        p.isMuted = muted
        p.volume = volume
        player = p
        lastUse = CACurrentMediaTime()
        observations = [
            item.observe(\.status) { [weak self] item, _ in DispatchQueue.main.async { self?.statusChanged(item) } },
            item.observe(\.isPlaybackLikelyToKeepUp) { [weak self] _, _ in DispatchQueue.main.async { self?.bufferChanged() } },
            item.observe(\.presentationSize) { [weak self] item, _ in DispatchQueue.main.async { self?.sizeChanged(item.presentationSize) } },
            p.observe(\.timeControlStatus) { [weak self] _, _ in DispatchQueue.main.async { self?.controlStatusChanged() } },
        ]
        endObserver = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            self?.reachedEnd()
        }
        if isVideo {
            let l = AVPlayerLayer(player: p)
            l.videoGravity = .resize // placed by object-fit (videoRect)
            layer = l
            view?.mediaLayer(l)
            updateLayerVisibility()
            observations.append(l.observe(\.isReadyForDisplay) { [weak self, weak l] _, _ in
                DispatchQueue.main.async { if let self, let l, l === self.layer, l.isReadyForDisplay { self.frameShown() } }
            })
        }
    }

    /// The cap may take its player: paused, loaded, its frame shown, not seeking.
    private var evictable: Bool { player != nil && paused && !suspended && readyState > 0 && framed && !seeking }

    private func frameShown() {
        drew = true
        updateLayerVisibility() // the cap's still goes once the layer's fade-in is over (updateLayerVisibility)
        if !framed { framed = true; Self.rebalance() }
    }

    /// A box off the viewport (a parked page's) may show no frame: the cap may take its player after 2 s; one in the
    /// viewport after 10 s at most.
    private func frameFallback(_ p: AVPlayer, tries: Int = 0) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self, weak p] in
            guard let self, let p, p === self.player, !self.framed else { return }
            if self.inViewport, tries < 4 { self.frameFallback(p, tries: tries + 1) } else { self.framed = true; Self.rebalance() }
        }
    }

    private func statusChanged(_ item: AVPlayerItem) {
        guard item === player?.currentItem else { return }
        switch item.status {
        case .readyToPlay:
            if suspended { // made again after the cap: the state stayed; it starts where it was
                suspended = false
                framed = true
                let events = resumeSeekEvents
                resumeSeekEvents = false
                seek(to: startPosition, events: events, announced: true)
                if !paused { player?.rate = rate }
                Self.rebalance()
                return
            }
            guard readyState == 0 else { return }
            let d = CMTimeGetSeconds(item.duration)
            duration = d.isNaN ? .infinity : d // indefinite: a live stream
            sizeChanged(item.presentationSize)
            readyState = 1
            queue("durationChange"); queue("loadedMetadata")
            if startPosition > 0 { seek(to: startPosition, events: false) }
            readyState = 3
            queue("loadedData"); queue("canPlay")
            bufferChanged()
            if !isVideo { framed = true } else if let p = player { frameFallback(p) }
            if paused, autoplay, muted || allowed {
                if isVideo, muted, !allowed, !inViewport { waitsForViewport = true }
                else { play(gesture: false, autoplay: true); autoMuted = muted && !allowed }
            } else if !paused { player?.rate = rate }
            if rate == 0, awaitingPlaying, !paused { awaitingPlaying = false; queue("playing") } // no .playing at rate 0
            controls?.update()
            Self.rebalance()
        case .failed:
            errorCode = Self.errorCode(item.error, metadata: readyState > 0)
            networkState = 3
            queue("error")
        default: break
        }
    }

    /// HTML's (Chrome's) MediaError code: any failure before the metadata is MEDIA_ERR_SRC_NOT_SUPPORTED (4: the
    /// "dedicated media source failure", a refused connection or a 404 too); after it a network failure is
    /// MEDIA_ERR_NETWORK (2), anything else MEDIA_ERR_DECODE (3). AVFoundation wraps URL errors (NSUnderlyingError).
    static func errorCode(_ error: Error?, metadata: Bool) -> Int {
        guard metadata else { return 4 }
        var e = error as NSError?
        while let x = e { if x.domain == NSURLErrorDomain { return 2 }; e = x.userInfo[NSUnderlyingErrorKey] as? NSError }
        return 3
    }

    private func bufferChanged() {
        guard readyState == 3, player?.currentItem?.isPlaybackLikelyToKeepUp == true else { return }
        readyState = 4
        networkState = 1
        queue("canPlayThrough")
    }

    private func sizeChanged(_ size: CGSize) {
        guard isVideo, size.width > 0, size.height > 0, size != videoSize else { return }
        videoSize = size
        view?.mediaSizeChanged()
    }

    private func controlStatusChanged() {
        guard let p = player else { return }
        switch p.timeControlStatus {
        case .playing:
            if paused { // started outside (fullscreen's controls, Now Playing)
                paused = false; ended = false; queue("play")
            }
            startTicker()
            if awaitingPlaying, readyState >= 3 { awaitingPlaying = false; queue("playing") }
        case .paused:
            // paused outside (fullscreen, an interruption); playbackRate 0 is not paused (Chrome: the time stands still)
            if !paused, !seeking, !suspended, p.rate == 0, rate != 0 { pause() }
            if paused { stopTicker() }
        default: break
        }
        controls?.update()
    }

    private func reachedEnd() {
        if loops { seek(to: 0, events: true); player?.rate = rate; return }
        ended = true
        stopTicker()
        if !paused { paused = true; player?.pause(); queue("timeUpdate"); queue("pause") }
        queue("ended")
        Self.updateSession()
        controls?.update()
    }

    // MARK: - Methods (the DOM shim, the controls)

    /// play(): nil when playback starts, else the promise's DOMException name.
    @discardableResult
    /// An http(s) source's requests: the app's User-Agent (AVPlayer's own is `AppleCoreMedia/…`) and, on the app's
    /// server, its headers and the pin (SPEC §15), as pictures'. `AVURLAssetHTTPHeaderFieldsKey` is not in the SDK's
    /// headers (the key expo-video and react-native-video pass).
    static func assetOptions(_ url: URL) -> [String: Any] {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return [:] }
        var request = URLRequest(url: url)
        NNDeployments.decorate(&request)
        var options: [String: Any] = [AVURLAssetHTTPUserAgentKey: NNWebPlatformIOS.userAgent]
        if let headers = request.allHTTPHeaderFields, !headers.isEmpty { options["AVURLAssetHTTPHeaderFieldsKey"] = headers }
        return options
    }

    func play(gesture: Bool, autoplay: Bool = false) -> String? {
        if gesture || (!muted && Self.hasActivation) { allowed = true }
        if !muted && !allowed { return "NotAllowedError" }
        guard source != nil, errorCode == 0 else { return "NotSupportedError" }
        resumeOnShow = false
        if !autoplay { autoMuted = false; waitsForViewport = false }
        lastUse = CACurrentMediaTime()
        if player == nil { if !suspended { networkState = 2 }; makePlayer(force: true) }
        if ended || (duration.isFinite && currentTime >= duration) { seek(to: 0, events: true) }
        showPoster = false
        updateLayerVisibility()
        if paused {
            paused = false
            ended = false
            lastTick = CACurrentMediaTime() // the first timeupdate 250 ms in (Chrome's timer)
            queue("play")
            awaitingPlaying = true
        }
        startTicker()
        if readyState > 0, !suspended { player?.rate = rate } // made again after the cap: at its ready (statusChanged)
        if player?.timeControlStatus == .playing || rate == 0, awaitingPlaying, readyState >= 3 { awaitingPlaying = false; queue("playing") }
        Self.updateSession()
        controls?.update()
        return nil
    }

    func pause() {
        resumeOnShow = false
        autoMuted = false; waitsForViewport = false
        stopTicker()
        guard !paused else { return }
        paused = true
        awaitingPlaying = false
        player?.pause()
        lastUse = CACurrentMediaTime()
        queue("timeUpdate"); queue("pause")
        Self.updateSession()
        controls?.update()
        Self.rebalance()
    }

    var currentTime: Double {
        guard let p = player, readyState > 0, !suspended else { return startPosition }
        let t = CMTimeGetSeconds(p.currentTime())
        return t.isFinite ? max(0, t) : 0
    }

    /// `announced`: `seeking` already fired (a seek while the cap had taken the player, made again since).
    func seek(to t: Double, events: Bool = true, announced: Bool = false) {
        let t = max(0, duration.isFinite ? min(t, duration) : t)
        showPoster = false
        updateLayerVisibility()
        ended = false
        if suspended { // the cap took its player: one is made again, starting at `t` (the seek's events when it lands)
            startPosition = t
            if events, !resumeSeekEvents { resumeSeekEvents = true; seeking = true; readyState = 1; queue("seeking") }
            if player == nil { makePlayer(force: true) }
            return
        }
        guard let p = player, readyState > 0 else { startPosition = t; return }
        seeking = true
        let ready = announced ? 4 : readyState
        if events, !announced { readyState = 1; queue("seeking") } // as Chrome: back to HAVE_METADATA until the seek lands
        p.seek(to: CMTimeMakeWithSeconds(t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] done in
            DispatchQueue.main.async {
                guard let self, done else { return }
                self.seeking = false
                guard events else { return }
                self.readyState = 3
                self.queue("timeUpdate"); self.queue("seeked"); self.queue("canPlay")
                if self.awaitingPlaying, !self.paused { self.awaitingPlaying = false; self.queue("playing") }
                if ready >= 4 { self.readyState = 4; self.queue("canPlayThrough") } else { self.bufferChanged() }
                self.controls?.update()
            }
        }
    }

    func setMuted(_ m: Bool) {
        guard m != muted else { return }
        muted = m
        player?.isMuted = m
        queue("volumeChange")
        if !m { autoMuted = false }
        if !m, !paused, !allowed, !Self.hasActivation { pause() } // sound needs a gesture (Chrome pauses it)
        if !m, Self.hasActivation { allowed = true }
        Self.updateSession()
        controls?.update()
    }

    func setVolume(_ v: Float) {
        let v = min(1, max(0, v))
        guard v != volume else { return }
        volume = v
        player?.volume = v
        queue("volumeChange")
    }

    func setRate(_ r: Float) {
        guard r != rate, r.isFinite else { return }
        rate = r
        if !paused, readyState > 0, !suspended { player?.rate = r }
        queue("rateChange")
    }

    /// load(): resource selection again (also starts a preload=none element's loading).
    func reload() {
        let url = chosenSource()
        load(url)
        if player == nil, source != nil { makePlayer() }
    }

    // MARK: - Showing

    /// AVPlayerLayer fades its video in (~130 ms on the iPhone 17 Pro) when it is shown with a frame or gets its first
    /// one; the poster or the cap's still stays under it until then (`fadeIn`, with a margin).
    static let fadeIn = 0.3
    /// When the current layer became visible with a frame (nil: hidden or no frame yet).
    private var layerShownAt: CFTimeInterval?

    private func updateLayerVisibility() {
        let poster = showPoster && hasPoster
        let wasHidden = layer?.isHidden ?? true
        layer?.isHidden = poster
        // the poster (or the still) stays until the frames show, as Chrome and Android's twin (its TextureView at alpha 0
        // until rendered): an AVPlayerLayer draws nothing before isReadyForDisplay and then fades its video in; hiding the
        // poster at play() showed the box behind it through the fade (the user's iPhone: a dark flash at each swipe)
        if let l = layer, !l.isHidden, l.isReadyForDisplay {
            if layerShownAt == nil || wasHidden {
                layerShownAt = CACurrentMediaTime()
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.fadeIn) { [weak self, weak l] in
                    if let self, let l, l === self.layer { self.updateLayerVisibility() }
                }
            }
        } else { layerShownAt = nil }
        let faded = layerShownAt.map { CACurrentMediaTime() - $0 >= Self.fadeIn - 0.01 } ?? false
        if faded, still != nil { dropStill() } // the new player's frame is up
        view?.posterHidden = isVideo && !poster && readyState > 0 && (faded || still != nil)
    }

    /// Its box entered or left the window: off screen it pauses (a muted one resumes when shown again).
    func windowChanged() {
        DispatchQueue.main.async { [weak self] in
            guard let self, let view = self.view else { return }
            if view.window == nil { self.lifecyclePause() } else if self.resumeOnShow, UIApplication.shared.applicationState != .background { self.play(gesture: false, autoplay: true) }
        }
    }

    private func lifecyclePause() {
        guard !paused else { return }
        let resume = muted, auto = autoMuted
        pause()
        resumeOnShow = resume
        autoMuted = auto
    }

    /// After a layout or a scroll: the box entered or left the viewport.
    private func viewportCheck() {
        let n = view.map { $0.window != nil ? Int($0.screensAway()) : 3 } ?? 3
        if n != screens {
            screens = n
            if !Self.waiting.isEmpty { Self.rebalance() }
        }
        nearCheck()
        let shown = n == 0
        guard shown != inViewport else { return }
        inViewport = shown
        if shown, suspended, !drew, player == nil { makePlayer() } // the cap took it before it showed a frame: its frame
        // waiting for a player while it would autoplay here: it plays (as Safari loads and plays every one in view)
        if shown, player == nil, autoplay, muted || allowed, Self.waiting.contains(where: { $0 === self }) { makePlayer(force: true) }
        if shown, waitsForViewport {
            waitsForViewport = false
            if paused, muted { play(gesture: false, autoplay: true); autoMuted = true }
        } else if !shown, autoMuted, !paused, muted { pause(); autoMuted = true; waitsForViewport = true }
    }

    func release() {
        fullscreenController?.dismiss(animated: false)
        pause()
        releasePlayer()
        dropStill()
        controls?.removeFromSuperview()
        controls = nil
        view?.media = nil
        Self.videos.remove(self)
        Self.rebalance()
    }

    private func releasePlayer(keepFrame: Bool = false) {
        Self.waiting.removeAll { $0 === self }
        Self.all.remove(self)
        observations.forEach { $0.invalidate() }
        observations = []
        ticker?.invalidate()
        ticker = nil
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        endObserver = nil
        player?.pause()
        // the frame stays (only one that shows: a poster standing for the video stays the poster, as Android's twin)
        if keepFrame, drew, !(showPoster && hasPoster), !nearViewport { // already far: read when it comes back (nearCheck)
            player?.replaceCurrentItem(with: nil)
            layer?.removeFromSuperlayer()
            view?.posterHidden = false // the poster (if any) stands in until the still is read again
            stillDropped = true
        } else if keepFrame, drew, !(showPoster && hasPoster), let p = player, let l = layer, let asset = p.currentItem?.asset {
            // the layer shows it until a still of the same time from the asset replaces it
            makeStill(asset, at: p.currentTime(), frame: l.frame) {
                l.removeFromSuperlayer()
                p.replaceCurrentItem(with: nil)
            }
        } else {
            player?.replaceCurrentItem(with: nil)
            layer?.removeFromSuperlayer()
            view?.posterHidden = false
        }
        player = nil
        layer = nil
    }

    private func dropStill() { still?.removeFromSuperlayer(); still = nil; stillDropped = false }

    /// A still of `asset` at `at` (exact), as large as `frame` on screen, shown below a player made later; `then` runs on
    /// main once it is up (or failed).
    private func makeStill(_ asset: AVAsset, at: CMTime, frame: CGRect, then: @escaping () -> Void = {}) {
        let scale = view?.window?.screen.scale ?? 3
        let g = AVAssetImageGenerator(asset: asset)
        g.appliesPreferredTrackTransform = true
        g.requestedTimeToleranceBefore = .zero
        g.requestedTimeToleranceAfter = .zero
        if frame.width > 0 { g.maximumSize = CGSize(width: frame.width * scale, height: frame.height * scale) }
        g.generateCGImageAsynchronously(for: at) { [weak self] image, _, _ in
            DispatchQueue.main.async {
                if let self, let image, self.suspended, self.still == nil {
                    if self.nearViewport {
                        let s = CALayer()
                        s.contents = image
                        s.contentsGravity = .resize // placed by object-fit, as the frames
                        s.frame = frame
                        self.still = s
                        self.view?.mediaLayer(s) // below a player made later (added above it)
                        self.view?.posterHidden = self.isVideo && self.readyState > 0
                        self.view?.setNeedsLayout()
                    } else { self.stillDropped = true } // already far: read when it comes back
                }
                then()
            }
        }
    }

    /// Far from the viewport a suspended video's still goes; back within a screen it is read from the asset again.
    private func nearCheck() {
        let near = screens <= 1
        guard near != nearViewport else { return }
        nearViewport = near
        if !near, suspended, let s = still { s.removeFromSuperlayer(); still = nil; stillDropped = true; view?.posterHidden = false }
        else if near, stillDropped, suspended, player == nil, let url = source, let view {
            stillDropped = false
            let resolved = url.scheme == "blob" ? NNBlobURLs.file(url.absoluteString) : url
            guard let resolved else { return }
            let asset = AVURLAsset(url: resolved, options: Self.assetOptions(resolved))
            makeStill(asset, at: CMTime(seconds: startPosition, preferredTimescale: 600), frame: videoRect(in: view.bounds))
        }
    }

    /// The cap takes its player: readyState, the metadata, the position and the frame stay.
    private func suspend() {
        startPosition = currentTime
        suspended = true
        releasePlayer(keepFrame: true)
    }

    private func queue(_ event: String) {
        if event == "timeUpdate" { lastTick = CACurrentMediaTime(); controls?.update() }
        if event == "emptied" { timeMarched = false; captionsView?.cues = [] }
        if ["timeUpdate", "seeked", "play", "pause", "ended"].contains(event) { cuesChanged(timeEvent: true) }
        guard let el = element, el.id > 0 else { return } // server-rendered: no JS listens
        NNEventLoop.afterEvent { [weak self, weak el] in
            guard let self, let el, let doc = self.document else { return }
            doc.dispatchHere(event, at: el)
        }
    }

    // MARK: - Fullscreen (AVKit, loaded on first use)

    /// The Fullscreen API's state (document.fullscreenElement, `fullscreenchange` at the element, exitFullscreen()):
    /// the AVPlayerViewController shown, until it is dismissed (its Done button, a swipe, exitFullscreen()).
    private(set) var fullscreen = false
    private weak var fullscreenController: UIViewController?

    func enterFullscreen(from view: UIView) {
        guard fullscreenController == nil, let player, dlopen("/System/Library/Frameworks/AVKit.framework/AVKit", RTLD_LAZY) != nil,
              let type = NSClassFromString("AVPlayerViewController") as? UIViewController.Type else { return }
        var top = view.window?.rootViewController
        while let p = top?.presentedViewController { top = p }
        guard let top else { return }
        let vc = type.init()
        vc.setValue(player, forKey: "player")
        // its dismissal, without AVKit's delegate protocol (AVKit is not linked): a child sees the presentation end
        let watch = NNFullscreenWatch()
        watch.left = { [weak self] in self?.fullscreenChanged(false) }
        vc.addChild(watch)
        watch.view.frame = .zero
        watch.view.isUserInteractionEnabled = false
        vc.view.addSubview(watch.view)
        watch.didMove(toParent: vc)
        fullscreenController = vc
        top.present(vc, animated: true)
        fullscreenChanged(true)
    }

    func exitFullscreen() { fullscreenController?.dismiss(animated: true) }

    private func fullscreenChanged(_ on: Bool) {
        guard on != fullscreen else { return }
        fullscreen = on
        if !on { fullscreenController = nil }
        MainActor.assumeIsolated { NNOrientation.videoFullscreen = on } // it turns freely, as Safari's (App/NNOrientation)
        queue("fullscreenchange") // at the element, bubbling to the document's listeners (dom-element.js TO_WINDOW)
    }

    // MARK: - Shared: activation, the audio session, the app's lifecycle, the decoder cap

    /// The last user gesture JS saw (a click, pointerup or keydown dispatched to an island).
    static var activationTime: CFTimeInterval = 0
    static var hasActivation: Bool { CACurrentMediaTime() - activationTime < 5 }

    /// Players holding a decoder.
    private static let all = NSHashTable<NNMedia>.weakObjects()
    /// Elements waiting for a player (loading at the cap), in order.
    private static var waiting: [NNMedia] = []
    /// Videos (their viewport, checked after each layout and scroll).
    private static let videos = NSHashTable<NNMedia>.weakObjects()
    private static let watchesLayout: Void = {
        NotificationCenter.default.addObserver(forName: NNDocument.didLayout, object: nil, queue: nil) { _ in
            MainActor.assumeIsolated { for m in videos.allObjects { m.viewportCheck() }; regain() }
        }
    }()
    /// The most players holding a decoder at once: AVFoundation decodes out of
    /// process (three playing videos leave the app's footprint at 28 MB); the cap bounds the hardware decoder sessions.
    static var cap = 4

    /// The evictable one farthest from the viewport, then the least recently used, gives its player up. A load for `m`
    /// takes only a player at least as far from the viewport as `m` (a suspended one made again: farther), so a feed's
    /// preloaded next clip is not taken for the one after it (reels-clone: LRU took it on the Redmi's twin and the next
    /// clip started cold, 401 ms instead of 4). Such a load runs past the cap instead (makePlayer), one at a time.
    private static func evictOne(for m: NNMedia) -> Bool { evictOne(floor: m.suspended ? m.screens + 1 : m.screens) }
    private static func evictOne(floor: Int) -> Bool {
        let e = all.allObjects.filter { $0.evictable && $0.screens >= floor }.min { a, b in a.screens != b.screens ? a.screens > b.screens : a.lastUse < b.lastUse }
        e?.suspend()
        return e != nil
    }

    /// After a layout, and whenever the cap may take a player (rebalance): a suspended video the page preloads
    /// (preload="auto": a feed's clip behind or ahead) within a screen gets a player again, nearest first, ready before it
    /// shows: only a free one or a farther one's, never past the cap (its still shows the frame meanwhile). reels-clone skeptic: remade on every video within a screen, 8 paused videos
    /// scrolled across at a cap of 2 made 22 players and held 3.
    private static func regain() {
        for m in videos.allObjects.filter({ $0.screens <= 1 && $0.suspended && $0.player == nil && $0.preloadAuto }).sorted(by: { $0.screens < $1.screens })
        where all.allObjects.count < cap || evictOne(for: m) { m.makePlayer(force: true) }
    }

    /// Back to the cap (after playback or a load past it made more), then players for the waiting ones.
    private static func rebalance() {
        // the farthest paused one goes, once it can (a far load past the cap goes when it has its frame, not a nearer
        // player that has one now)
        while all.allObjects.count > cap, evictOne(floor: all.allObjects.filter(\.paused).map(\.screens).max() ?? 0) {}
        // the nearest waiting one first (a far one cannot take a nearer one's player and must not block it); with
        // nothing far enough to take, one runs past the cap (makePlayer)
        while let i = waiting.indices.min(by: { waiting[$0].screens < waiting[$1].screens }),
              all.allObjects.count < cap || evictOne(for: waiting[i]) || all.allObjects.count == cap {
            waiting.remove(at: i).makePlayer(force: true)
        }
        regain() // a player made since the last layout may be taken now (it has its frame)
    }

    private static let observing: Void = {
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            for m in all.allObjects { m.lifecyclePause() }
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            for m in all.allObjects where m.resumeOnShow && m.view?.window != nil { m.play(gesture: false, autoplay: true) }
        }
    }()
    private static func started() { _ = observing }

    private static var category: AVAudioSession.Category?
    /// While the page records (JS/Web/iOS/NNRecorder: play-and-record) playback leaves the session alone; after, sets it again.
    static var recording = false { didSet { if !recording { category = nil; updateSession() } } }
    /// Ambient while everything playing is muted, playback while something plays with sound.
    static func updateSession() {
        guard !recording else { return }
        let loud = all.allObjects.contains { !$0.paused && !$0.muted }
        let wanted: AVAudioSession.Category = loud ? .playback : .ambient
        guard wanted != category else { return }
        category = wanted
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(wanted)
        if loud { try? session.setActive(true) }
    }

    // MARK: - The DOM shim's op (forms.js `media`)

    func op(_ args: [String: Any]) -> [String: Any] {
        var out: [String: Any] = [:]
        switch args["do"] as? String {
        case "play":
            if let e = play(gesture: false) { out["rejected"] = e } else if !awaitingPlaying { out["playing"] = true }
        case "pause": pause()
        case "load": reload()
        case "seek": if let t = args["time"] as? Double { seek(to: t) }
        case "muted": setMuted(args["value"] as? Bool ?? false)
        case "volume": setVolume(Float(args["value"] as? Double ?? 1))
        case "rate": setRate(Float(args["value"] as? Double ?? 1))
        case "canPlayType": return ["result": Self.canPlayType(args["type"] as? String ?? "")]
        case "tracks": return ["tracks": textTracks.tracks.map(\.json)] // forms.js textTracks
        case "cues": // a track's cue list (TextTrack.cues)
            let i = args["track"] as? Int ?? -1
            return ["cues": textTracks.tracks.indices.contains(i) ? textTracks.tracks[i].cues.map(\.json) : []]
        case "trackMode": textTracks.setMode(args["track"] as? Int ?? -1, args["mode"] as? String ?? ""); return ["tracks": textTracks.tracks.map(\.json)]
        case "fullscreen": if let view { enterFullscreen(from: view) }
        case "exitFullscreen": exitFullscreen()
        default: break
        }
        out["fullscreen"] = fullscreen
        out["paused"] = paused; out["ended"] = ended; out["seeking"] = seeking; out["muted"] = muted
        out["volume"] = Double(volume); out["playbackRate"] = Double(rate); out["readyState"] = readyState
        out["networkState"] = networkState; out["currentTime"] = currentTime
        out["duration"] = duration.isNaN ? "NaN" : duration.isInfinite ? "Infinity" : duration as Any
        out["videoWidth"] = Double(videoSize?.width ?? 0); out["videoHeight"] = Double(videoSize?.height ?? 0)
        if errorCode != 0 { out["error"] = errorCode }
        out["currentSrc"] = source?.absoluteString ?? ""
        return out
    }
}

/// A hidden child of the fullscreen AVPlayerViewController: its viewDidDisappear when the presentation ends.
private final class NNFullscreenWatch: UIViewController {
    var left: (() -> Void)?
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        guard let p = parent, p.isBeingDismissed || p.presentingViewController == nil else { return }
        left?()
        left = nil
    }
}

// MARK: - Controls: a small overlay in the platform's look (play/pause, time, scrubber, mute, fullscreen)

final class NNMediaControls: UIView {
    private weak var media: NNMedia?
    private let bar = UIView()
    private let playButton = UIButton(type: .system)
    private let muteButton = UIButton(type: .system)
    private let fullButton = UIButton(type: .system)
    private let time = UILabel()
    private let slider = UISlider()
    private var hideTimer: Timer?

    init(media: NNMedia) {
        self.media = media
        super.init(frame: .zero)
        let video = media.isVideo
        bar.backgroundColor = video ? UIColor(white: 0.1, alpha: 0.55) : UIColor(white: 0.94, alpha: 1)
        bar.layer.cornerRadius = video ? 10 : 27
        addSubview(bar)
        let tint: UIColor = video ? .white : .label
        for (b, action) in [(playButton, #selector(togglePlay)), (muteButton, #selector(toggleMute)), (fullButton, #selector(fullscreen))] {
            b.tintColor = tint
            b.addTarget(self, action: action, for: .touchUpInside)
            bar.addSubview(b)
        }
        fullButton.setImage(UIImage(systemName: "arrow.up.left.and.arrow.down.right"), for: .normal)
        fullButton.isHidden = !video
        time.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        time.textColor = tint
        bar.addSubview(time)
        slider.minimumTrackTintColor = tint
        slider.maximumTrackTintColor = tint.withAlphaComponent(0.3)
        slider.setThumbImage(Self.thumb(tint), for: .normal)
        slider.addTarget(self, action: #selector(scrub), for: .valueChanged)
        slider.isContinuous = false
        bar.addSubview(slider)
        if video { addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(toggleBar))) }
        update()
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    private static func thumb(_ color: UIColor) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 12, height: 12)).image { _ in color.setFill(); UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: 12, height: 12)).fill() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let video = media?.isVideo ?? true
        bar.frame = video ? CGRect(x: 8, y: max(0, bounds.height - 44), width: max(0, bounds.width - 16), height: min(36, bounds.height)) : bounds
        let h = bar.bounds.height, w = bar.bounds.width
        playButton.frame = CGRect(x: 4, y: 0, width: 36, height: h)
        let right: CGFloat = video ? 72 : 40
        fullButton.frame = CGRect(x: w - 36, y: 0, width: 32, height: h)
        muteButton.frame = CGRect(x: w - right, y: 0, width: 32, height: h)
        time.sizeToFit()
        time.frame = CGRect(x: 42, y: (h - time.bounds.height) / 2, width: time.bounds.width, height: time.bounds.height)
        let sx = time.frame.maxX + 8
        slider.frame = CGRect(x: sx, y: 0, width: max(0, w - right - 4 - sx), height: h)
    }

    func update() {
        guard let m = media else { return }
        playButton.setImage(UIImage(systemName: m.paused ? "play.fill" : "pause.fill"), for: .normal)
        muteButton.setImage(UIImage(systemName: m.muted ? "speaker.slash.fill" : "speaker.wave.2.fill"), for: .normal)
        let t = m.currentTime, d = m.duration
        time.text = "\(Self.clock(t)) / \(Self.clock(d.isFinite ? d : 0))"
        if !slider.isTracking { slider.value = d.isFinite && d > 0 ? Float(t / d) : 0 }
        setNeedsLayout()
    }

    private static func clock(_ s: Double) -> String {
        let s = Int(s.rounded(.down))
        return "\(s / 60):" + String(format: "%02d", s % 60)
    }

    @objc private func togglePlay() {
        guard let m = media else { return }
        if m.paused { m.play(gesture: true) } else { m.pause() }
        scheduleHide()
    }
    @objc private func toggleMute() { media?.setMuted(!(media?.muted ?? false)); NNMedia.activationTime = CACurrentMediaTime() }
    @objc private func fullscreen() { media?.enterFullscreen(from: self) }
    @objc private func scrub() { if let m = media, m.duration.isFinite { m.seek(to: Double(slider.value) * m.duration) } }
    @objc private func toggleBar() { bar.isHidden.toggle(); if !bar.isHidden { scheduleHide() } }

    private func scheduleHide() {
        hideTimer?.invalidate()
        guard media?.isVideo == true else { return }
        hideTimer = Timer.scheduledTimer(withTimeInterval: 3, repeats: false) { [weak self] _ in
            guard let self, self.media?.paused == false else { return }
            self.bar.isHidden = true
        }
    }
}

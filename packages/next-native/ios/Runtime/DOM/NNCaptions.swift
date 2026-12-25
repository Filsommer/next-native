// `<track>` captions of a `<video>` (HTML §4.8.11, WebVTT, as Chrome 157 draws them): the element's `<track>` children
// are its text tracks (kind subtitles/captions/descriptions/chapters/metadata, label, srclang); the first `default`
// subtitles or captions track shows (Chrome without caption preferences), a `default` chapters/metadata track is hidden,
// the others are disabled until JS sets `mode`. A track that is not disabled loads its WebVTT file (`load` / `error` at
// the <track>), and at each time change (timeupdate, seeks, a timer to the next cue boundary while playing) its active
// cues (start ≤ t < end) are worked out: a change queues `cuechange` (forms.js's TextTrack) and the showing tracks' cues
// are drawn over the video as Chrome's default caption style (Chromium's mediaControls.css + VTTCue): white text in
// sans-serif at 5 % of the smaller side of the video's content box, on rgba(0,0,0,.8) behind each line, centred, laid
// out by the cue settings (line, position, size, align; WebVTT §7.2's snap-to-lines with collision steps), avoiding
// each other. Author `::cue` rules (the `cue` atom: color, background-color, font, text-shadow) restyle them.
// Not done: vertical cues, regions, `::cue(<selector>)`, ruby (rt text is dropped), VTTCue / addTextTrack() from JS.
// Kotlin: render/NNCaptions.kt (lockstep).

import UIKit

struct NNVTTCue: Equatable {
    var id = ""
    var start = 0.0
    var end = 0.0
    /// nil: `auto`. A number of lines when `snapToLines`, else a percentage of the video's height.
    var line: Double?
    var snapToLines = true
    var lineAlign = "start"
    /// nil: `auto` (from `align`).
    var position: Double?
    var positionAlign = "auto"
    var size = 100.0
    var align = "center"
    /// The cue's text as the file has it (VTTCue.text).
    var text = ""
    var runs: [Run] = []

    struct Run: Equatable {
        var text: String
        var bold = false, italic = false, underline = false
    }

    var json: [String: Any] {
        ["id": id, "startTime": start, "endTime": end, "text": text, "line": line.map { $0 as Any } ?? "auto", "snapToLines": snapToLines,
         "position": position.map { $0 as Any } ?? "auto", "size": size, "align": align, "lineAlign": lineAlign, "positionAlign": positionAlign]
    }
}

/// The WebVTT file format's parser (W3C WebVTT §6): the header, cue blocks (an optional identifier line, the timings
/// with settings, the text), NOTE / STYLE / REGION blocks skipped.
enum NNWebVTT {
    static func parse(_ source: String) -> [NNVTTCue]? {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
        guard var first = lines.first else { return nil }
        if first.hasPrefix("\u{FEFF}") { first.removeFirst() }
        guard first.hasPrefix("WEBVTT"), first.count == 6 || [" ", "\t"].contains(first.dropFirst(6).first.map(String.init) ?? "") else { return nil }
        var cues: [NNVTTCue] = []
        var i = 1
        while i < lines.count, !lines[i].isEmpty { i += 1 } // the header's other lines
        while i < lines.count {
            while i < lines.count, lines[i].isEmpty { i += 1 }
            var block: [String] = []
            while i < lines.count, !lines[i].isEmpty { block.append(lines[i]); i += 1 }
            guard !block.isEmpty else { break }
            let k = block[0].contains("-->") ? 0 : 1
            guard k < block.count, block[k].contains("-->"), var cue = timing(block[k]) else { continue }
            if k == 1 { cue.id = block[0] }
            cue.text = block[(k + 1)...].joined(separator: "\n")
            cue.runs = runs(cue.text)
            cues.append(cue)
        }
        return cues
    }

    /// `(hh:)mm:ss.ttt`.
    static func timestamp(_ s: String) -> Double? {
        // WebVTT §6.3's grammar: ASCII digits only in every part (Int() would take a sign: "00:+1.000"); the Kotlin twin's
        let parts = s.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2 || parts.count == 3, let last = parts.last else { return nil }
        let sec = last.split(separator: ".", omittingEmptySubsequences: false)
        guard sec.count == 2, sec[0].count == 2, sec[1].count == 3, let s0 = digits(sec[0]), let ms = digits(sec[1]), s0 < 60,
              parts[parts.count - 2].count == 2, let m = digits(parts[parts.count - 2]), m < 60 else { return nil }
        let h = parts.count == 3 ? (parts[0].count >= 2 ? digits(parts[0]) : nil) : 0
        guard let h else { return nil }
        return Double(h) * 3600 + Double(m * 60 + s0) + Double(ms) / 1000
    }

    /// One or more ASCII digits as a number, else nil.
    private static func digits(_ s: Substring) -> Int? {
        !s.isEmpty && s.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }) ? Int(s) : nil
    }

    /// WebVTT's percentage: ASCII digits, optionally "." and more digits, then "%", 0...100 (Double() would take
    /// "0x10", "+5", "1e1").
    private static func percent(_ s: Substring) -> Double? {
        guard s.hasSuffix("%"), isDecimal(s.dropLast()), let n = Double(s.dropLast()), n <= 100 else { return nil }
        return n
    }

    /// digits ("." digits)?: WebVTT's real number without a sign.
    private static func isDecimal(_ s: Substring) -> Bool {
        let p = s.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
        return p.allSatisfy { !$0.isEmpty && $0.utf8.allSatisfy { $0 >= 48 && $0 <= 57 } }
    }

    /// The timings line and its settings (WebVTT §6.3: an invalid setting is skipped).
    static func timing(_ line: String) -> NNVTTCue? {
        let parts = line.components(separatedBy: "-->")
        guard parts.count >= 2, let start = timestamp(parts[0].trimmingCharacters(in: .whitespaces)) else { return nil }
        let tokens = parts[1...].joined(separator: "-->").split(whereSeparator: { $0 == " " || $0 == "\t" })
        guard let endToken = tokens.first, let end = timestamp(String(endToken)) else { return nil }
        var cue = NNVTTCue(start: start, end: end)
        for t in tokens.dropFirst() {
            guard let colon = t.firstIndex(of: ":") else { continue }
            let name = t[..<colon], value = t[t.index(after: colon)...]
            let pair = value.split(separator: ",", maxSplits: 1, omittingEmptySubsequences: false)
            switch name {
            case "line":
                if let p = percent(pair[0]) { cue.line = p; cue.snapToLines = false }
                else if isDecimal(pair[0].hasPrefix("-") ? pair[0].dropFirst() : pair[0]), let n = Double(pair[0]) { cue.line = n; cue.snapToLines = true }
                else { continue }
                if pair.count == 2, ["start", "center", "end"].contains(String(pair[1])) { cue.lineAlign = String(pair[1]) }
            case "position":
                guard let p = percent(pair[0]) else { continue }
                cue.position = p
                if pair.count == 2, ["line-left", "center", "line-right"].contains(String(pair[1])) { cue.positionAlign = String(pair[1]) }
            case "size": if let p = percent(value) { cue.size = p }
            case "align": if ["start", "center", "end", "left", "right"].contains(String(value)) { cue.align = String(value) }
            default: break
            }
        }
        return cue
    }

    /// The cue text's runs: `<b>`, `<i>`, `<u>` style them; `<c>`, `<v>`, `<lang>`, `<ruby>` and timestamps keep their
    /// text; `<rt>` text is dropped; character references decoded.
    static func runs(_ text: String) -> [NNVTTCue.Run] {
        var out: [NNVTTCue.Run] = []
        var b = 0, i = 0, u = 0, rt = 0
        var s = Substring(text)
        while !s.isEmpty {
            if s.first == "<", let close = s.firstIndex(of: ">") {
                var tag = s[s.index(after: s.startIndex)..<close]
                let closing = tag.first == "/"
                if closing { tag = tag.dropFirst() }
                let name = tag.prefix { $0 != "." && $0 != " " && $0 != "\t" }
                let d = closing ? -1 : 1
                switch name {
                case "b": b = max(0, b + d)
                case "i": i = max(0, i + d)
                case "u": u = max(0, u + d)
                case "rt": rt = max(0, rt + d)
                default: break
                }
                s = s[s.index(after: close)...]
                continue
            }
            let next = s.dropFirst().firstIndex(of: "<").flatMap { s[$0...].contains(">") ? $0 : nil } ?? s.endIndex
            if rt == 0 {
                let t = entities(String(s[..<next]))
                if let last = out.last, last.bold == (b > 0), last.italic == (i > 0), last.underline == (u > 0) { out[out.count - 1].text += t }
                else { out.append(.init(text: t, bold: b > 0, italic: i > 0, underline: u > 0)) }
            }
            s = s[next...]
        }
        return out
    }

    static func entities(_ s: String) -> String {
        guard s.contains("&") else { return s }
        let named = ["amp": "&", "lt": "<", "gt": ">", "lrm": "\u{200E}", "rlm": "\u{200F}", "nbsp": "\u{00A0}", "quot": "\"", "apos": "'"]
        var out = "", rest = Substring(s)
        while let amp = rest.firstIndex(of: "&") {
            out += rest[..<amp]
            let after = rest[rest.index(after: amp)...]
            if let semi = after.firstIndex(of: ";"), after.distance(from: after.startIndex, to: semi) <= 8 {
                let name = after[..<semi]
                var ch: String? = named[String(name)]
                if ch == nil, name.hasPrefix("#") {
                    let num = name.dropFirst()
                    let v = num.hasPrefix("x") || num.hasPrefix("X") ? UInt32(num.dropFirst(), radix: 16) : UInt32(num)
                    ch = v.flatMap(Unicode.Scalar.init).map { String(Character($0)) }
                }
                if let ch { out += ch; rest = after[after.index(after: semi)...]; continue }
            }
            out += "&"
            rest = after
        }
        return out + rest
    }
}

/// A media element's text tracks (main thread, owned by NNMedia).
final class NNTextTracks {
    final class Track {
        weak var element: NNElement?
        var kind = "subtitles", label = "", language = "", id = ""
        var mode = "disabled"
        /// NONE, LOADING, LOADED, ERROR (HTMLTrackElement.readyState).
        var readyState = 0
        var src: URL?
        var cues: [NNVTTCue] = []
        var active: [Int] = []
        var json: [String: Any] {
            ["kind": kind, "label": label, "language": language, "id": id, "mode": mode, "readyState": readyState,
             "cues": cues.count, "active": active, "element": element?.id ?? 0]
        }
    }

    private(set) var tracks: [Track] = []
    private weak var media: NNMedia?
    private var timer: Timer?

    init(media: NNMedia) { self.media = media }

    static let kinds: Set<String> = ["subtitles", "captions", "descriptions", "chapters", "metadata"]

    /// The `<track>` children (at each sync of the element): new ones become tracks, gone ones leave, attributes follow.
    func sync(_ video: NNElement, document: NNDocument) {
        let children = video.children.filter { $0.tag == "track" }
        let before = tracks
        tracks = children.map { el in
            let t = before.first { $0.element === el } ?? Track()
            t.element = el
            let kind = (el.props["kind"]?.string ?? "subtitles").lowercased()
            t.kind = Self.kinds.contains(kind) ? kind : el.props["kind"] == nil ? "subtitles" : "metadata"
            t.label = el.props["label"]?.string ?? ""
            t.language = el.props["srcLang"]?.string ?? el.props["srclang"]?.string ?? ""
            t.id = el.props["id"]?.string ?? ""
            let src = el.props["src"]?.string.flatMap { $0.isEmpty ? nil : document.resolveAsset($0) }
            if src != t.src { t.src = src; t.readyState = 0; t.cues = []; t.active = [] }
            return t
        }
        guard tracks.map(ObjectIdentifier.init) != before.map(ObjectIdentifier.init) else { return loadAll() }
        // HTML's automatic text track selection (no caption preferences): the first default subtitles / captions track
        // shows; default chapters and metadata tracks are hidden
        let fresh = tracks.filter { t in !before.contains { $0 === t } }
        if !tracks.contains(where: { $0.mode == "showing" && ($0.kind == "subtitles" || $0.kind == "captions") }),
           let t = fresh.first(where: { ($0.kind == "subtitles" || $0.kind == "captions") && NNMedia.flag($0.element!, "default") }) { t.mode = "showing" }
        for t in fresh where (t.kind == "chapters" || t.kind == "metadata") && NNMedia.flag(t.element!, "default") && t.mode == "disabled" { t.mode = "hidden" }
        loadAll()
        media?.cuesChanged()
    }

    /// JS set `mode` (TextTrack.mode).
    func setMode(_ index: Int, _ mode: String) {
        guard tracks.indices.contains(index), ["disabled", "hidden", "showing"].contains(mode), tracks[index].mode != mode else { return }
        tracks[index].mode = mode
        if mode == "disabled" { tracks[index].active = [] }
        loadAll()
        media?.cuesChanged()
    }

    private func loadAll() {
        for t in tracks where t.mode != "disabled" && t.readyState == 0 {
            guard let url = t.src, (!url.isFileURL || NNWebFetch.allowedAssetFile(url)) else { t.readyState = 3; media?.trackEvent("error", t); continue }
            t.readyState = 1
            var request = URLRequest(url: url)
            request.setValue(NNWebPlatformIOS.userAgent, forHTTPHeaderField: "User-Agent")
            NNDeployments.decorate(&request)
            URLSession.shared.dataTask(with: request) { [weak self, weak t] data, response, _ in
                let ok = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? (data != nil)
                let cues = ok ? data.flatMap { String(data: $0, encoding: .utf8) }.flatMap(NNWebVTT.parse) : nil
                DispatchQueue.main.async {
                    guard let self, let t, t.src == url, t.readyState == 1 else { return }
                    t.readyState = cues == nil ? 3 : 2
                    t.cues = cues ?? []
                    self.media?.trackEvent(cues == nil ? "error" : "load", t)
                    self.media?.cuesChanged()
                }
            }.resume()
        }
    }

    /// The active cues at `time` (HTML's "time marches on"): a track whose set changed gets `cuechange`; returns the
    /// showing tracks' cues to draw, each with its track's place among them (WebVTT's computed line of `auto`).
    func update(time: Double, playing: Bool, rate: Double) -> [(cue: NNVTTCue, track: Int)] {
        timer?.invalidate(); timer = nil
        var shown: [(NNVTTCue, Int)] = []
        var showing = 0
        var next = Double.infinity
        for t in tracks {
            guard t.mode != "disabled" else { continue }
            let now = t.cues.indices.filter { t.cues[$0].start <= time && time < t.cues[$0].end }
            if now != t.active { t.active = now; media?.trackEvent("nnCueChange", t) }
            for c in t.cues {
                if c.start > time { next = min(next, c.start) }
                if c.end > time { next = min(next, c.end) }
            }
            if t.mode == "showing" { shown += now.map { (t.cues[$0], showing) }; showing += 1 }
        }
        if playing, next.isFinite, rate > 0 { // the next boundary, not the next 250 ms timeupdate
            timer = Timer.scheduledTimer(withTimeInterval: max(0.01, (next - time) / rate), repeats: false) { [weak self] _ in self?.media?.cuesChanged() }
        }
        return shown
    }

    func index(of el: NNElement) -> Int? { tracks.firstIndex { $0.element === el } }

    deinit { timer?.invalidate() }
}

/// The showing cues over the video (Chrome's default caption style, restyled by `::cue`).
final class NNCaptionsView: UIView {
    struct Style: Equatable {
        var color = UIColor.white
        /// Behind each line of the cue (the inline cue box's background, sliced across lines with `radius`).
        var background = UIColor(white: 0, alpha: 0.8)
        var radius: CGFloat = 0
        var family = "sans-serif"
        /// nil: Chrome's 5 % of the video's smaller side (× the user's caption size).
        var size: CGFloat?
        var scale: CGFloat = 1
        var weight = 400.0
        var italic = false
        var shadow: NSShadow?
    }

    var cues: [(cue: NNVTTCue, track: Int)] = [] { didSet { setNeedsDisplay() } }
    var style = Style() { didSet { setNeedsDisplay() } }
    weak var fonts: NNFonts?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isUserInteractionEnabled = false
        clipsToBounds = true
        contentMode = .redraw
        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func draw(_ rect: CGRect) {
        guard let fonts, !cues.isEmpty, bounds.width > 0, bounds.height > 0 else { return }
        let w = bounds.width, h = bounds.height
        let size = style.size ?? min(w, h) * 0.05 * style.scale
        var placed: [CGRect] = []
        for (cue, track) in cues {
            let lines = NNCaptionsLayout.lines(cue, fonts: fonts, style: style, size: size, width: w)
            guard let box = NNCaptionsLayout.place(cue, track: track, lines: lines, in: CGSize(width: w, height: h), avoiding: placed) else { continue }
            placed.append(box)
            style.background.setFill()
            for (i, l) in lines.items.enumerated() {
                let r = CGRect(x: box.minX + l.x, y: box.minY + l.y + l.backgroundTop, width: l.width, height: l.backgroundHeight)
                // one inline box over the lines (box-decoration-break: slice): its start corners on the first line, its
                // end corners on the last; radii scaled down to fit (CSS Backgrounds 3 §5.5)
                let radius = min(style.radius, r.height / 2, r.width / 2)
                var corners: UIRectCorner = []
                if i == 0 { corners.formUnion([.topLeft, .bottomLeft]) }
                if i == lines.items.count - 1 { corners.formUnion([.topRight, .bottomRight]) }
                UIBezierPath(roundedRect: r, byRoundingCorners: radius > 0 ? corners : [], cornerRadii: CGSize(width: radius, height: radius)).fill()
            }
            for l in lines.items { l.text.draw(at: CGPoint(x: box.minX + l.x, y: box.minY + l.y + l.textTop)) }
        }
    }
}

/// WebVTT's cue box layout (§7.2 "apply WebVTT cue settings"), shared by the drawing and its tests.
enum NNCaptionsLayout {
    struct Line { var text: NSAttributedString; var x: CGFloat; var y: CGFloat; var width: CGFloat; var textTop: CGFloat; var backgroundTop: CGFloat; var backgroundHeight: CGFloat }
    struct Lines { var items: [Line]; var boxX: CGFloat; var boxWidth: CGFloat; var step: CGFloat; var height: CGFloat }

    /// The cue's box across (position, size, alignment) and its lines (wrapped in the box, aligned, each `step` high).
    static func lines(_ cue: NNVTTCue, fonts: NNFonts, style: NNCaptionsView.Style, size: CGFloat, width w: CGFloat) -> Lines {
        let align = cue.align
        let pos = cue.position ?? (align == "left" || align == "start" ? 0 : align == "right" || align == "end" ? 100 : 50)
        let pa = cue.positionAlign != "auto" ? cue.positionAlign : align == "left" || align == "start" ? "line-left" : align == "right" || align == "end" ? "line-right" : "center"
        let maximum = pa == "line-left" ? 100 - pos : pa == "line-right" ? pos : 2 * min(pos, 100 - pos)
        let sz = min(cue.size, maximum)
        let boxX = w * CGFloat(pos - (pa == "line-left" ? 0 : pa == "line-right" ? sz : sz / 2)) / 100
        let boxW = w * CGFloat(sz) / 100
        let family = fonts.firstAvailable(style.family)
        let base = fonts.font(family: family, size: Double(size), weight: style.weight, italic: style.italic)
        let text = NSMutableAttributedString()
        for r in cue.runs {
            let f = r.bold || r.italic ? fonts.font(family: family, size: Double(size), weight: r.bold ? max(700, style.weight) : style.weight, italic: r.italic || style.italic) : base
            var a: [NSAttributedString.Key: Any] = [.font: f, .foregroundColor: style.color]
            if r.underline { a[.underlineStyle] = NSUnderlineStyle.single.rawValue }
            if let s = style.shadow { a[.shadow] = s }
            text.append(NSAttributedString(string: r.text, attributes: a))
        }
        // the line box of `line-height: normal` (the CSS content area: Helvetica's adjusted ascent, NNFonts.cssAscent, +
        // descent + line gap; the baseline at its ascent): Chrome 157's cue background
        // covers it (the cue box's tight line box), the lines touching
        let step = base.cssAscent + (-base.descender).rounded() + base.leading.rounded(), content = step
        let storage = NSTextStorage(attributedString: text)
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: max(1, boxW), height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        var items: [Line] = []
        manager.ensureLayout(for: container)
        // where TextKit puts a line's baseline in its fragment (what `draw(at:)` uses): the text is moved so that it lands
        // on the CSS line box's ascent
        let baseline = manager.numberOfGlyphs > 0 ? manager.location(forGlyphAt: 0).y : base.ascender
        manager.enumerateLineFragments(forGlyphRange: NSRange(location: 0, length: manager.numberOfGlyphs)) { _, used, _, glyphs, _ in
            let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
            let str = (text.string as NSString).substring(with: chars)
            let trimmed = str.replacingOccurrences(of: #"[\s]+$"#, with: "", options: .regularExpression)
            let piece = text.attributedSubstring(from: NSRange(location: chars.location, length: (trimmed as NSString).length))
            let lw = ceil(piece.size().width)
            let x = align == "left" || align == "start" ? 0 : align == "right" || align == "end" ? boxW - lw : (boxW - lw) / 2
            items.append(Line(text: piece, x: x, y: CGFloat(items.count) * step, width: lw,
                              textTop: base.cssAscent - baseline, backgroundTop: (step - content) / 2, backgroundHeight: content))
            _ = used
        }
        return Lines(items: items, boxX: boxX, boxWidth: boxW, step: step, height: CGFloat(items.count) * step)
    }

    /// The box's place down the video: snap-to-lines (a line number; `auto` is the track's place among the showing ones,
    /// from the bottom) moved by whole lines off other cues and into the video, or a percentage with its line alignment.
    static func place(_ cue: NNVTTCue, track: Int, lines: Lines, in area: CGSize, avoiding placed: [CGRect]) -> CGRect? {
        guard !lines.items.isEmpty else { return nil }
        let h = area.height
        func frame(_ top: CGFloat) -> CGRect { CGRect(x: lines.boxX, y: top, width: lines.boxWidth, height: lines.height) }
        if !cue.snapToLines, let line = cue.line {
            var top = h * CGFloat(line) / 100
            if cue.lineAlign == "center" { top -= lines.height / 2 } else if cue.lineAlign == "end" { top -= lines.height }
            return frame(min(max(0, top), max(0, h - lines.height)))
        }
        let line = cue.line ?? Double(-(track + 1))
        var step = lines.step
        var top = CGFloat(line) * step
        if line < 0 { top += h; step = -step }
        let specified = top
        var switched = false
        for _ in 0..<1000 {
            let r = frame(top)
            // overlap as Android's RectF.intersects: boxes that only touch do not
            if r.minY >= 0, r.maxY <= h, !placed.contains(where: { $0.minX < r.maxX && r.minX < $0.maxX && $0.minY < r.maxY && r.minY < $0.maxY }) { break }
            if (step < 0 && r.minY < 0) || (step > 0 && r.maxY > h) {
                if switched { break }
                switched = true; top = specified; step = -step
            }
            top += step
        }
        return frame(top)
    }
}

/// The user's caption preferences (MediaAccessibility's user domain, as Mobile Safari and Chrome on macOS apply them over
/// the UA's caption style): text colour, the background and the rounded "window" behind the text, the text size. The
/// framework is loaded on the first caption drawn (dlopen, as AVKit), never at launch.
enum NNSystemCaptions {
    struct Prefs { var text: UIColor?; var background: UIColor?; var window: UIColor?; var radius: CGFloat; var scale: CGFloat }

    static let prefs: Prefs? = {
        guard let h = dlopen("/System/Library/Frameworks/MediaAccessibility.framework/MediaAccessibility", RTLD_LAZY) else { return nil }
        typealias CopyColor = @convention(c) (Int, UnsafeMutablePointer<Int>?) -> Unmanaged<CGColor>?
        typealias GetFloat = @convention(c) (Int, UnsafeMutablePointer<Int>?) -> CGFloat
        let user = 1 // kMACaptionAppearanceDomainUser
        func float(_ name: String) -> CGFloat? { dlsym(h, name).map { unsafeBitCast($0, to: GetFloat.self)(user, nil) } }
        func color(_ name: String, opacity: String) -> UIColor? {
            guard let f = dlsym(h, name), let cg = unsafeBitCast(f, to: CopyColor.self)(user, nil)?.takeRetainedValue() else { return nil }
            let a = float(opacity) ?? 1
            return a > 0 ? UIColor(cgColor: cg).withAlphaComponent(a) : nil
        }
        return Prefs(text: color("MACaptionAppearanceCopyForegroundColor", opacity: "MACaptionAppearanceGetForegroundOpacity"),
                     background: color("MACaptionAppearanceCopyBackgroundColor", opacity: "MACaptionAppearanceGetBackgroundOpacity"),
                     window: color("MACaptionAppearanceCopyWindowColor", opacity: "MACaptionAppearanceGetWindowOpacity"),
                     radius: float("MACaptionAppearanceGetWindowRoundedCornerRadius") ?? 0,
                     scale: float("MACaptionAppearanceGetRelativeCharacterSize") ?? 1)
    }()
}

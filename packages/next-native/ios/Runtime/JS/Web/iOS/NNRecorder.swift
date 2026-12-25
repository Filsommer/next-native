// getUserMedia({ audio }) + MediaRecorder's native half on iOS (src/runtime/web/media-recorder.js: the API lives there;
// Android twin js/NNRecorder.kt). `__nnWeb.mic(op, arg, callback)`:
//   "state" → "granted" | "denied" | "prompt" (AVAudioApplication; "denied" without NSMicrophoneUsageDescription, which
//   next-native.config.json `permissions.microphone` writes: touching the microphone without it kills the app on a device);
//   "ask" → iOS's prompt with that text, resolves "granted" | "denied"; "start" (arg: bits per second, clamped to the
//   32,000-256,000 AAC 44.1 kHz mono takes: AVAudioRecorder refuses others, Chrome / Android clamp) → AVAudioRecorder,
//   AAC 44.1 kHz mono into Caches/nn-rec/rec-<uuid>.m4a (NNBlobURLs.recordings: __nnWeb.readFile reads there; not
//   nn-files, which the file input empties at its first pick); "pause" / "resume" / "stop" (arg: the start's callback
//   id; another start's is ignored, so a refused recorder cannot end the one recording; "" from older JS: the one
//   recording); "stop" resolves {path, size} once the file is finished. One recording at a time (a second start:
//   NotReadableError); what comes while one finishes (`stop(); start()` in one tick: the delegate reports the stop
//   later) waits for audioRecorderDidFinishRecording. The session is play-and-record while recording (NNMedia.recording: playback leaves it alone), then
//   NNMedia's again. An interruption (a call, Siri) while recording: __nnWebEvent("mic", {error}); the page's recorder
//   then stops and gets what was recorded.

import AVFoundation
import Foundation
import JavaScriptCore

final class NNRecorder: NSObject, AVAudioRecorderDelegate {
    private weak var host: NNWebHost?
    private var recorder: AVAudioRecorder?
    private var finished: ((String) -> Void)? // set from stop() until the delegate reports the file finished
    private var owner = "" // the recording's start callback id
    private var waiting: [() -> Void] = [] // calls that came while the last recording finished
    private static var key = 0
    private static let usageText = Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") as? String

    /// Adds `mic` to the context's `__nnWeb` (NNWebPlatformIOS.install).
    static func install(host: NNWebHost, context: JSContext) {
        let rec = NNRecorder()
        rec.host = host
        objc_setAssociatedObject(context, &key, rec, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ [weak rec] (op: String, arg: String, callback: Int) -> String in
            if op == "state" { return state() }
            DispatchQueue.main.async {
                rec?.run(op, arg, callback) { error, value in
                    if callback != 0 { rec?.host?.call("__nnWebResolve", [callback, error ?? NSNull(), value]) }
                }
            }
            return ""
        } as @convention(block) (String, String, Int) -> String, forKeyedSubscript: "mic" as NSString)
        let owner = ObjectIdentifier(rec)
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ (op: String, n: Int) -> JSValue in
            NNAudioCapture.call(op, n, owner: owner, in: JSContext.current()!)
        } as @convention(block) (String, Int) -> JSValue, forKeyedSubscript: "audio" as NSString)
    }

    static func state() -> String {
        guard usageText != nil else { return "denied" }
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return "granted"
        case .undetermined: return "prompt"
        default: return "denied"
        }
    }

    private func run(_ op: String, _ arg: String, _ id: Int, _ done: @escaping (String?, String) -> Void) {
        if finished != nil, op != "ask" { waiting.append { [weak self] in self?.run(op, arg, id, done) }; return }
        let mine = recorder != nil && (arg.isEmpty || arg == owner)
        switch op {
        case "ask":
            guard Self.usageText != nil else {
                NSLog("next-native: getUserMedia({audio}) needs \"permissions\": {\"microphone\": \"<why the app records>\"} in next-native.config.json (no NSMicrophoneUsageDescription: NotAllowedError)")
                return done(nil, "denied")
            }
            AVAudioApplication.requestRecordPermission { ok in DispatchQueue.main.async { done(nil, ok ? "granted" : "denied") } }
        case "start":
            guard Self.state() == "granted" else { return done("NotAllowedError", "Permission denied") }
            guard recorder == nil else { return done("NotReadableError", "next-native records one clip at a time") }
            do {
                try Self.beginSession()
                let r = try AVAudioRecorder(url: Self.clipURL(), settings: Self.settings(bitsPerSecond: arg))
                r.delegate = self
                guard r.record() else { throw CocoaError(.fileWriteUnknown) }
                recorder = r
                owner = String(id)
                Self.active = self
                Self.observeInterruptions
                done(nil, "")
            } catch {
                NSLog("next-native: MediaRecorder could not start the microphone: \(error)")
                Self.endSession()
                done("NotReadableError", "Could not start audio source")
            }
        case "pause": if mine { recorder?.pause() }
        case "resume": if mine { recorder?.record() }
        case "stop":
            guard mine, let r = recorder else { return done(nil, "") }
            finished = { done(nil, $0) }
            r.stop() // → audioRecorderDidFinishRecording
        default: break
        }
    }

    /// AAC 44.1 kHz mono at the page's rate, clamped to what AVAudioRecorder takes for it (prepareToRecord fails
    /// below 32,000 and above 256,000: its scripts/bps.swift).
    static func settings(bitsPerSecond: String) -> [String: Any] {
        [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100, AVNumberOfChannelsKey: 1,
         AVEncoderBitRateKey: min(max(Int(bitsPerSecond) ?? 128000, 32000), 256000)]
    }

    /// A new clip's file in Caches/nn-rec.
    static func clipURL() -> URL { NNBlobURLs.recordings.appendingPathComponent("rec-\(UUID().uuidString).m4a") }

    /// The JS runtime went while recording (a reload, an update): the recording ends with it (Android: NNWebBridge.dispose).
    deinit {
        let me = ObjectIdentifier(self)
        DispatchQueue.main.async { NNAudioCapture.close(owner: me) } // (its capture too)
        guard let r = recorder else { return }
        r.delegate = nil
        DispatchQueue.main.async {
            r.stop()
            Self.endSession()
        }
    }

    private static var sessionUsers = 0 // the recording and the capture (NNAudioCapture)
    /// Play-and-record while the page records or meters (NNMedia.recording: playback leaves the session alone). Main thread.
    static func beginSession() throws {
        let session = AVAudioSession.sharedInstance()
        NNMedia.recording = true
        sessionUsers += 1
        do {
            // (unchanged while the other user runs: a category change stops a running AVAudioEngine)
            if session.category != .playAndRecord || !session.categoryOptions.contains(.defaultToSpeaker) {
                try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            }
            try session.setActive(true)
        } catch { endSession(); throw error }
    }
    /// The last user done: the session is NNMedia's again.
    static func endSession() {
        sessionUsers = max(0, sessionUsers - 1)
        guard sessionUsers == 0 else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        NNMedia.recording = false
    }

    // (AVFoundation does not say on which thread it calls its delegate: this state and JS are main's)
    func audioRecorderDidFinishRecording(_ r: AVAudioRecorder, successfully ok: Bool) { NNBridgeThread.onMain { self.finishedRecording(r, ok) } }

    private func finishedRecording(_ r: AVAudioRecorder, _ ok: Bool) {
        recorder = nil
        Self.endSession()
        let size = (try? FileManager.default.attributesOfItem(atPath: r.url.path)[.size] as? Int) ?? 0
        finished?(NNWebHost.json(ok && size > 0 ? ["path": r.url.path, "size": size] as [String: Any] : ["path": "", "size": 0]))
        finished = nil
        let next = waiting
        waiting = []
        next.forEach { $0() }
    }

    func audioRecorderEncodeErrorDidOccur(_ r: AVAudioRecorder, error: Error?) {
        let text = "The recording failed: \(error?.localizedDescription ?? "encoder error")"
        NNBridgeThread.onMain { self.host?.call("__nnWebEvent", ["mic", NNWebHost.json(["error": text])]) }
    }

    private static weak var active: NNRecorder? // the one recording
    private static let observeInterruptions: Void = {
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { n in
            guard (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue,
                  let rec = active, rec.recorder != nil else { return }
            rec.host?.call("__nnWebEvent", ["mic", NNWebHost.json(["error": "The recording was interrupted"])])
        }
    }()
}

/// The microphone's samples for web-audio.js' analysers (`__nnWeb.audio(op, n)`): AVAudioEngine's input tap, mono float,
/// into a ring of the latest 32,768 samples (AnalyserNode's largest fftSize), which get…Data reads synchronously.
/// "rate" → the capture's sample rate; "open" / "close" (main thread; microphone permission granted: getUserMedia's);
/// "read" n → Uint8Array: frames captured so far (float64) + the latest n samples (float32, little-endian). The session
/// is shared with the recorder (NNRecorder.beginSession: both may run). An engine stopped by a configuration change (a
/// route change, the recorder starting) starts again. Test builds: NNTestTone (`-NNTestAudio tone:440,ramp:2,repeat`;
/// `-NNTestMicTone YES` = a 1 kHz tone ramping 0 → 0.8 over 3 s, then held:) instead
/// of the microphone (a simulator records silence).
final class NNAudioCapture {
    private static let size = 32768
    private static let lock = NSLock()
    private static var ring = [Float](repeating: 0, count: size)
    private static var frames = 0 // samples written so far (lock)
    private static var engine: AVAudioEngine?
    private static var observer: NSObjectProtocol?
    private static var toneTimer: DispatchSourceTimer?
    private static var rate = 0.0
    #if DEBUG || NN_TEST_HOOKS
    static let tone = NNTestTone.parse(UserDefaults.standard.string(forKey: "NNTestAudio")
        ?? ProcessInfo.processInfo.environment["NN_TEST_AUDIO"]
        ?? (UserDefaults.standard.bool(forKey: "NNTestMicTone") ? "tone:1000,ramp:3" : nil))
    #else
    static let tone: NNTestTone? = nil
    #endif

    private static var owner: ObjectIdentifier? // the JS runtime's NNRecorder that opened it

    static func call(_ op: String, _ n: Int, owner: ObjectIdentifier, in ctx: JSContext) -> JSValue {
        switch op {
        case "rate": return JSValue(double: tone != nil ? 48000 : (rate > 0 ? rate : AVAudioSession.sharedInstance().sampleRate), in: ctx)
        case "read": return read(max(0, min(n, size)), in: ctx)
        case "open": DispatchQueue.main.async { open(owner: owner) }
        case "close": DispatchQueue.main.async { close(owner: owner) }
        default: break
        }
        return JSValue(undefinedIn: ctx)
    }

    private static func write(_ p: UnsafePointer<Float>, _ count: Int) {
        lock.lock(); defer { lock.unlock() }
        for i in 0..<count { ring[(frames + i) % size] = p[i] }
        frames += count
    }

    private static func read(_ n: Int, in ctx: JSContext) -> JSValue {
        var data = Data(count: 8 + 4 * n)
        lock.lock()
        let total = frames
        data.withUnsafeMutableBytes { (b: UnsafeMutableRawBufferPointer) in
            b.storeBytes(of: Double(total).bitPattern.littleEndian, toByteOffset: 0, as: UInt64.self)
            for i in 0..<n where total - n + i >= 0 {
                b.storeBytes(of: ring[(total - n + i) % size].bitPattern.littleEndian, toByteOffset: 8 + 4 * i, as: UInt32.self)
            }
        }
        lock.unlock()
        return NNJSBytes.uint8Array(data, in: ctx)
    }

    /// (the latest opener owns a running capture: a replaced runtime's deinit, after its successor opened, closes nothing
    /// of the new one's; Android: posts in order, the old close before the new open)
    private static func open(owner: ObjectIdentifier) {
        self.owner = owner
        guard engine == nil, toneTimer == nil else { return }
        lock.lock(); frames = 0; ring = [Float](repeating: 0, count: size); lock.unlock()
        if let g = tone { startTone(g); return }
        guard NNRecorder.state() == "granted" else { return }
        do { try NNRecorder.beginSession() } catch {
            NSLog("next-native: AudioContext could not open the microphone: \(error)")
            return
        }
        let e = AVAudioEngine()
        engine = e
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: e, queue: .main) { _ in
            if engine === e, !e.isRunning { startEngine(e) }
        }
        startEngine(e)
    }

    private static func startEngine(_ e: AVAudioEngine) {
        let input = e.inputNode
        let format = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { return NSLog("next-native: AudioContext: no microphone input") }
        rate = format.sampleRate
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            if let ch = buffer.floatChannelData { write(ch[0], Int(buffer.frameLength)) }
        }
        do { try e.start() } catch { NSLog("next-native: AudioContext could not start the microphone: \(error)") }
    }

    /// (the runtime that opened it: a reloaded runtime's old one closes nothing of the new one's)
    static func close(owner: ObjectIdentifier) {
        guard owner == self.owner else { return }
        self.owner = nil
        if let t = toneTimer { t.cancel(); toneTimer = nil; return }
        guard let e = engine else { return }
        engine = nil
        if let o = observer { NotificationCenter.default.removeObserver(o); observer = nil }
        e.inputNode.removeTap(onBus: 0)
        e.stop()
        NNRecorder.endSession()
    }

    /// Test builds: the tone, 960 samples every 20 ms (by the clock: a late timer writes what it missed).
    private static func startTone(_ g: NNTestTone) {
        let t = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
        let start = ProcessInfo.processInfo.systemUptime
        var written = 0
        t.schedule(deadline: .now(), repeating: .milliseconds(20))
        t.setEventHandler {
            let due = Int((ProcessInfo.processInfo.systemUptime - start) * 48000)
            guard due > written else { return }
            let chunk = (written..<due).map { g.sample($0, rate: 48000) }
            chunk.withUnsafeBufferPointer { write($0.baseAddress!, $0.count) }
            written = due
        }
        toneTimer = t
        t.resume()
    }
}

/// The level meter's test input (NNAudioCapture; DEBUG / NN_TEST_HOOKS builds), the twin of Android's model/NNTestTone.kt.
/// `tone[:<Hz>][,ramp[:<s>]][,repeat]` from the `NNTestAudio` default (a launch argument `-NNTestAudio …`, or
/// `defaults write <bundle id> NNTestAudio …` for launches without arguments) or the environment's NN_TEST_AUDIO
/// (`SIMCTL_CHILD_NN_TEST_AUDIO`): a sine (default 1 kHz) at amplitude 0.8; `ramp` raises it from 0 over <s> seconds
/// (default 3), then holds; `repeat` starts the ramp again every <s> seconds (a rising, dropping level: a waveform's
/// bars move). Numbers are plain decimals (ASCII digits, optionally `.` and digits: no sign, exponent, hex or suffix);
/// spaces around the spec and its comma-separated parts are ignored, no other character (a tab, a newline). Anything
/// else: nil (the microphone). Android parses with the same rules.
struct NNTestTone {
    let hz: Double, ramp: Double, repeats: Bool

    func sample(_ n: Int, rate: Int) -> Float {
        let t = Double(n) / Double(rate)
        let level = ramp <= 0 ? 1 : repeats ? t.truncatingRemainder(dividingBy: ramp) / ramp : min(1, t / ramp)
        return Float(0.8 * level * sin(2 * Double.pi * hz * t))
    }

    static func parse(_ spec: String?) -> NNTestTone? {
        let spaces = CharacterSet(charactersIn: " ")
        guard let parts = spec?.trimmingCharacters(in: spaces).split(separator: ",", omittingEmptySubsequences: false)
            .map({ $0.trimmingCharacters(in: spaces) }) else { return nil }
        let head = parts[0].split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard head[0] == "tone", head.count <= 2 else { return nil }
        var hz = 1000.0
        if head.count == 2 { guard let v = number(head[1]), v > 0, v < 24000 else { return nil }; hz = v }
        var ramp = 0.0, repeats = false
        for p in parts.dropFirst() {
            let kv = p.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            if kv[0] == "ramp", kv.count == 1 { ramp = 3 }
            else if kv[0] == "ramp", kv.count == 2, let v = number(kv[1]), v > 0, v.isFinite { ramp = v }
            else if p == "repeat" { repeats = true }
            else { return nil }
        }
        return NNTestTone(hz: hz, ramp: ramp, repeats: repeats && ramp > 0)
    }

    private static func number(_ s: String) -> Double? {
        let d = s.utf8.split(separator: UInt8(ascii: "."), omittingEmptySubsequences: false)
        guard d.count <= 2, d.allSatisfy({ !$0.isEmpty && $0.allSatisfy { $0 >= 48 && $0 <= 57 } }) else { return nil }
        return Double(s)
    }
}

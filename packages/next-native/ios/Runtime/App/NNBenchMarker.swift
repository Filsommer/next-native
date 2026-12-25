// NNBenchMarker.swift
//
// Shared launch-timing probe for the next-native benchmarks. The SAME file is meant to be
// dropped into both the Expo baseline and the next-native iOS host so
// "time to content" numbers are directly comparable.
//
// Self-contained: Foundation + os only (no Expo / React Native imports).
//
// What it measures: wall-clock milliseconds from the moment the kernel created this process
// (sysctl KERN_PROC_PID -> kp_proc.p_starttime, i.e. before dyld loads any framework and before
// main()) until markContentReady() is called. Call it exactly when the first screen's real
// content has been laid out and is about to be presented (one frame later).
//
// Output:
//   - <app data container>/Documents/nn-bench.json
//       {"contentReadyEpochMs":..., "label":"home", "pid":..., "processStartEpochMs":...,
//        "processStartToContentMs": 123.4}
//   - os_log line (subsystem dev.nextnative.bench, category launch):
//       "NNBench processStartToContentMs=123.4 label=home"
//   - memory and CPU, measured inside the app so phones report them too (host `footprint` cannot see a phone):
//       "footprintAtContentMB", "cpuMsAtContent" at the mark, with the device's "thermalState", "lowPowerMode" and
//       "prewarmed" (iOS started the process ahead of the launch); 2 s later (merged into the same file)
//       "footprintAfter2sMB", "peakFootprintMB", "cpuMsAfter2s". Footprint is phys_footprint, what Xcode's memory
//       gauge and `footprint` report; the peak is the kernel's lifetime peak of it; CPU is user + system time of all
//       threads (getrusage).
//   - with the launch argument `-NNSampler YES` (bench harness only): Documents/nn-samples.tsv, one line every
//       100 ms ("s <epochMs> <footprintMB> <peakMB> <cpuMs> <frames> <hitches> <hitchMs>") plus one per mark
//       ("m <epochMs> <name> <ms>"). Frames come from a 60 Hz display link on the main thread: a tick later than one
//       interval and a half is a hitch, and the time beyond the interval is its hitch time (main-thread stalls, the
//       app's side of Instruments' hitches; the simulator has no Animation Hitches instrument). A gesture recognizer
//       on each key window that only observes adds "m <epochMs> touch -" at every touch-up (UITouch's time), so a
//       harness times each step from the touch to the screen's mark in the same way in every app.
//
//   - warm launches (the app brought back from the background), from the first mark on: "resumes" in nn-bench.json,
//       one entry per return: "toFrameMs" from UIApplication.willEnterForegroundNotification to the next display-link
//       frame on the main thread (what the app's own work on returning delays), "cpuMs2s" the CPU time it used in the
//       2 s after it (refreshes, revalidation), "footprintMB" then.
//
// Idempotent per process: only the first call is recorded; later calls return the first value.

import Foundation
import QuartzCore
import UIKit
import UIKit.UIGestureRecognizerSubclass
import os

public enum NNBenchMarker {
  public static let fileName = "nn-bench.json"

  private static let logger = Logger(subsystem: "dev.nextnative.bench", category: "launch")
  private static let lock = NSLock()
  nonisolated(unsafe) private static var recordedMs: Double?

  /// Wall-clock start time the kernel recorded for this process (fork/exec, pre-dyld).
  public static func processStartDate() -> Date? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    let rc = mib.withUnsafeMutableBufferPointer { buf in
      sysctl(buf.baseAddress, u_int(buf.count), &info, &size, nil, 0)
    }
    guard rc == 0, size > 0 else { return nil }
    let tv = info.kp_proc.p_starttime
    return Date(timeIntervalSince1970: TimeInterval(tv.tv_sec) + TimeInterval(tv.tv_usec) / 1_000_000)
  }

  /// Milliseconds since process start (does not record anything).
  public static func msSinceProcessStart() -> Double {
    guard let start = processStartDate() else { return -1 }
    return Date().timeIntervalSince(start) * 1000
  }

  /// Record "first content ready". Thread-safe; first call wins.
  @discardableResult
  public static func markContentReady(label: String = "home") -> Double {
    let now = Date()
    lock.lock()
    defer { lock.unlock() }
    if let recordedMs { return recordedMs }
    guard let start = processStartDate() else { return -1 }

    let ms = (now.timeIntervalSince(start) * 1000 * 10).rounded() / 10  // 0.1 ms precision
    recordedMs = ms

    let use = usage()
    let payload: [String: Any] = [
      // NSDecimalNumber so the JSON prints "123.4", not "123.40000000000001"
      "processStartToContentMs": NSDecimalNumber(string: String(format: "%.1f", ms)),
      "processStartEpochMs": (start.timeIntervalSince1970 * 1000).rounded(),
      "contentReadyEpochMs": (now.timeIntervalSince1970 * 1000).rounded(),
      "pid": Int(getpid()),
      "label": label,
      "footprintAtContentMB": decimal(use.footprintMB),
      "cpuMsAtContent": decimal(use.cpuMs),
      // the device's state, for launches that differ between sessions (0 nominal … 3 critical)
      "thermalState": ProcessInfo.processInfo.thermalState.rawValue,
      "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
      "prewarmed": ProcessInfo.processInfo.environment["ActivePrewarm"] == "1",
    ]
    if let url = fileURL, let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) {
      try? data.write(to: url, options: .atomic)
    }
    logger.log("NNBench processStartToContentMs=\(ms, privacy: .public) label=\(label, privacy: .public)")
    sample(mark: "content", ms: ms)
    DispatchQueue.main.async { ResumeMonitor.shared.start() }
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 2) {
      let later = usage()
      merge(["footprintAfter2sMB": decimal(later.footprintMB), "peakFootprintMB": decimal(later.peakFootprintMB),
             "cpuMsAfter2s": decimal(later.cpuMs)])
    }
    return ms
  }

  // MARK: Memory and CPU

  public struct Usage {
    public let footprintMB: Double
    public let peakFootprintMB: Double
    public let cpuMs: Double
  }

  /// phys_footprint now and its lifetime peak (TASK_VM_INFO), and the CPU time of all threads so far.
  public static func usage() -> Usage {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    var ru = rusage()
    getrusage(RUSAGE_SELF, &ru)
    let cpuMs = Double(ru.ru_utime.tv_sec + ru.ru_stime.tv_sec) * 1000 + Double(ru.ru_utime.tv_usec + ru.ru_stime.tv_usec) / 1000
    guard kr == KERN_SUCCESS else { return Usage(footprintMB: -1, peakFootprintMB: -1, cpuMs: cpuMs) }
    return Usage(footprintMB: Double(info.phys_footprint) / 1_048_576,
                 peakFootprintMB: Double(info.ledger_phys_footprint_peak) / 1_048_576, cpuMs: cpuMs)
  }

  // MARK: Sampler (`-NNSampler YES`)

  private static let samplerQueue = DispatchQueue(label: "dev.nextnative.bench.sampler", qos: .utility)
  nonisolated(unsafe) private static var samples: FileHandle?
  nonisolated(unsafe) private static var timer: DispatchSourceTimer?

  /// Starts the 100 ms sampler when the app was launched with `-NNSampler YES`. Call it early (app start).
  public static func startSamplerIfRequested() {
    guard UserDefaults.standard.bool(forKey: "NNSampler") else { return }
    samplerQueue.async {
      guard timer == nil, let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
      let url = dir.appendingPathComponent("nn-samples.tsv")
      FileManager.default.createFile(atPath: url.path, contents: Data("# pid \(getpid())\n".utf8))
      samples = try? FileHandle(forWritingTo: url)
      samples?.seekToEndOfFile()
      let t = DispatchSource.makeTimerSource(queue: samplerQueue)
      t.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(5))
      t.setEventHandler { append(nil, nil) }
      t.resume()
      timer = t
    }
    DispatchQueue.main.async {
      let link = CADisplayLink(target: FrameMonitor.shared, selector: #selector(FrameMonitor.tick(_:)))
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
      link.add(to: .main, forMode: .common)
      let observe = { (window: UIWindow) in
        if !(window.gestureRecognizers ?? []).contains(where: { $0 is TouchObserver }) {
          window.addGestureRecognizer(TouchObserver(target: nil, action: nil))
        }
      }
      NotificationCenter.default.addObserver(forName: UIWindow.didBecomeKeyNotification, object: nil, queue: .main) { note in
        (note.object as? UIWindow).map(observe)
      }
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).filter(\.isKeyWindow).forEach(observe)
    }
  }

  /// Records touch-ups and never recognizes: it neither delays nor cancels the touches of the views and gestures.
  private final class TouchObserver: UIGestureRecognizer {
    override init(target: Any?, action: Selector?) {
      super.init(target: target, action: action)
      cancelsTouchesInView = false
      delaysTouchesBegan = false
      delaysTouchesEnded = false
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
      if let touch = touches.first {
        sample(mark: "touch", ms: nil, at: Date(timeIntervalSinceNow: touch.timestamp - ProcessInfo.processInfo.systemUptime))
      }
      state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
  }

  private final class FrameMonitor: NSObject {
    nonisolated(unsafe) static let shared = FrameMonitor()
    let lock = NSLock()
    private var last: CFTimeInterval = 0
    private(set) var frames = 0, hitches = 0, hitchMs = 0.0

    @objc func tick(_ link: CADisplayLink) {
      let interval = link.targetTimestamp - link.timestamp
      defer { last = link.timestamp }
      guard last > 0, interval > 0 else { return }
      let late = link.timestamp - last - interval
      lock.lock()
      frames += 1
      if late > interval / 2 { hitches += 1; hitchMs += late * 1000 }
      lock.unlock()
    }

    var totals: (Int, Int, Double) { lock.lock(); defer { lock.unlock() }; return (frames, hitches, hitchMs) }
  }

  /// Warm launches: willEnterForeground → the next main-thread display-link frame, and the CPU of the 2 s after it.
  private final class ResumeMonitor: NSObject {
    nonisolated(unsafe) static let shared = ResumeMonitor()
    private var started = false, t0: CFTimeInterval = 0, cpu0 = 0.0, link: CADisplayLink?

    func start() {
      guard !started else { return }
      started = true
      NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] _ in
        self?.entering()
      }
    }

    private func entering() {
      t0 = CACurrentMediaTime(); cpu0 = usage().cpuMs
      link?.invalidate()
      let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
      l.add(to: .main, forMode: .common)
      link = l
    }

    @objc func tick(_ l: CADisplayLink) {
      l.invalidate(); link = nil
      let ms = (CACurrentMediaTime() - t0) * 1000, cpu0 = self.cpu0
      sample(mark: "resume", ms: ms)
      DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 2) {
        let u = usage()
        appendResume(["toFrameMs": decimal(ms), "cpuMs2s": decimal(u.cpuMs - cpu0), "footprintMB": decimal(u.footprintMB)])
      }
    }
  }

  private static func appendResume(_ entry: [String: Any]) {
    lock.lock()
    let url = fileURL
    let json = url.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
    lock.unlock()
    merge(["resumes": ((json?["resumes"] as? [Any]) ?? []) + [entry]])
  }

  /// A mark in the sampler's file (no-op without the sampler): its name and, if any, its duration.
  public static func sample(mark: String, ms: Double?, at time: Date = Date()) {
    samplerQueue.async { append((mark, ms), time) }
  }

  private static func append(_ mark: (String, Double?)?, _ at: Date?) {
    guard let samples else { return }
    let epoch = String(format: "%.1f", (at ?? Date()).timeIntervalSince1970 * 1000)
    let line: String
    if let (name, ms) = mark {
      line = "m \(epoch) \(name) \(ms.map { String(format: "%.1f", $0) } ?? "-")\n"
    } else {
      let u = usage(), (frames, hitches, hitchMs) = FrameMonitor.shared.totals
      line = "s \(epoch) \(String(format: "%.2f %.2f %.1f %d %d %.1f", u.footprintMB, u.peakFootprintMB, u.cpuMs, frames, hitches, hitchMs))\n"
    }
    samples.write(Data(line.utf8))
  }

  // MARK: File

  private static var fileURL: URL? {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?.appendingPathComponent(fileName)
  }

  /// Adds keys to the file, keeping what other writers (per-screen marks) put there.
  static func merge(_ keys: [String: Any]) {
    lock.lock()
    defer { lock.unlock() }
    guard let url = fileURL else { return }
    var json = (try? Data(contentsOf: url)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
    for (k, v) in json { if let n = v as? NSNumber, CFNumberIsFloatType(n), n.doubleValue != n.doubleValue.rounded() {
      json[k] = decimal(n.doubleValue)
    } }
    json.merge(keys) { $1 }
    if let data = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]) { try? data.write(to: url, options: .atomic) }
  }

  private static func decimal(_ v: Double) -> NSDecimalNumber { NSDecimalNumber(string: String(format: "%.1f", v)) }
}

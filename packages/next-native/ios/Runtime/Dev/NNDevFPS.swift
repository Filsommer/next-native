#if DEBUG
import UIKit

/// Count intervals between native UI callbacks. A late callback includes the entire stall.
/// Start each sample at the previous end so there is no gap between samples.
struct NNDevFrameSample {
    private var start: CFTimeInterval?
    private var intervals = 0
    private var previous: CFTimeInterval?
    private(set) var longestGap: CFTimeInterval = 0

    mutating func record(_ time: CFTimeInterval) -> Int? {
        if let previous { longestGap = max(longestGap, time - previous) }
        previous = time
        guard let start else { start = time; return nil }
        intervals += 1
        let elapsed = time - start
        guard elapsed >= 0.5 else { return nil }
        let fps = Int((Double(intervals) / elapsed).rounded())
        self.start = time
        intervals = 0
        return fps
    }
}

/// Count the current screen's mounted views, including native controls' subviews.
/// The dev overlay lives outside this subtree. Never materialize offscreen rows.
struct NNDevResources: Equatable {
    let memoryMiB: Int?
    let nativeViews: Int?
    let built: Int?
    let total: Int?

    @MainActor init(root: UIView?, lists: [NNVirtualList]) {
        let footprint = NNBenchMarker.usage().footprintMB
        memoryMiB = footprint > 0 ? Int(footprint.rounded()) : nil
        nativeViews = root.map { root in
            var stack = [root], count = 0
            while let view = stack.popLast() {
                count += 1
                stack.append(contentsOf: view.subviews)
            }
            return count
        }
        built = lists.isEmpty ? nil : lists.reduce(0) { $0 + $1.rowCounts.built }
        total = lists.isEmpty ? nil : lists.reduce(0) { $0 + $1.rowCounts.total }
    }

    var rows: String? {
        guard let built, let total else { return nil }
        return "\(built)/\(total)"
    }
}

/// Replaces the mark inside the existing dev button. Never asks the display for a boost.
@MainActor
final class NNDevFPS: UIView {
    // Four 44 pt columns, 68 pt for the row fraction, and 10 pt inside each end cap.
    static let preferredWidth: CGFloat = 264
    private let columns = ["UI FPS", "JS ms", "RAM MiB", "Views", "Rows"].map { title in
        let label = UILabel()
        label.text = title
        return (number: UILabel(), unit: label)
    }
    private var link: CADisplayLink?
    private var probeTimer: DispatchSourceTimer?
    private var sample = NNDevFrameSample()
    var screen: (() -> NNScreenController?)?
    private var nextRead: CFTimeInterval = 0
    private(set) var resources: NNDevResources?
    private(set) var value: Int?
    private(set) var maxGapMs = 0
    private var pendingDelay: Int?
    private(set) var jsDelayMs: Int?
    private(set) var maxDelayMs: Int?
    func clearPeak() { maxGapMs = 0; maxDelayMs = nil }
    var enabled = false { didSet { update() } }
    var onChange: ((String?) -> Void)?

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
        isHidden = true
        for (number, unit) in columns {
            number.font = .monospacedDigitSystemFont(ofSize: 15, weight: .bold)
            number.text = "–"
            unit.font = .systemFont(ofSize: 9, weight: .semibold)
            for label in [number, unit] {
                label.textAlignment = .center
                label.adjustsFontSizeToFitWidth = true
                label.minimumScaleFactor = 0.5
                addSubview(label)
            }
        }
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func tintColorDidChange() {
        super.tintColorDidChange()
        for (number, unit) in columns { number.textColor = tintColor; unit.textColor = tintColor }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let scale = bounds.width / Self.preferredWidth
        for (i, column) in columns.enumerated() {
            let x = CGFloat(10 + i * 44) * scale
            let w = (i == columns.count - 1 ? 68 : 44) * scale
            column.number.frame = CGRect(x: x, y: bounds.midY - 15, width: w, height: 18).insetBy(dx: 2 * scale, dy: 0)
            column.unit.frame = CGRect(x: x, y: bounds.midY + 2, width: w, height: 11)
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        let center = NotificationCenter.default
        center.removeObserver(self)
        if let scene = window?.windowScene {
            center.addObserver(self, selector: #selector(stop), name: UIScene.willDeactivateNotification, object: scene)
            center.addObserver(self, selector: #selector(update), name: UIScene.didActivateNotification, object: scene)
        }
        update()
    }

    @objc private func update() {
        isHidden = !enabled
        guard enabled, let window, (window.windowScene?.activationState ?? .foregroundActive) == .foregroundActive else {
            stop()
            return
        }
        guard link == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        let maximum = Float(window.screen.maximumFramesPerSecond)
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 10, maximum: maximum)
        link.add(to: .main, forMode: .common)
        self.link = link
        probe(link)
    }

    // Follow the same main-queue → event-loop path as a JS timer. One call in flight.
    // A non-strict timer can still be coalesced by ~10 ms despite 1 ms leeway.
    // Request strict scheduling only while the debug meter is visible.
    private func probe(_ session: CADisplayLink) {
        probeTimer?.cancel()
        let due = NNJSEngine.now() + 100
        let t = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
        t.schedule(deadline: .now() + .milliseconds(100), leeway: .milliseconds(1))
        t.setEventHandler { [weak self, weak session] in
            guard let session, self?.link === session else { return }
            self?.probeTimer?.cancel()
            self?.probeTimer = nil
            NNEventLoop.afterEvent { [weak self] in
                guard let self, self.link === session else { return }
                if NNIslandsRuntime.shared.engine?.query("__nnDevPing", [], as: .bool) == true {
                    let ms = max(0, Int((NNJSEngine.now() - due).rounded()))
                    self.pendingDelay = max(self.pendingDelay ?? 0, ms)
                    self.maxDelayMs = max(self.maxDelayMs ?? 0, ms)
                }
                self.probe(session)
            }
        }
        probeTimer = t
        t.resume()
    }

    @objc private func stop() {
        probeTimer?.cancel()
        probeTimer = nil
        link?.invalidate()
        link = nil
        sample = NNDevFrameSample()
        pendingDelay = nil
        nextRead = 0
        show(nil, resources: nil)
    }

    @objc private func tick(_ link: CADisplayLink) { recordFrame(at: link.timestamp) }

    func recordFrame(at time: CFTimeInterval) {
        let fps = sample.record(time)
        maxGapMs = max(maxGapMs, Int((sample.longestGap * 1000).rounded()))
        guard let fps else { return }
        var reading = resources
        if time >= nextRead {
            nextRead = time + 1
            let current = screen?()
            reading = NNDevResources(root: current?.viewIfLoaded, lists: current?.document.virtual.lists ?? [])
        }
        show(fps, resources: reading)
    }

    private func show(_ fps: Int?, resources reading: NNDevResources?) {
        let ms = pendingDelay
        pendingDelay = nil
        guard value != fps || jsDelayMs != ms || resources != reading else { return }
        value = fps
        jsDelayMs = ms
        resources = reading
        let values = [fps, ms, reading?.memoryMiB, reading?.nativeViews].map { $0.map(String.init) } + [reading?.rows]
        for (column, text) in zip(columns, values) { column.number.text = text ?? "–" }
        onChange?(fps.map { rate in
            var text = "\(rate) frames per second"
            if let ms { text += ", JS delay \(ms) milliseconds" }
            if let memory = reading?.memoryMiB { text += ", \(memory) mebibytes" }
            if let views = reading?.nativeViews { text += ", \(views) native views" }
            if let built = reading?.built, let total = reading?.total { text += ", \(built) of \(total) rows built" }
            return text
        })
    }
}
#endif

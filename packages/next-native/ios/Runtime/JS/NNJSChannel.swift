#if NN_EXPERIMENTAL_JS_WORKER
// One serial queue for a single JS context. Compiled only in worker test builds.
// The main thread owns UIKit, the worker owns JavaScriptCore. A caller can
// wait for a reply or capacity. It services requests from the other side
// without running unrelated UI events or taking another queued JS task.
import Foundation

final class NNJSChannel: @unchecked Sendable {
    private final class Owner {
        weak var channel: NNJSChannel?
        init(_ channel: NNJSChannel) { self.channel = channel }
    }

    private static let key = DispatchSpecificKey<Owner>()
    static var current: NNJSChannel? { DispatchQueue.getSpecific(key: key)?.channel }

    private final class Reply<T> {
        var complete = false
        var value: T?
    }

    private typealias Job = () -> Void
    typealias MainScope = (_ work: () -> Void) -> Void
    private let worker = DispatchQueue(label: "next-native script", qos: .userInitiated)
    private let lock = NSCondition()
    private let capacity: Int
    // Bound the entire FIFO and the number of ordinary jobs. Only posted
    // motion may use the reserve. A completion releases its own credit.
    private let motionReserve: Int
    private var pendingMotion = 0
    private var charged: Int { outstanding - min(pendingMotion, motionReserve) }
    private var stopped = false
    private var outstanding = 0

    // Group only consecutive scroll layout hints. Any callback between two
    // hints can read the last measurement. The first check closes its group
    // before measuring so hints arriving during that read form a new group.
    // The channel lock protects the group and its count.
    enum LayoutEvent { case ordinary, scroll }
    private final class LayoutGroup { var count = 0 }
    private var layouts: LayoutGroup?
    private var toMain: [Job] = []
    private var toNestedJS: [Job] = []
    private var mainWaits = 0
    private var wakeScheduled = false
    private var serving = 0 // Main only. A host call is waiting for this code to return.
    private var writes: [Job] = [] // JS only.
    private var mainScope: MainScope? // JS only. The closure runs on main.
    private let batch: (() -> Void) -> Void

    init(capacity: Int = 64, motionReserve: Int = 0, batch: @escaping (() -> Void) -> Void = { $0() }) {
        precondition(capacity > 0 && motionReserve >= 0 && motionReserve < Int.max - capacity)
        self.motionReserve = motionReserve
        self.capacity = capacity
        self.batch = batch
        worker.setSpecific(key: Self.key, value: Owner(self))
    }

    var isOpen: Bool {
        lock.lock()
        defer { lock.unlock() }
        return !stopped
    }

    // A sender that needs delivery can wait for one slot. Enqueue before
    // servicing UI reads, so a notification sent during that work cannot
    // overtake this one. The extra job stays charged to the blocked sender.
    @discardableResult
    func post(waitForSpace: Bool = false, scope: MainScope? = nil,
              layout: LayoutEvent = .ordinary, motion: Bool = false, _ body: @escaping () -> Void) -> Bool {
        precondition(Thread.isMainThread)
        lock.lock()
        defer { lock.unlock() }
        guard !stopped else { return false }
        let reserved = motion && motionReserve > 0
        let full = charged >= capacity && !(reserved && pendingMotion < motionReserve)
        // Inside a read, the worker cannot finish until this UI callback
        // returns. Keep the nested synchronous path for this case.
        if charged > capacity || (full && (!waitForSpace || serving > 0)) { return false }
        if reserved { pendingMotion += 1 }
        outstanding += 1
        let group = layout == .scroll ? (layouts ?? LayoutGroup()) : nil
        layouts = group
        group?.count += 1
        let position = group?.count
        worker.async { [self] in
            lock.lock()
            if let group, layouts === group { layouts = nil }
            let deliver = !stopped && (group == nil || position == 1 || position == group?.count)
            lock.unlock()
            if deliver { run(scope, body) }
            lock.lock()
            outstanding -= 1
            if reserved { pendingMotion -= 1 }
            if charged == capacity { lock.broadcast() }
            lock.unlock()
        }
        if full { waitOnMain { charged <= capacity } }
        return true
    }

    // The result must be independent of the JS context. In particular a
    // JSValue would still need the VM lock for conversion on the main thread.
    func script<T: Sendable>(scope: MainScope? = nil, _ body: @escaping () -> T) -> T? {
        precondition(Thread.isMainThread)
        return exchange(onMain: false) { [self] in run(scope, body) }
    }

    // A native read can start a nested event. Keep each event's UI work,
    // including the final batch of writes, in its own scope.
    private func run<T>(_ scope: MainScope?, _ body: () -> T) -> T {
        let previous = mainScope
        mainScope = scope
        defer { mainScope = previous }
        let result = body()
        flush()
        return result
    }

    // Only the worker appends records. Finish all earlier writes before a read,
    // including the writes of an event called recursively by native code.
    func write(_ body: @escaping () -> Void) {
        dispatchPrecondition(condition: .onQueue(worker))
        writes.append(body)
    }

    func read<T: Sendable>(_ body: @escaping () -> T) -> T? {
        dispatchPrecondition(condition: .onQueue(worker))
        let pending = writes
        writes = []
        let reply: T?? = exchange(onMain: true) { [self] in
            apply(pending)
            return isOpen ? body() : nil
        }
        return reply ?? nil
    }

    private func flush() {
        guard !writes.isEmpty else { return }
        _ = read {}
    }

    private func apply(_ pending: [Job]) {
        guard !pending.isEmpty else { return }
        batch { [self] in
            for write in pending {
                guard isOpen else { break }
                write()
            }
        }
    }

    // Synchronous work only. The thread that owns a native request can enter
    // JS recursively. An ordinary second event goes to the serial queue.
    private func exchange<T: Sendable>(onMain: Bool, _ body: @escaping () -> T) -> T? {
        let reply = Reply<T>()
        let request: Job = { [self] in
            guard isOpen else { return }
            let value = body()
            lock.lock()
            reply.value = value
            reply.complete = true
            lock.broadcast()
            lock.unlock()
        }
        lock.lock()
        defer { lock.unlock() }
        guard !stopped else { return nil }
        if onMain {
            if let scope = mainScope { toMain.append { scope(request) } }
            else { toMain.append(request) }
            scheduleMainIfNeeded()
        } else {
            // A synchronous call must see the final check submitted before it.
            layouts = nil
            if serving > 0 { toNestedJS.append(request) }
            else { worker.async { request() } }
        }
        lock.broadcast()
        if onMain {
            while !reply.complete && !stopped {
                if toNestedJS.isEmpty {
                    lock.wait()
                } else {
                    let call = toNestedJS.removeFirst()
                    lock.unlock()
                    call()
                    lock.lock()
                }
            }
        } else {
            waitOnMain { reply.complete }
        }
        return stopped ? nil : reply.value
    }

    // Enter and leave with lock held. Service worker reads without
    // spinning the run loop or admitting unrelated events.
    private func waitOnMain(until done: () -> Bool) {
        mainWaits += 1
        while !done() && !stopped {
            if toMain.isEmpty { lock.wait() }
            else { serveOne() }
        }
        mainWaits -= 1
        // The worker can request another read before we regain the lock.
        scheduleMainIfNeeded()
    }

    // Called with lock held. Do not execute unrelated UI work while waiting.
    private func scheduleMainIfNeeded() {
        guard !stopped, !toMain.isEmpty, mainWaits == 0, !wakeScheduled else { return }
        wakeScheduled = true
        let loop = CFRunLoopGetMain()
        CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue) { [weak self] in
            self?.serviceMain()
        }
        CFRunLoopWakeUp(loop)
    }

    private func serviceMain() {
        precondition(Thread.isMainThread)
        lock.lock()
        wakeScheduled = false
        // At most one request per run loop block. Further nested work goes
        // through exchange. The worker waits for this request to complete.
        if !stopped && !toMain.isEmpty { serveOne() }
        lock.unlock()
    }

    // Enter and leave with lock held.
    private func serveOne() {
        let request = toMain.removeFirst()
        serving += 1
        lock.unlock()
        request()
        lock.lock()
        serving -= 1
    }

    // The host and its UI objects must be released on main. Keep the retiring
    // engine here until the serial queue has dropped every reference it owns.
    // Only the main thread touches this property.
    private var retiring: AnyObject?

    func invalidate(keepingAlive owner: AnyObject? = nil) {
        precondition(Thread.isMainThread)
        lock.lock()
        guard !stopped else { lock.unlock(); return }
        stopped = true
        let discarded = (toMain, toNestedJS)
        toMain = []
        toNestedJS = []
        lock.broadcast()
        lock.unlock()
        withExtendedLifetime(discarded) {}
        if let owner {
            retiring = owner
            worker.async { [self] in
                DispatchQueue.main.async { [self] in retiring = nil }
            }
        }
    }
}

// One callback already queued on a busy worker. The UI can supply newer
// CADisplayLink timestamps until the worker takes the sample. No UIKit
// object crosses threads. Create a new slot for each new request.
final class NNQueuedFrame: @unchecked Sendable {
    private let lock = NSLock()
    private var timestamp: Double?

    init(_ initial: Double) {
        precondition(initial.isFinite)
        timestamp = initial
    }

    /// False means the display link can stop sampling this request.
    func update(_ time: Double) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let prior = timestamp else { return false }
        if time.isFinite && time > prior { timestamp = time }
        return true
    }

    /// Take at most once. Invalidation can discard the result by taking it first.
    func take() -> Double? {
        lock.lock()
        defer { lock.unlock() }
        defer { timestamp = nil }
        return timestamp
    }
}
#endif

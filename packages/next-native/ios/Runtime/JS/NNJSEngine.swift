// One JavaScriptCore context running nn/islands.js with the prelude natives of –§5
// (`__nnHost.setTimer/clearTimer/now/log`) and `__nnHost.loadScript(path)`, which evaluates a chunk of a split
// bundle (src/runtime/chunks.js). The owner installs the rest of the bridge before `evaluate`.
// Launch can create and evaluate the context on a background thread. Later calls enter on the main thread.
// In worker test builds the engine can send them to a serial queue after start().

import JavaScriptCore
import os

private extension NNJSArguments {
    // Classification and timing must not convert binary arguments on main.
    var plainValues: [Any]? {
        if case .values(let values) = self { return values }
        #if NN_EXPERIMENTAL_JS_WORKER
        if case .event(let values, _, _) = self { return values }
        #endif
        return nil
    }
}

// Reading even an integer from a JSValue takes the VM lock. Select the one
// conversion a caller needs and do it during the call, before another job
// can enter JavaScript and ask the UI thread for a synchronous layout read.
struct NNJSReply<Value: Sendable>: Sendable {
    fileprivate let decode: @Sendable (JSValue) -> Value?

    private init(_ decode: @escaping @Sendable (JSValue) -> Value?) {
        self.decode = decode
    }
}

extension NNJSReply where Value == Void {
    fileprivate static var discard: Self { Self { _ in () } }
}

extension NNJSReply where Value == Int32 {
    static var int32: Self { Self { $0.toInt32() } }
}

extension NNJSReply where Value == Bool {
    static var bool: Self { Self { $0.toBool() } }
}

extension NNJSReply where Value == String {
    static var string: Self { Self { $0.toString() } }
    static var stringOnly: Self { Self { $0.isString ? $0.toString() : nil } }
}

final class NNJSEngine {
    let context: JSContext
    /// Milliseconds spent creating the context, evaluating the bundle, and preloading client modules (`preload`).
    private(set) var contextMs = 0.0
    private(set) var evalMs = 0.0
    private(set) var preloadMs = 0.0

    private static let logger = Logger(subsystem: "dev.nextnative", category: "js")
    private let log: (Int, String) -> Void
    /// A chunk's file (paths relative to islands.js): the bundle's, or a blob of the deployment the app runs (SPEC §15);
    /// nil for a path the deployment does not list, which is never evaluated.
    private let scripts: (String) -> URL?
    private var timers: [Int: DispatchWorkItem] = [:]
    /// Timers requested while the bundle evaluates in the background fire once the engine is started on main.
    private var deferredTimers: [(id: Int, ms: Double)] = []
    private var started = false
    /// Made off main (the launch thread): main-thread calls before `start` (a native module's or a Server Action's reply
    /// to a call that import-time JS made) wait for it, `heldUntilStart`: entering the context now would block main
    /// until the launch thread's evaluation ends and race this object's state (`threw`, the modal gate's depth).
    private let madeOffMain = !Thread.isMainThread
    private var heldUntilStart: [(name: String, args: NNJSArguments)] = []
    private var alive = true
    private var threw = false

    #if NN_EXPERIMENTAL_JS_WORKER
    // Install once, on main, between JS calls. Never transfer an executing
    // context or drop the channel while a callback can still reach it.
    private(set) var worker: NNJSChannel?
    private var waitForSpace = false
    private var mergeScrollLayout = false
    var postPanMoves = false
    weak var frameClock: NNWebFrames?

    func enableWorker(_ channel: NNJSChannel,
                      waitForSpace: Bool = ProcessInfo.processInfo.arguments.contains("-NNWaitForSlot"),
                      mergeScrollLayout: Bool = ProcessInfo.processInfo.arguments.contains("-NNMergeObserver"),
                      postPanMoves: Bool = ProcessInfo.processInfo.arguments.contains("-NNPostPanMoves")) {
        precondition(Thread.isMainThread && alive && started && worker == nil)
        precondition(!gate.isHeld && JSContext.current() == nil)
        self.waitForSpace = waitForSpace
        self.mergeScrollLayout = mergeScrollLayout
        self.postPanMoves = postPanMoves
        context.setObject(true, forKeyedSubscript: "__nnConcurrentLayout" as NSString)
        worker = channel
    }

    // Only notifications with immutable arguments and no synchronous
    // result can return before the worker runs. By default overflow
    // still uses script(). The shorter wait can delay price updates.
    private static func canPost(_ name: String, _ args: NNJSArguments) -> Bool {
        switch name {
        case "__nnWebSocket", "__nnWebFetchData":
            // These notifications carry values, owned Data or a locked
            // stream chunk. Create the typed array in order on the worker.
            return true
        case "__nnFireTimer", "__nnWebFrame", "__nnResolve",
             "__nnWebFetchHead", "__nnWebFetchSent", "__nnWebFetchFail":
            guard case .values = args else { return false }
            return true
        case "__nnWebEvent":
            if case .scrollLayout = args { return true }
            guard case .values(let values) = args else { return false }
            let event = values.first as? String
            return event == "layout" || event == "network"
        case "__nnDispatch":
            if case .event(_, let post, _) = args { return post }
            guard let values = args.plainValues else { return false }
            return values.count > 1 && values[1] as? String == "onScroll"
        default:
            return false
        }
    }
    #endif

    /// `log(level, message)`: 0 log, 1 info, 2 warn, 3 error, 4 debug; may be called on any thread.
    init(scripts: @escaping (String) -> URL?, log: @escaping (Int, String) -> Void) {
        let t0 = Self.now()
        context = JSContext()
        context.name = "next-native islands"
        #if DEBUG
        context.isInspectable = true // Safari ▸ Develop ▸ Simulator/device
        #endif
        self.scripts = scripts
        self.log = log
        let uncaught = NNUncaught()
        context.exceptionHandler = { [weak self] context, exception in
            guard let self, let exception else { return }
            threw = true
            // window's "error" listeners first (JS/Web/NNUncaught); logged unless one canceled it
            if let context, uncaught.error(exception, in: context) { return }
            let stack = exception.forProperty("stack").flatMap { $0.isUndefined ? nil : $0.toString() } ?? ""
            emit(3, "[uncaught] \(exception)\(stack.isEmpty ? "" : "\n" + stack)") // as prelude.js's reportError: the dev overlay forwards it
        }
        let setTimer: @convention(block) (Int, Double) -> Void = { [weak self] id, ms in self?.setTimer(id, ms) }
        let clearTimer: @convention(block) (Int) -> Void = { [weak self] id in self?.clearTimer(id) }
        let now: @convention(block) () -> Double = { Self.now() }
        let hostLog: @convention(block) (Int, String) -> Void = { [weak self] level, message in self?.emit(level, message) }
        let loadScript: @convention(block) (String) -> JSValue? = { [weak self] path in self?.loadScript(path) }
        install("__nnHost", ["setTimer": setTimer, "clearTimer": clearTimer, "now": now, "log": hostLog, "loadScript": loadScript])
        uncaught.trackRejections(context) { [weak self] text in self?.emit(3, "[unhandled rejection] " + text) }
        contextMs = Self.now() - t0
    }

    /// Adds functions to the global object `name` (created if missing).
    func install(_ name: String, _ functions: [String: Any]) {
        let existing = context.objectForKeyedSubscript(name)
        let object = existing.flatMap { $0.isObject ? $0 : nil } ?? JSValue(newObjectIn: context)!
        for (key, function) in functions { object.setObject(function, forKeyedSubscript: key as NSString) }
        context.setObject(object, forKeyedSubscript: name as NSString)
    }

    // A JS callback can synchronously re-enter the engine through a native
    // read or an error reporter. Only its own exception invalidates a reply.
    private func withExceptionScope<T>(_ body: () -> T?) -> T? {
        let outer = threw
        threw = false
        defer { threw = outer }
        let result = body()
        return threw ? nil : result
    }

    /// Evaluates the bundle; false if it threw.
    @discardableResult
    func evaluate(_ source: String, url: URL) -> Bool {
        let t0 = Self.now()
        let ok = withExceptionScope {
            context.evaluateScript(source, withSourceURL: url)
            return true
        }
        evalMs = Self.now() - t0
        return ok == true
    }

    /// Evaluates client modules ahead of their first mount (`__nnPreload`, islands.js); at launch on the JS thread.
    func preload(_ modules: [String]) {
        guard !modules.isEmpty, let json = try? JSONSerialization.data(withJSONObject: modules) else { return }
        let t0 = Self.now(), signpost = NNSignposts.poi.beginInterval("preload")
        defer { NNSignposts.poi.endInterval("preload", signpost) }
        call("__nnPreload", [String(decoding: json, as: UTF8.self)])
        preloadMs += Self.now() - t0
    }

    /// A chunk of a split bundle: its value (the chunk's function). A chunk that cannot be read or throws while
    /// evaluating throws in the JS that required it, not through `exceptionHandler`.
    private func loadScript(_ path: String) -> JSValue? {
        guard let url = scripts(path), let source = try? String(contentsOf: url, encoding: .utf8) else {
            context.exception = JSValue(newErrorFromMessage: "next-native: cannot read the islands chunk \(path)", in: context)
            return nil
        }
        let script = JSStringCreateWithCFString(source as CFString), name = JSStringCreateWithCFString("next-native://\(path)" as CFString)
        defer { JSStringRelease(script); JSStringRelease(name) }
        var exception: JSValueRef?
        let value = JSEvaluateScript(context.jsGlobalContextRef, script, nil, name, 1, &exception)
        if let exception {
            context.exception = JSValue(jsValueRef: exception, in: context)
            return nil
        }
        return JSValue(jsValueRef: value, in: context)
    }

    /// Main thread, after `evaluate`: runs the calls held until now, in order; from now on timers fire, and event tasks
    /// (NNEventLoop) that run while JS is paused in a dialog wait for it as a whole.
    func start() {
        started = true
        NNEventLoop.hold = { [weak self] task in
            guard let self, alive, gate.isModal else { return false }
            gate.whenRunnable(task)
            return true
        }
        for t in deferredTimers { setTimer(t.id, t.ms) }
        deferredTimers = []
        // calls held before start run now, before anything queued behind this call (an import-time WebSocket's open
        // before its first message): the caller hands the engine over first (NNIslandsRuntime.startEngine)
        let held = heldUntilStart
        heldUntilStart = []
        for c in held { call(c.name, c.args) }
    }

    /// A notification needs no reply. Never coerce an ignored return value.
    func call(_ name: String, _ args: [Any]) {
        call(name, .values(args))
    }

    func call(_ name: String, _ args: NNJSArguments) {
        _ = call(name, args, as: .discard)
    }

    /// A missing function, exception or invalidated engine returns nil.
    /// A dialog holds the call for later and returns nil immediately.
    func call<T>(_ name: String, _ args: [Any], as reply: NNJSReply<T>) -> T? {
        call(name, .values(args), as: reply)
    }

    func call<T>(_ name: String, _ args: NNJSArguments, as reply: NNJSReply<T>) -> T? {
        if started {
            NNBridgeThread.expectMain("a call into JS (\(name)) after the engine started")
        } else if madeOffMain, Thread.isMainThread {
            heldUntilStart.append((name, args))
            return nil
        }
        // The caller gets nil now. Coercing the result after the dialog
        // closes could run valueOf() or toString() for an abandoned reply.
        if gate.isModal {
            gate.whenRunnable { [weak self] in _ = self?.invoke(name, args, .discard) }
            return nil
        }
        guard let callTimer = Self.callTimer else { return gate.call { [weak self] in self?.invoke(name, args, reply) } }
        let t0 = Self.now()
        defer {
            if name == "__nnDispatch", let values = args.plainValues {
                callTimer("\(name) \(values.count > 1 ? values[1] : "")", Self.now() - t0)
            } else {
                callTimer(name, Self.now() - t0)
            }
        }
        return gate.call { [weak self] in self?.invoke(name, args, reply) }
    }

    /// Bench launches (NNIslandsLaunch.watchCommit): every call into JS with its duration (ms), from the launch screen's
    /// island mount to the main thread's first wait after it.
    static var callTimer: ((String, Double) -> Void)?

    private func invoke<T>(_ name: String, _ args: NNJSArguments, _ reply: NNJSReply<T>) -> T? {
        guard alive else { return nil }
        #if NN_EXPERIMENTAL_JS_WORKER
        if let worker {
            let scope: NNJSChannel.MainScope?
            if case .event(_, _, let origin) = args { scope = origin } else { scope = nil }
            let frame: NNQueuedFrame?
            if name == "__nnWebFrame", case .values(let values) = args,
               let timestamp = values.first as? Double, timestamp.isFinite {
                frame = frameClock?.track(timestamp)
            } else {
                frame = nil
            }
            let work = { [weak self] () -> T? in
                if let frame {
                    guard let timestamp = frame.take() else { return nil }
                    return self?.execute(name, .values([timestamp]), reply)
                }
                return self?.execute(name, args, reply)
            }
            if T.self == Void.self && Self.canPost(name, args) {
                let layout: NNJSChannel.LayoutEvent
                if mergeScrollLayout, case .scrollLayout = args { layout = .scroll }
                else { layout = .ordinary }
                let motion: Bool
                if case .event(let values, true, _) = args, values.count > 1, let event = values[1] as? String {
                    motion = event == "onTouchMove" || event == "onScroll"
                } else { motion = false }
                if worker.post(waitForSpace: waitForSpace, scope: scope, layout: layout, motion: motion, { _ = work() }) {
                    return nil
                }
            }
            return worker.script(scope: scope, work) ?? nil
        }
        #endif
        return execute(name, args, reply)
    }

    // Only the context owner touches JavaScriptCore and the exception scope.
    private func execute<T>(_ name: String, _ args: NNJSArguments, _ reply: NNJSReply<T>) -> T? {
        return withExceptionScope {
            guard let function = context.objectForKeyedSubscript(name), function.isObject,
                  let result = function.call(withArguments: args.resolve(in: context)), !threw else { return nil }
            return reply.decode(result)
        }
    }

    /// Calls the global function `name` for a result that only matters now (dev tools reading state): nil while JS is
    /// paused in a dialog, and nothing is queued.
    func query<T>(_ name: String, _ args: [Any], as reply: NNJSReply<T>) -> T? {
        gate.query { invoke(name, .values(args), reply) }
    }

    // MARK: - Modal dialogs (alert, confirm, prompt: JS/Web/NNJSModalGate.swift)

    private let gate = NNJSModalGate(insideJS: { JSContext.current() != nil })

    /// JS is paused in a dialog (or calls held during one have not all run yet).
    var isHeld: Bool { gate.isHeld }
    /// JS is paused in a dialog.
    var isModal: Bool { gate.isModal }

    /// Runs `body` (a dialog waiting for its answer) with every other call into JS held until it returns.
    func runModal<T>(_ body: () -> T) -> T { gate.runModal(body) }

    /// Runs `body` now, or after the calls held during a dialog (work whose JS calls need each other's results).
    func whenRunnable(_ body: @escaping () -> Void) { gate.whenRunnable(body) }

    /// Stops timers and ignores later calls (reload).
    func invalidate() {
        alive = false // the hold hook (start) stops holding
        #if NN_EXPERIMENTAL_JS_WORKER
        if worker != nil { frameClock?.invalidate() }
        worker?.invalidate(keepingAlive: self)
        #endif
        timers.values.forEach { $0.cancel() }
        timers = [:]
        gate.reset()
    }

    /// The island host can share layout across commits from one task and its microtasks.
    /// Standalone engines have no document to flush.
    var timerBatch: (() -> Void) -> Void = { $0() }

    private func setTimer(_ id: Int, _ ms: Double) {
        #if NN_EXPERIMENTAL_JS_WORKER
        if let channel = NNJSChannel.current {
            return channel.write { [weak self] in self?.setTimer(id, ms) }
        }
        #endif
        guard started else { deferredTimers.append((id, ms)); return }
        timers[id]?.cancel()
        let item = DispatchWorkItem { [weak self] in // weak: the item sits in `timers` until it fires or is cancelled
            // the JS runs from a run-loop block, not inside this drain of the main dispatch queue: an alert() in the
            // callback spins a nested run loop, and UIKit's alert needs the main queue to close (NNEventLoop)
            NNEventLoop.afterEvent { [weak self] in
                guard let self, timers.removeValue(forKey: id) != nil else { return }
                timerBatch { self.call("__nnFireTimer", [id]) }
            }
        }
        timers[id] = item
        if ms <= 0 { DispatchQueue.main.async(execute: item) } else { DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000, execute: item) }
    }

    private func clearTimer(_ id: Int) {
        #if NN_EXPERIMENTAL_JS_WORKER
        if let channel = NNJSChannel.current {
            return channel.write { [weak self] in self?.clearTimer(id) }
        }
        #endif
        guard started else { deferredTimers.removeAll { $0.id == id }; return }
        timers.removeValue(forKey: id)?.cancel()
    }

    private func emit(_ level: Int, _ message: String) {
        // the islands' console in the system log: public text in debug / test-hook builds (the harness reads it); a
        // release build's is <private> (sysdiagnose, Console.app), as an app or SDK may log a token: the browser keeps
        // console output in its devtools (security-review F4; a simulator shows private data: `next-native preview` still reads it)
        #if DEBUG || NN_TEST_HOOKS
        switch level {
        case 3: Self.logger.error("\(message, privacy: .public)")
        case 2: Self.logger.warning("\(message, privacy: .public)")
        case 4: Self.logger.debug("\(message, privacy: .public)")
        default: Self.logger.notice("\(message, privacy: .public)")
        }
        #else
        switch level {
        case 3: Self.logger.error("\(message, privacy: .private)")
        case 2: Self.logger.warning("\(message, privacy: .private)")
        case 4: Self.logger.debug("\(message, privacy: .private)")
        default: Self.logger.notice("\(message, privacy: .private)")
        }
        #endif
        log(level, message)
    }

    static func now() -> Double { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6 }
}

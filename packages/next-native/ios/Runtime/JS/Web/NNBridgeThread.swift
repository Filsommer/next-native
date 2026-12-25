//. A host function can run on the launch thread while modules evaluate.
// After launch JS normally runs on main. Worker test builds can move it to a serial queue.
// Use onMain for UI writes and read for synchronous queries. UIKit, @MainActor state and the router
// require the main thread. Assert that contract with expectMain in debug and test-hook builds.

import Foundation

enum NNBridgeThread {
    /// Runs `body` on the main thread: now, or later in order when called from the launch thread (never waiting for main).
    static func onMain(_ body: @escaping () -> Void) {
        if Thread.isMainThread { return body() }
        #if NN_EXPERIMENTAL_JS_WORKER
        // A running worker must order UI effects with commits and reads.
        // Launch still queues without waiting for the main thread.
        if let channel = NNJSChannel.current { return channel.write(body) }
        #endif
        queue.lock.lock(); queue.hops.append(body); queue.lock.unlock()
        DispatchQueue.main.async(execute: runQueued)
    }

    /// A synchronous UIKit read. During launch the UI may be waiting for
    /// bundle evaluation, so keep the caller's existing launch fallback.
    @inline(__always)
    static func read<T: Sendable>(_ body: @escaping () -> T) -> T? {
        if Thread.isMainThread { return body() }
        #if NN_EXPERIMENTAL_JS_WORKER
        if let channel = NNJSChannel.current { return channel.read(body) }
        #endif
        return nil
    }

    /// Main thread: runs the hops queued so far, in order. The launch hold (NNIslandsRuntime.releaseHeldFrame) calls it
    /// before the engine starts and mounts: without it the hops the bundle's evaluation queued (a `documentEvents` sync,
    /// `<html>`'s attributes) ran after the mount's effects and undid what they set (client-first-frame-fix).
    static func runQueued() {
        expectMain("NNBridgeThread.runQueued")
        while true {
            queue.lock.lock()
            guard !queue.hops.isEmpty else { return queue.lock.unlock() }
            let body = queue.hops.removeFirst()
            queue.lock.unlock()
            body()
        }
    }

    private final class Queue: @unchecked Sendable { let lock = NSLock(); var hops: [() -> Void] = [] }
    private static let queue = Queue()

    /// Main-only code reached from a host function. Debug / test-hook builds: a call off main stops here with the
    /// thread named (release: nothing, the caller's hop is the contract).
    @inline(__always)
    static func expectMain(_ what: @autoclosure () -> String, file: StaticString = #fileID, line: UInt = #line) {
        #if DEBUG || NN_TEST_HOOKS
        if !Thread.isMainThread {
            preconditionFailure("next-native: \(what()) ran on thread '\(Thread.current.name ?? "?")', not main: hop with NNBridgeThread.onMain", file: file, line: line)
        }
        #endif
    }
}

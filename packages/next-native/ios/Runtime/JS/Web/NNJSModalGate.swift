// alert(), confirm() and prompt() block the JavaScript that called them until the user answers, as in browsers. JS
// runs on the main thread, so the dialog (iOS/NNWebDialog.swift) spins a nested run loop on it inside that call: UIKit,
// layout, network and timers keep running there, but JS must not. Every native → JS call made meanwhile (timers,
// fetch and module callbacks, events, island mounts, Fast Refresh patches) goes through this gate, which holds it;
// once the dialog closed and the JS that opened it returned to native, the held calls run in the order they were
// made, each as its own top-level call (JavaScriptCore drains microtasks when the outermost call returns, so promise
// callbacks wait too).
//
// Held calls run from a run-loop block, never from a block of the main dispatch queue: one of them may open the next
// dialog, and a dialog opened inside a drain of the main queue could not close (libdispatch does not drain the main
// queue re-entrantly, and UIKit's alert needs it; NNEventLoop). A new top-level call that arrives first runs them
// itself, before its own JS, so nothing overtakes them.
//
// Callers that read a call's result (`__nnDispatch`'s preventDefault, `__nnHotApply`'s status) must not get the nil a
// held call returns: they wait with `whenRunnable` (Fast Refresh, island mounts), ask with `query` (dev tools: nil
// while held, nothing queued), or are event tasks that NNEventLoop holds as a whole.
// Foundation only: the engine (NNJSEngine) and the macOS JSC test harness share it. Main thread (the launch thread
// calls it before any dialog can be open).

import Foundation

final class NNJSModalGate {
    private var modalDepth = 0
    /// Native → JS calls in progress: a call made from inside one is part of that JS (a nested call), never held for
    /// ordering.
    private var callDepth = 0
    private var held: [() -> Void] = []
    private var flushScheduled = false
    /// True while JavaScript is on the stack (a native function JS called is running): the engine passes
    /// `JSContext.current() != nil`. Held calls never run from inside JS.
    private let insideJS: () -> Bool

    init(insideJS: @escaping () -> Bool = { false }) {
        self.insideJS = insideJS
    }

    /// JS is paused in a dialog, or calls held during one have not all run yet (later calls queue behind them).
    var isHeld: Bool { modalDepth > 0 || (callDepth == 0 && !held.isEmpty) }
    var isModal: Bool { modalDepth > 0 }

    /// Runs `body`, a native → JS call, now; or holds it while a dialog is open (nil now).
    func call<T>(_ body: @escaping () -> T?) -> T? {
        if modalDepth > 0 {
            held.append { _ = body() }
            return nil
        }
        flushIfTopLevel()
        return perform(body)
    }

    /// Runs `body`, a call whose result is only useful now (dev tools reading state): nil while a dialog is open,
    /// without queueing it.
    func query<T>(_ body: () -> T?) -> T? {
        if modalDepth > 0 { return nil }
        flushIfTopLevel()
        return perform(body)
    }

    /// Runs `body` now, or after the held calls once the dialog closed (work whose JS calls need each other's results,
    /// such as mounting a screen's islands or applying a Fast Refresh patch).
    func whenRunnable(_ body: @escaping () -> Void) {
        if modalDepth > 0 { held.append(body); return }
        flushIfTopLevel()
        if callDepth == 0, !held.isEmpty { held.append(body) } else { perform(body) } // inside JS: held stays queued
    }

    /// Runs `body` (a dialog waiting for its answer) with every other call into JS held.
    func runModal<T>(_ body: () -> T) -> T {
        modalDepth += 1
        let result = body()
        modalDepth -= 1
        if modalDepth == 0, !held.isEmpty { scheduleFlush() }
        return result
    }

    /// Drops what is held (the engine went away).
    func reset() {
        held = []
    }

    private func perform<T>(_ body: () -> T) -> T {
        callDepth += 1
        defer { callDepth -= 1 }
        return body()
    }

    /// A top-level call (no JS on the stack) runs what is still held first: the dialog closed, but the scheduled
    /// flush has not run yet.
    private func flushIfTopLevel() {
        if callDepth == 0, !held.isEmpty, !insideJS() { flush() }
    }

    /// From a run-loop block on the main thread (the JS that showed the dialog has returned to native by then).
    private func scheduleFlush() {
        guard !flushScheduled else { return }
        flushScheduled = true
        let main = CFRunLoopGetMain()
        CFRunLoopPerformBlock(main, CFRunLoopMode.commonModes.rawValue) { [weak self] in
            guard let self else { return }
            flushScheduled = false
            flushIfTopLevel()
        }
        CFRunLoopWakeUp(main)
    }

    private func flush() {
        // each held call runs as if made now: calls it makes itself are nested calls (not held behind the rest). One
        // of them may open another dialog: the rest wait for it (modalDepth), and its end schedules the next flush.
        while modalDepth == 0, callDepth == 0, !held.isEmpty {
            perform(held.removeFirst())
        }
    }
}

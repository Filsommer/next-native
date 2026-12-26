// Where native code may enter JavaScript. A handler may call alert(), confirm() or prompt(), whose dialog spins a
// nested run loop on the main thread inside that call (JS/Web/iOS/NNWebDialog.swift). Two places cannot host one:
//   * UIKit's event delivery (touchesEnded, a gesture or control action, a UIAction of a menu, UIKit delegate callbacks
//     made while it handles a touch): UIKit delivers no further touches until it returns, so the dialog's buttons would
//     never get the tap;
//   * a block of the main dispatch queue (DispatchQueue.main.async, a main-actor Task): libdispatch does not drain the
//     main queue re-entrantly, and UIKit's alert needs it to close.
// So every UIKit callback and main-queue block that leads to JS hands its work to `afterEvent`: a run-loop block, which
// runs as soon as the callback returned, in the same run-loop turn (before Core Animation commits the frame). Browsers
// dispatch a click as a task of its own after touchend, too. A DEBUG check in the islands runtime names a JS event
// dispatched from inside UIKit's event delivery; the dialog checks both places and never blocks in them.
//
// While JS is paused in a dialog, a task that runs is held as a whole (its native default actions included) and runs
// in order once JS may run again, as browsers queue tasks while a dialog is open (`hold`, installed by the engine).

import UIKit

public enum NNEventLoop { // public: the Lottie player (ios/Lottie) is compiled into the app's module
    /// Runs `body` from a run-loop block once the current callout returned (in order with the other tasks).
    public static func afterEvent(_ body: @escaping () -> Void) {
        let main = CFRunLoopGetMain()
        CFRunLoopPerformBlock(main, CFRunLoopMode.commonModes.rawValue) {
            if let hold, hold(body) { return }
            taskDepth += 1
            defer { taskDepth -= 1 }
            body()
        }
        CFRunLoopWakeUp(main)
    }

    /// Runs `body` now, as a task (a dialog it opens may block): from a run-loop callout that can host one, not from
    /// UIKit's event delivery or a main-queue block (the launch frame's hold: a before-waiting observer). Main thread.
    static func runAsTask(_ body: () -> Void) {
        taskDepth += 1
        defer { taskDepth -= 1 }
        body()
    }

    /// Runs `body` now when this is already a task (a block of `afterEvent`), else as one. Main thread.
    static func asTask(_ body: @escaping () -> Void) {
        if taskDepth > 0 { body() } else { afterEvent(body) }
    }

    /// The focus / blur of a focus change: inside script's `focus()` / `blur()` / `select()` they run now, as Chrome
    /// fires them inside the call; from UIKit (a tap on a field, which reports it inside the touch) as a task, queued in
    /// order in `queuedFocusEvents`.
    static func focusEvent(_ body: @escaping () -> Void) {
        if scriptFocusDepth > 0 { body(); return }
        queuedFocusEvents.append(body)
        afterEvent { if !queuedFocusEvents.isEmpty { queuedFocusEvents.removeFirst()() } }
    }

    /// Runs script's focus call (NNFormsBridge "focus", "blur", "select"). The events of a focus change UIKit made
    /// before it (a label tap's blur + focus, whose blur handler calls this) are delivered first: the page sees the
    /// focus changes in the order they happened (blur r1, focus r2, then the call's blur r2, focus r1).
    static func scriptFocus(_ body: () -> Void) {
        while !queuedFocusEvents.isEmpty { queuedFocusEvents.removeFirst()() }
        scriptFocusDepth += 1
        defer { scriptFocusDepth -= 1 }
        body()
    }
    private static var scriptFocusDepth = 0
    private static var queuedFocusEvents: [() -> Void] = []

    /// Tasks running now (a task can open a dialog, whose loop runs others).
    private static var taskDepth = 0

    /// Holds a task while JS is paused in a dialog (true: held, it runs later); set by the islands engine.
    static var hold: ((@escaping () -> Void) -> Bool)?

    /// Why a nested run loop started now could not take touches or close a dialog; nil when it can.
    /// The main-queue probe runs a few non-waiting passes of the run loop (what the dialog's own loop does next
    /// anyway): a nested run loop drains the main queue unless it runs inside a drain of it.
    @MainActor
    static func blockingUnsafeReason() -> String? {
        if NNApplication.eventDepth > 0 { return "inside UIKit's event delivery" }
        var drained = false
        DispatchQueue.main.async { drained = true }
        for _ in 0..<10 where !drained { _ = CFRunLoopRunInMode(.defaultMode, 0, false) }
        return drained ? nil : "inside a block of the main dispatch queue"
    }
}

/// The app's UIApplication (main.swift): counts how deep UIKit is in delivering an event, which `NNEventLoop` reads, and
/// tells NNDeployments about the user's first input of a launch or resume window (every window of the app: the page,
/// toasts, dialogs).
final class NNApplication: UIApplication {
    @MainActor static var eventDepth = 0
    static let inputModality = NNDocument.InputModality()
    /// Where the touches down began, and whether one moved past the slop (a drag: its lift is no activation).
    @MainActor private static var touchStarts: [ObjectIdentifier: CGPoint] = [:]
    @MainActor private static var dragged = false

    override func sendEvent(_ event: UIEvent) {
        if event.type == .touches || event.type == .presses || event.type == .scroll || event.type == .transform {
            MainActor.assumeIsolated { NNDeployments.shared.userInput() }
        }
        // HTML's activation for the Navigation API (NNRouter.guardTraversal): a tap lifted (a touch that moved past the
        // slop is a drag or a scroll, none: Chrome's pointercancel), a key pressed (not Escape)
        if event.type == .touches, let touches = event.allTouches {
            for t in touches {
                let p = t.location(in: nil)
                if t.phase == .began {
                    Self.inputModality.pointer = true
                    Self.touchStarts[ObjectIdentifier(t)] = p
                } else if let s = Self.touchStarts[ObjectIdentifier(t)], hypot(p.x - s.x, p.y - s.y) > 10 { Self.dragged = true }
            }
            if touches.allSatisfy({ $0.phase == .ended || $0.phase == .cancelled }) {
                let drag = Self.dragged
                Self.touchStarts.removeAll()
                Self.dragged = false
                MainActor.assumeIsolated { NNAppShell.router?.navigateGuard.userActivated(lift: true, drag: drag) }
            }
        } else if event.type == .presses, let presses = (event as? UIPressesEvent)?.allPresses, presses.contains(where: { $0.phase == .began }) {
            if presses.contains(where: { $0.phase == .began && $0.key != nil }) { Self.inputModality.pointer = false }
            if !presses.contains(where: { $0.key?.keyCode == .keyboardEscape }) {
                MainActor.assumeIsolated { NNAppShell.router?.navigateGuard.userActivated(lift: false) }
            }
        }
        Self.eventDepth += 1
        defer { Self.eventDepth -= 1 }
        super.sendEvent(event)
    }
}

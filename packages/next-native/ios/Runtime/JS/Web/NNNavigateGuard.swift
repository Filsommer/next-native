// The Navigation API's `navigate` event for traversals (web/navigation.js): what a traversal away from a page with JS
// listeners does. NNRouter keeps each page's listeners (tokens) and calls this at every traversal (the back swipe,
// VoiceOver's escape, history.go, router.back / forward); Android's NNNavigator has the same rules (lockstep).
// Foundation only: the JSC harness drives it as well (web.js "Navigation API").
//
// As in Chrome a script traversal is always cancelable, a UI one (the back swipe, the system's back) only with HTML's
// history-action activation: a tap or key press since the last cancelled traversal (the lift of a drag, a back swipe, is none);
// every cancelled traversal uses it up. A cancelable traversal is held while JS answers (one at a time: others are
// dropped meanwhile); a UI one without the activation goes on now and JS is told (`cancelable` false).

import Foundation

final class NNNavigateGuard {
    private(set) var activation = false
    private var swipeTouch = false
    private var held: (() -> Void)?
    /// Sends JS's __nnNavigate(tokens, delta, userInitiated, cancelable, url) as a task of its own: never from inside a
    /// UIKit callback, so a confirm() in a listener can wait (NNEventLoop).
    var send: ([Any]) -> Void = { _ in }

    /// A touch lifted (`lift`: the lift of a back swipe or of a `drag`, a touch that moved, is no activation), a key
    /// pressed, a scripted tap.
    func userActivated(lift: Bool, drag: Bool = false) {
        if lift && (swipeTouch || drag) { swipeTouch = false } else { activation = true }
    }

    /// A back swipe begins with this touch; true when it began already (the other recognizer of the same touch).
    func swipeBegins() -> Bool {
        defer { swipeTouch = true }
        return swipeTouch
    }

    /// A traversal by `delta` (`user`: the UI's) away from a page whose listeners are `listeners`: true when it is held
    /// for JS's answer (`go` runs if no listener cancelled it), false when it goes on now. `url`: the destination's route.
    func traversal(listeners: Set<Int>, delta: Int, user: Bool, url: String, go: @escaping () -> Void) -> Bool {
        guard !listeners.isEmpty else { return false }
        if held != nil { return true }
        let cancelable = !user || activation
        if cancelable { held = go }
        send([listeners.sorted().map(String.init).joined(separator: ","), delta, user, cancelable, url])
        return cancelable
    }

    /// JS's answer to the held traversal (navigateDone): it goes on, or it was cancelled.
    func done(_ go: Bool) {
        guard let held else { return }
        self.held = nil
        if go { held() } else { activation = false }
    }
}

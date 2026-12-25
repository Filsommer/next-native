package dev.nextnative.app

/** The Navigation API's `navigate` event for traversals (web/navigation.js): what a traversal away from a page with JS
 *  listeners does. NNNavigator keeps each page's listeners (tokens) and calls this at every traversal (the system's Back,
 *  history.go, router.back / forward); iOS's NNNavigateGuard has the same rules (lockstep).
 *
 *  As in Chrome a script traversal is always cancelable, the system's Back only with HTML's history-action activation:
 *  a tap lifted (not a drag: MainActivity) or a key pressed (not Back / Escape) since the last cancelled traversal (the
 *  system back gesture's touches never reach the app); every cancelled traversal uses it up. A cancelable traversal is held while JS answers
 *  (one at a time: others are dropped meanwhile); a Back without the activation goes on now and JS is told
 *  (`cancelable` false). Main thread. */
class NNNavigateGuard(private val send: (Array<Any?>) -> Unit) {
    var activation = false
        private set
    private var held: (() -> Unit)? = null

    /** A touch lifted, a key pressed, a scripted tap. */
    fun userActivated() { activation = true }

    /** A traversal by `delta` (`user`: the system's Back) away from a page whose listeners are `listeners`: true when it
     *  is held for JS's answer (`go` runs if no listener cancelled it), false when it goes on now. `url`: the
     *  destination's route. */
    fun traversal(listeners: Set<Int>, delta: Int, user: Boolean, url: String, go: () -> Unit): Boolean {
        if (listeners.isEmpty()) return false
        if (held != null) return true
        val cancelable = !user || activation
        if (cancelable) held = go
        send(arrayOf(listeners.sorted().joinToString(","), delta.toDouble(), user, cancelable, url))
        return cancelable
    }

    /** JS's answer to the held traversal (navigateDone): it goes on, or it was cancelled. */
    fun done(go: Boolean) {
        val h = held ?: return
        held = null
        if (go) h() else activation = false
    }
}

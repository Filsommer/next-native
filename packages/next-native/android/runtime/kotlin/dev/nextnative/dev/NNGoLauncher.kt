// Next Native Go's home screen icon (Go's shell manifest only: src/cli/android/build.ts NN_LAUNCHER). A start of Go's
// home (MainActivity, singleTask) finishes every activity above it, so an icon that started it closed the project open
// in its own activity (NNGoProject) each time Go came back from the home screen. The icon starts this activity
// instead: with Go's task running, the system only brings the task forward (the project stays, as through Recents); in
// a new task it opens Go's home and goes. Debug builds only (Go's shell).

package dev.nextnative.dev

class NNGoLauncher : android.app.Activity() {
    override fun onCreate(state: android.os.Bundle?) {
        super.onCreate(state)
        // (started above Go's activities, which the system does not do for the icon's intent: it only goes)
        if (isTaskRoot) startActivity(android.content.Intent(this, dev.nextnative.runtime.MainActivity::class.java))
        finish()
    }
}

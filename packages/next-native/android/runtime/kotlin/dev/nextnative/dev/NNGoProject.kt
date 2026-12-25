// Next Native Go (dev/NNGo.kt): each project opens in this activity, pushed over Go's home (MainActivity, singleTask), as
// a native screen: the system's open animation, and Back at the project's root finishes it with the system's predictive
// back animation (Go's list below follows the gesture). Its session starts in NNGo.projectCreated and ends with it
// (NNGo.projectLeft); its screens close with it (MainActivity.onDestroy). Declared only in Go's shell manifest
// (src/cli/android/build.ts). Debug builds only.

package dev.nextnative.dev

class NNGoProject : dev.nextnative.runtime.MainActivity()

// The shell's Application (the manifest names it; build-direct.mjs): its attachBaseContext is the first app code of a
// launch, a few to twenty milliseconds before the activity exists, so nn-core starts reading the bundle there
// ( step 1). MainActivity.attachBaseContext starts it too (idempotent).

package dev.nextnative.runtime

import android.app.Application
import android.content.Context
import dev.nextnative.app.NNLaunch

class NNApplication : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        dev.nextnative.app.NNDevHooks.boot(base) // debug builds: the dev layer may launch from the last dev session
        NNLaunch.start(base)
    }
}

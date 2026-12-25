// The accessibility preferences media queries read on Android, as Chrome on Android answers them (checked on Chrome 157):
// `prefers-reduced-motion: reduce` when the system's animator duration scale is 0 (Settings › Accessibility › Remove
// animations, or the developer option); `prefers-contrast: more` and `prefers-reduced-transparency: reduce` (Chrome
// answers both from one setting) with High contrast text on, or Android 14+'s Color contrast at High
// (UiModeManager.getContrast() 1.0; Medium, 0.5, is no preference). CSS reacts through the `motion-reduce:` /
// `contrast-more:` / `reduce-transparency:` conditions (NNStyleEnv), the islands' matchMedia through js/NNWebBridge; CSS
// animations themselves still run, as in browsers. Read on nn-core before the first layout; a change restyles every
// screen.

package dev.nextnative.app

import android.app.UiModeManager
import android.content.Context
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings

object NNMotion {
    @Volatile var reduced = false
        private set
    /** More contrast and reduced transparency (`prefers-contrast: more`, `prefers-reduced-transparency: reduce`). */
    @Volatile var contrast = false
        private set
    private var observing = false
    private const val HIGH_TEXT_CONTRAST = "high_text_contrast_enabled" // Settings.Secure, hidden but readable

    fun read(context: Context) {
        val r = context.contentResolver
        reduced = try { Settings.Global.getFloat(r, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f } catch (e: Exception) { false }
        contrast = (try { Settings.Secure.getInt(r, HIGH_TEXT_CONTRAST, 0) == 1 } catch (e: Exception) { false }) ||
            Build.VERSION.SDK_INT >= 34 && (context.getSystemService(UiModeManager::class.java)?.contrast ?: 0f) >= 1f
    }

    /** Main, after the first frame: a change of a setting lays every screen out again with the new environment. */
    fun observe(context: Context) {
        if (observing) return
        observing = true
        val app = context.applicationContext
        val changed = {
            val was = reduced to contrast
            read(app)
            if (was != (reduced to contrast)) NNNavigator.viewport?.let { NNNavigator.updateViewport(it) }
        }
        changed() // launch paths that did not read them before the first layout (the dev client) catch up here
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) { override fun onChange(selfChange: Boolean) = changed() }
        app.contentResolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
        app.contentResolver.registerContentObserver(Settings.Secure.getUriFor(HIGH_TEXT_CONTRAST), false, observer)
        // (the contrast's own listener: UiModeManager's value follows its setting after a round trip to the service)
        if (Build.VERSION.SDK_INT >= 34) app.getSystemService(UiModeManager::class.java)?.addContrastChangeListener(app.mainExecutor) { changed() }
    }
}

// Per-page screen orientation (SPEC §4.12 "Orientation", web/window.js screen.orientation; iOS App/NNOrientation): the
// activity's requestedOrientation. Default: the manifest's android:screenOrientation (the Web App Manifest's, portrait
// without one). A page's lock (screen.orientation.lock: NNNavigator.shownOrientationLock, by the segment entry shown)
// applies while that page is the one shown: NNIslands.routeShown and documentChanged call update() for every page shown
// (a push, back, a tab, a segment entry), so leaving it gives the next page's lock or the default and coming back
// applies it again. A fullscreen wide video (render/NNMedia) is
// sensorLandscape until it ends. From 600 dp (tablets, an unfolded foldable) and in split screen the system ignores an
// app's orientation (Android 16), so a lock there is "ignored". An app that never locks and plays no fullscreen video
// changes nothing (`touched`).
package dev.nextnative.app

import android.app.Activity
import android.content.pm.ActivityInfo
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper

object NNOrientation {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var touched = false
    private var manifest: Int? = null

    /** A fullscreen wide video's orientation (render/NNMedia), null when none is shown. Main. */
    var video: Int? = null
        set(v) { if (v != field) { field = v; touched = true; update() } }

    /** A web orientation lock type as an activity orientation (Chrome's ScreenOrientationProvider; `natural` is the
     *  phone's portrait). */
    fun requested(type: String): Int? = when (type) {
        "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
        "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        "portrait-primary", "natural" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        "portrait-secondary" -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT
        "landscape-primary" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        "landscape-secondary" -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE
        "any" -> ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
        else -> null
    }

    /** screen.orientation.lock(type) / unlock() ("") for the page shown: `done(error, value)` on main, error a
     *  DOMException name; value "ignored" where the system ignores it. */
    fun lock(type: String, done: (String?, String) -> Unit) = main.post {
        if (type.isNotEmpty() && requested(type) == null) { done("NotSupportedError", "screen.orientation.lock('$type') is not available on this device."); return@post }
        val activity = NNNavigator.activity
        if (NNNavigator.topPage == null || activity == null) { done(null, "ignored"); return@post }
        NNNavigator.shownOrientationLock = type.ifEmpty { null }
        touched = true
        update()
        done(null, if (ignored(activity)) "ignored" else "ok")
    }

    private fun ignored(a: Activity) = a.resources.configuration.smallestScreenWidthDp >= 600 || a.isInMultiWindowMode

    /** The page shown changed, or its lock, or a fullscreen video came or went: the orientation follows. Any thread. */
    fun update() {
        if (!touched) return
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post { update() }; return }
        val a = NNNavigator.activity ?: return
        val default = manifest ?: try { a.packageManager.getActivityInfo(a.componentName, 0).screenOrientation } catch (e: Exception) {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }.also { manifest = it }
        val want = video ?: NNNavigator.shownOrientationLock?.let(::requested) ?: default
        if (a.requestedOrientation != want) a.requestedOrientation = want
    }

    /** The display's rotation in degrees from its natural orientation (screen.orientation.angle). Any thread. */
    fun angle(): Int {
        val a = NNNavigator.activity ?: return 0
        @Suppress("DEPRECATION") val r = (if (android.os.Build.VERSION.SDK_INT >= 30) a.display?.rotation else a.windowManager.defaultDisplay.rotation) ?: 0
        return r * 90
    }

    private var watching: DisplayManager.DisplayListener? = null

    /** `turned` on every display change while "env" is observed: a half turn changes no size, only the angle. */
    fun watchTurns(turned: () -> Unit) = main.post {
        if (watching != null) return@post
        val dm = NNNavigator.activity?.getSystemService(DisplayManager::class.java) ?: return@post
        val l = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(id: Int) {}
            override fun onDisplayRemoved(id: Int) {}
            override fun onDisplayChanged(id: Int) = turned()
        }
        watching = l
        dm.registerDisplayListener(l, main)
    }
}

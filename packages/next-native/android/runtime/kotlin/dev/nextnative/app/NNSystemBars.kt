package dev.nextnative.app

import android.graphics.Insets
import android.os.Build
import android.view.View
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController

/** The screen supplies its own safe area. Let the window fill the display on versions before
 * automatic edge-to-edge too. Android 10 has neither typed insets nor a WindowInsetsController. */
@Suppress("DEPRECATION")
object NNSystemBars {
    fun drawBehind(window: Window) {
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
        } else {
            val decor = window.decorView
            decor.systemUiVisibility = decor.systemUiVisibility or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
    }

    /** In pixels. Android 10 reports the keyboard in the bottom system window inset. */
    fun insets(window: WindowInsets, cutout: Boolean = true, keyboard: Boolean = false): Insets {
        if (Build.VERSION.SDK_INT >= 30) {
            var mask = WindowInsets.Type.systemBars()
            if (cutout) mask = mask or WindowInsets.Type.displayCutout()
            if (keyboard) mask = mask or WindowInsets.Type.ime()
            return window.getInsets(mask)
        }
        val system = window.systemWindowInsets
        val bottom = if (keyboard) system.bottom else minOf(system.bottom, window.stableInsetBottom)
        val notch = if (cutout) window.displayCutout else null
        return Insets.of(maxOf(system.left, notch?.safeInsetLeft ?: 0), maxOf(system.top, notch?.safeInsetTop ?: 0),
            maxOf(system.right, notch?.safeInsetRight ?: 0), maxOf(bottom, notch?.safeInsetBottom ?: 0))
    }

    fun keyboardHeight(window: WindowInsets): Int {
        if (Build.VERSION.SDK_INT >= 30) return window.getInsets(WindowInsets.Type.ime()).bottom
        val bottom = window.systemWindowInsetBottom
        return if (bottom > window.stableInsetBottom) bottom else 0
    }

    /** The platform's LIGHT flags describe the background, so they turn on dark icons. */
    fun icons(window: Window, lightStatus: Boolean, lightNavigation: Boolean) {
        if (Build.VERSION.SDK_INT >= 30) {
            val status = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
            val nav = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            val dark = (if (lightStatus) 0 else status) or (if (lightNavigation) 0 else nav)
            window.insetsController?.setSystemBarsAppearance(dark, status or nav)
        } else {
            val decor = window.decorView
            val status = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            val nav = View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            val dark = (if (lightStatus) 0 else status) or (if (lightNavigation) 0 else nav)
            val flags = (decor.systemUiVisibility and (status or nav).inv()) or dark
            if (decor.systemUiVisibility != flags) decor.systemUiVisibility = flags
        }
    }

    fun hide(window: Window) {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            val decor = window.decorView
            decor.systemUiVisibility = decor.systemUiVisibility or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        }
    }
}

// Haptics (SPEC §10.8), the twin of ios/Runtime/DOM/NNHaptics.swift, through View.performHapticFeedback only (it
// follows the user's Touch feedback setting):
//   * an activation (dom/NNDocument.click: a tap, TalkBack's double-tap) plays the element's `--native-haptic`
//     (`native-haptic-*` utilities; it inherits like any custom property), else a native control's own: a switch
//     (`role=switch`: Base UI's and Radix's Switch) toggling. A disabled element (`disabled`, `aria-disabled`) plays
//     nothing, as it gets no click; plain taps play nothing.
//   * native controls' own: a long-press opening a context menu or callout (dom/NNOverlays.longPress), a sheet settling
//     on another detent after a drag (app/NNSheetLayer); `native-haptic-none` on the trigger / popup turns them off.
//   * code: `navigator.vibrate` (web/navigator.js) and `next-native/haptics` call `__nnWeb.haptic(kind)` (js/NNWebBridge).
// The constants by API level: TOGGLE_ON/OFF and SEGMENT_TICK from 34, CONFIRM/REJECT from 30, else the closest older one.

package dev.nextnative.app

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.HapticFeedbackConstants as C
import dev.nextnative.dom.NNElement
import dev.nextnative.style.NNHaptic

object NNHaptics {
    /** Test hook: every request as "kind (reason)" while `recording` (also in logcat, tag next-native-haptic). */
    @Volatile var recording = false
    val requests: MutableList<String> = java.util.Collections.synchronizedList(ArrayList())
    private val main = Handler(Looper.getMainLooper())

    /** The HapticFeedbackConstants of `h` on this API level (two for warning: iOS's is a double tap). */
    fun constants(h: NNHaptic, sdk: Int = Build.VERSION.SDK_INT): IntArray = when (h) {
        NNHaptic.SOFT -> intArrayOf(C.CLOCK_TICK)
        NNHaptic.LIGHT -> intArrayOf(C.CONTEXT_CLICK)
        NNHaptic.MEDIUM -> intArrayOf(C.VIRTUAL_KEY)
        NNHaptic.RIGID -> intArrayOf(C.KEYBOARD_TAP)
        NNHaptic.HEAVY, NNHaptic.LONG_PRESS -> intArrayOf(C.LONG_PRESS)
        NNHaptic.SELECTION -> intArrayOf(if (sdk >= 34) C.SEGMENT_TICK else C.CLOCK_TICK)
        NNHaptic.SUCCESS -> intArrayOf(if (sdk >= 30) C.CONFIRM else C.VIRTUAL_KEY)
        NNHaptic.WARNING -> intArrayOf(C.CONTEXT_CLICK, C.CONTEXT_CLICK)
        NNHaptic.ERROR -> intArrayOf(if (sdk >= 30) C.REJECT else C.LONG_PRESS)
        NNHaptic.TOGGLE_ON -> intArrayOf(if (sdk >= 34) C.TOGGLE_ON else C.CONTEXT_CLICK)
        NNHaptic.TOGGLE_OFF -> intArrayOf(if (sdk >= 34) C.TOGGLE_OFF else C.CONTEXT_CLICK)
    }

    /** Any thread: played on main on the activity's window. */
    fun play(h: NNHaptic, reason: String) {
        val cs = constants(h)
        if (recording) requests.add("${h.rawValue} ($reason)")
        Log.d("next-native-haptic", "${h.rawValue} ($reason) ${cs.joinToString(",")}")
        main.post {
            val view = NNNavigator.activity?.window?.decorView ?: return@post
            view.performHapticFeedback(cs[0])
            if (cs.size > 1) view.postDelayed({ view.performHapticFeedback(cs[1]) }, 100)
        }
    }

    /** `__nnWeb.haptic(kind)`: navigator.vibrate's impacts and next-native/haptics' calls (only the CSS kinds). */
    fun playJS(kind: String) {
        val h = NNHaptic.decide(kind, null).first ?: return
        play(h, "js")
    }

    /** A native control's own haptic for something `el` did (a long-press on it): off with `--native-haptic: none`. */
    fun automatic(h: NNHaptic, el: NNElement?, reason: String) {
        if ((el?.style?.native?.get("data-native-haptic") ?: el?.style?.native?.get(NNHaptic.property))?.trim() == "none") return
        play(h, reason)
    }

    /** The haptic an activation of `target` plays, with its reason: null for a disabled element and for plain taps. */
    fun activation(target: NNElement): Pair<NNHaptic, String>? {
        if (target.closest { it.styleAttribute("aria-disabled") == "true" } != null) return null
        val (h, reason) = NNHaptic.decide((target.style?.native?.get("data-native-haptic") ?: target.style?.native?.get(NNHaptic.property)), toggle(target))
        return h?.let { it to reason }
    }

    /** A switch the activation toggles: on when it is off now. */
    private fun toggle(target: NNElement): NNHaptic? {
        val s = target.closest { it.styleAttribute("role") == "switch" } ?: return null
        if (s.styleAttribute("aria-readonly") == "true" || s.styleAttribute("data-readonly") != null) return null
        return if (s.styleAttribute("aria-checked") == "true") NNHaptic.TOGGLE_OFF else NNHaptic.TOGGLE_ON
    }
}

// Display features (a foldable's fold or hinge), framework only: the window extensions the system image provides
// (`androidx.window.extensions`, the shared library Jetpack WindowManager reads on foldables and large screens; the
// manifest asks for it with `<uses-library … android:required="false">`), through reflection: no AndroidX dependency,
// nothing loaded on a device without it. A fold is reported in window coordinates with its kind (a fold of a flexible
// display, or a hinge between two displays) and state (flat, or half opened: the tabletop and book postures).
//
// What the app does with it is the web's: Chromium on Android turns a separating fold into CSS viewport segments
//, so NNScreen hands the folds to the style environment and to the islands, and
// the layout never moves content away from a fold on its own.

package dev.nextnative.app

import android.app.Activity
import android.graphics.Rect
import android.util.Log
import java.lang.reflect.Proxy

object NNDisplayFeatures {
    /** A fold or hinge in the window (px, window coordinates). */
    data class Fold(val bounds: Rect, val hinge: Boolean, val halfOpened: Boolean) {
        /** Vertical: it runs top to bottom (book posture on a device held upright, the Pixel Fold's inner display). */
        val vertical: Boolean get() = bounds.height() >= bounds.width()
    }

    /** What Chromium on Android makes of the window's folds for a viewport at (`x`, `y`) px of `w` × `h` px in the window
     *  (`d` px per CSS px): its viewport segments (CSS px, viewport coordinates; null: one segment, the whole viewport) and
     *  the device posture. Chromium's own steps (content/public/android/…/DevicePosturePlatformProviderAndroid.java,
     *  render_widget_host_view_android.cc ComputeDisplayFeature, display_feature.cc ComputeViewportSegments): the first
     *  folding feature; the posture is "folded" while it is half opened; its bounds count only for a hinge or a half
     *  opened fold; in CSS px rounded (ScalbrokerundedRect, ScalbrokerundedPoint), relative to the viewport and intersected
     *  with it, it splits the viewport only when it crosses it whole (a fold of zero width counts). The viewport's size
     *  is in whole CSS px rounded up (ViewAndroid::OnSizeChangedInternal's std::ceil): Chrome 145 on the Fold AVD gives
     *  `426 × 695` for a 1692 px tall view at 2.4375 (§4.2, tools/chrome_segments.py). */
    fun chromium(folds: List<Fold>, x: Int, y: Int, w: Int, h: Int, d: Float): Pair<List<DoubleArray>?, String> {
        val f = folds.firstOrNull() ?: return null to "continuous"
        val posture = if (f.halfOpened) "folded" else "continuous"
        val b = f.bounds
        if (!(f.hinge || f.halfOpened) || (b.width() == 0 && b.height() == 0) || w <= 0 || h <= 0) return null to posture
        fun r(v: Int) = Math.round(v / d)
        fun up(v: Int) = Math.ceil((v / d).toDouble() - 1e-4).toInt()
        val vw = up(w)
        val vh = up(h)
        val ox = r(x)
        val oy = r(y)
        // InclusiveIntersect with the viewport (edges count: a zero-width fold stays)
        val left = maxOf(r(b.left) - ox, 0)
        val top = maxOf(r(b.top) - oy, 0)
        val right = minOf(r(b.right) - ox, vw)
        val bottom = minOf(r(b.bottom) - oy, vh)
        if (right < left || bottom < top) return null to posture
        val segments = when {
            left == 0 && right - left == vw -> listOf(doubleArrayOf(0.0, 0.0, vw.toDouble(), top.toDouble()),
                doubleArrayOf(0.0, bottom.toDouble(), vw.toDouble(), (vh - bottom).toDouble())) // a horizontal fold: top and bottom
            top == 0 && bottom - top == vh -> listOf(doubleArrayOf(0.0, 0.0, left.toDouble(), vh.toDouble()),
                doubleArrayOf(right.toDouble(), 0.0, (vw - right).toDouble(), vh.toDouble())) // a vertical one: left and right
            else -> null
        }
        return segments to posture
    }

    private const val TYPE_HINGE = 2
    private const val STATE_HALF_OPENED = 2
    private var listener: Any? = null
    private var component: Any? = null
    private var observed: java.lang.ref.WeakReference<Activity>? = null

    /** The folds of `activity`'s window as they change (main; the first report comes soon after). Window extensions can
     *  report folds even without an exposed hinge sensor. Older systems may lack the library. */
    fun observe(activity: Activity, onChange: (List<Fold>) -> Unit): Boolean {
        if (listener != null) stop()
        return try {
            val provider = Class.forName("androidx.window.extensions.WindowExtensionsProvider")
            val extensions = provider.getMethod("getWindowExtensions").invoke(null) ?: return false
            val level = extensions.javaClass.getMethod("getVendorApiLevel").invoke(extensions) as Int
            val c = extensions.javaClass.getMethod("getWindowLayoutComponent").invoke(extensions) ?: return false
            val accept = { info: Any? -> onChange(folds(info)) }
            val core = if (level >= 2) try { Class.forName("androidx.window.extensions.core.util.function.Consumer") } catch (e: ClassNotFoundException) { null } else null
            if (core != null) {
                // vendor API level 2+: addWindowLayoutInfoListener(@UiContext Context, core Consumer)
                val l = Proxy.newProxyInstance(core.classLoader, arrayOf(core)) { proxy, m, args ->
                    when (m.name) {
                        "accept" -> { accept(args?.getOrNull(0)); null }
                        "equals" -> proxy === args?.getOrNull(0)
                        "hashCode" -> System.identityHashCode(proxy)
                        "toString" -> "NNDisplayFeatures"
                        else -> null
                    }
                }
                c.javaClass.getMethod("addWindowLayoutInfoListener", android.content.Context::class.java, core).invoke(c, activity, l)
                listener = l
            } else {
                // vendor API level 1: addWindowLayoutInfoListener(Activity, java.util.function.Consumer)
                val l = java.util.function.Consumer<Any?> { accept(it) }
                c.javaClass.getMethod("addWindowLayoutInfoListener", Activity::class.java, java.util.function.Consumer::class.java).invoke(c, activity, l)
                listener = l
            }
            component = c
            observed = java.lang.ref.WeakReference(activity)
            Log.i("next-native", "display features: window extensions level $level")
            true
        } catch (e: ClassNotFoundException) {
            false
        } catch (e: Throwable) {
            Log.w("next-native", "display features: window extensions unusable: $e")
            false
        }
    }

    /** Stops reporting (the activity is destroyed: `ended`, when it is the one observed). */
    fun stop(ended: Activity? = null) {
        if (ended != null && observed?.get() !== ended) return
        val c = component ?: return
        val l = listener ?: return
        component = null
        listener = null
        try {
            val m = c.javaClass.methods.firstOrNull { it.name == "removeWindowLayoutInfoListener" && it.parameterTypes.size == 1 &&
                it.parameterTypes[0].isInstance(l) }
            m?.invoke(c, l)
        } catch (e: Throwable) {}
    }

    /** WindowLayoutInfo → its folding features (other display features are not folds). */
    private fun folds(info: Any?): List<Fold> {
        if (info == null) return emptyList()
        return try {
            val features = info.javaClass.getMethod("getDisplayFeatures").invoke(info) as? List<*> ?: return emptyList()
            features.mapNotNull { f ->
                if (f == null || f.javaClass.methods.none { it.name == "getState" }) return@mapNotNull null
                val bounds = f.javaClass.getMethod("getBounds").invoke(f) as Rect
                val type = f.javaClass.getMethod("getType").invoke(f) as Int
                val state = f.javaClass.getMethod("getState").invoke(f) as Int
                Fold(Rect(bounds), type == TYPE_HINGE, state == STATE_HALF_OPENED)
            }
        } catch (e: Throwable) {
            Log.w("next-native", "display features: unreadable: $e")
            emptyList()
        }
    }
}

// The native Lottie player (SPEC §4.9.3), the twin of ios/Lottie/NNLottieView.swift: render/NNLottieHost.kt hosts it,
// src/runtime/shims/lottie-player.js drives it. Compiled into the shell only for an app that depends on a Lottie engine
// (lottie-web, dotlottie-web or a package depending on one: src/cli/lottie.ts), with lottie-android's LottieDrawable in
// an ImageView (what it needs of okio and AndroidX, no AppCompat: src/cli/android/lottie.ts), as the splash's player.
//
// Size: while the box's height is auto, the width it is offered times the ratio (`natural` [w, h], a canvas's; else
// the animation's), its natural width when unconstrained; 0 × 0 before an animation by URL has loaded. Drawn by `fit`
// (contain, cover, fill, none), centered, clipped to the box; taps go to the element (not clickable).
//
// Play requests (`play` {from, to, at, loops, speed, events}): the drawable's range is the segment, its speed negative
// backwards, its repeat count `loops` (-1: INFINITE), resumed at `at`: it plays the rest of the cycle, then the loops
// (LottieValueAnimator's own). A wrap sends `loop` with `events`, the end `end`; a newer request, a pause or a seek
// drops the older one's (`playing`). A detached view pauses its drawable and resumes it when attached again (as
// LottieAnimationView does). Threads: `op` runs on nn-core (a JSON animation is parsed there, its numbers answered at
// once), the drawable lives on main; `frame` mirrors the drawn frame for nn-core's reads.

package dev.nextnative.lottie

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.content.Context
import android.content.res.Resources
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.ImageView
import com.airbnb.lottie.LottieComposition
import com.airbnb.lottie.LottieCompositionFactory
import com.airbnb.lottie.LottieDrawable
import dev.nextnative.render.NNLottiePlayer
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.util.zip.ZipInputStream
import kotlin.math.max
import kotlin.math.min

class NNLottieView(private val send: (Map<String, Any?>) -> Unit, private val resized: () -> Unit) : NNLottiePlayer {
    private val main = Handler(Looper.getMainLooper())
    private val lottie = LottieDrawable()
    private var view: Holder? = null // main
    /** The box's ratio while its height is auto (a canvas's), else null: the animation's. */
    @Volatile private var natural: FloatArray? = null
    @Volatile private var size = floatArrayOf(0f, 0f) // the animation's, CSS px
    @Volatile private var composition: LottieComposition? = null
    @Volatile private var frame = 0f
    @Volatile private var playing = false
    @Volatile private var released = false
    private var events = false // main
    @Volatile private var listensFrames = false
    private var loadSerial = 0 // nn-core
    /** The load by URL in flight (its thread's connection): `release` ends it. */
    @Volatile private var loading: HttpURLConnection? = null

    init {
        lottie.addAnimatorUpdateListener {
            val c = lottie.composition ?: return@addAnimatorUpdateListener
            frame = c.startFrame + lottie.progress * (c.endFrame - c.startFrame)
            if (listensFrames && playing) send(mapOf("type" to "frame", "frame" to frame.toDouble()))
        }
        lottie.addAnimatorListener(object : AnimatorListenerAdapter() {
            override fun onAnimationRepeat(animation: Animator) { if (playing && events) send(mapOf("type" to "loop", "frame" to frame.toDouble())) }
            override fun onAnimationEnd(animation: Animator) {
                if (!playing) return
                playing = false
                send(mapOf("type" to "end", "frame" to frame.toDouble()))
            }
        })
    }

    override fun view(context: Context): View = view ?: Holder(context).also { view = it; it.setImageDrawable(lottie); it.scaleType = scale }

    override fun release() {
        released = true
        loading?.disconnect() // a load by URL still waiting ends now (its thread held this player, its view and activity)
        main.post { lottie.pauseAnimation(); playing = false }
    }

    override fun op(args: Map<String, Any?>): Map<String, Any?> {
        when (args["do"]) {
            "load" -> return load(args)
            "play" -> {
                val from = num(args["from"]); val to = num(args["to"]); val at = if (args["at"] == null) from else num(args["at"])
                val loops = num(args["loops"]).toInt(); val speed = max(num(args["speed"], 1f), 0.0001f); val ev = args["events"] == true
                playing = true
                main.post { play(from, to, at, loops, speed, ev) }
            }
            "pause" -> { playing = false; main.post { lottie.pauseAnimation() }; return mapOf("frame" to frame.toDouble()) }
            "seek" -> {
                val f = num(args["frame"]); playing = false; frame = f
                main.post { lottie.pauseAnimation(); lottie.setMinAndMaxProgress(0f, 1f); seek(f) } // any frame, not only the segment's
            }
            "state" -> return mapOf("frame" to frame.toDouble(), "playing" to playing)
            "listen" -> listensFrames = args["frame"] == true
        }
        return emptyMap()
    }

    // ---- loading (nn-core; a URL on its own thread) -----------------------------------------------------------------

    private fun load(args: Map<String, Any?>): Map<String, Any?> {
        val n = args["natural"] as? List<*>
        natural = n?.takeIf { it.size == 2 }?.let { floatArrayOf(num(it[0]), num(it[1])) }?.takeIf { it[0] > 0 && it[1] > 0 }
        scale = when (args["fit"]) { "cover" -> ImageView.ScaleType.CENTER_CROP; "fill" -> ImageView.ScaleType.FIT_XY; "none" -> ImageView.ScaleType.CENTER; else -> ImageView.ScaleType.FIT_CENTER }
        val s = ++loadSerial
        (args["data"] as? String)?.let { text ->
            val c = LottieCompositionFactory.fromJsonStringSync(text, null).value ?: return mapOf("error" to "not a Lottie animation")
            show(c)
            return info(c)
        }
        val src = args["src"] as? String ?: return mapOf("error" to "no animation")
        Thread({
            var failure: String? = null
            val c = try {
                // the app's User-Agent; on the app's server its headers and the pin (SPEC §15), as pictures' (NNImages.http)
                val conn = dev.nextnative.app.NNHttp.open(src)
                dev.nextnative.render.NNImages.origin?.let { o -> if (src.startsWith("$o/")) for ((k, v) in dev.nextnative.app.NNRuntime.serverHeaders) conn.setRequestProperty(k, v) }
                // a server that never answers fails the load (no timeouts: the thread waited for the process's life)
                conn.connectTimeout = TIMEOUT_MS
                conn.readTimeout = TIMEOUT_MS
                loading = conn
                if (released) return@Thread
                try {
                    if (conn.responseCode >= 400) { failure = "HTTP ${conn.responseCode}"; null }
                    else {
                        val bytes = conn.inputStream.use { it.readBytes() }
                        val r = if (bytes.size > 1 && bytes[0] == 0x50.toByte() && bytes[1] == 0x4B.toByte()) LottieCompositionFactory.fromZipStreamSync(ZipInputStream(ByteArrayInputStream(bytes)), null)
                            else LottieCompositionFactory.fromJsonStringSync(String(bytes, Charsets.UTF_8), null)
                        r.exception?.let { failure = it.toString() }
                        r.value
                    }
                } finally { conn.disconnect(); if (loading === conn) loading = null }
            } catch (e: Exception) { failure = e.toString(); null }
            if (released || s != loadSerial) return@Thread
            if (c == null) { send(mapOf("type" to "error", "message" to (failure ?: "no animation in the file"))); return@Thread }
            show(c)
            send(info(c) + ("type" to "load"))
        }, "nn-lottie-load").start()
        return mapOf("pending" to true)
    }

    private fun show(c: LottieComposition) {
        composition = c
        val density = Resources.getSystem().displayMetrics.density
        size = floatArrayOf(c.bounds.width() / density, c.bounds.height() / density)
        frame = c.startFrame
        main.post {
            lottie.composition = c
            view?.let { it.setImageDrawable(null); it.setImageDrawable(lottie); it.requestLayout() } // its intrinsic size changed
            resized()
        }
    }

    private fun info(c: LottieComposition): Map<String, Any?> = mapOf("w" to size[0].toDouble(), "h" to size[1].toDouble(),
        "ip" to c.startFrame.toDouble(), "op" to op(c), "fr" to c.frameRate.toDouble(),
        "markers" to c.markers.map { mapOf("cm" to it.name, "tm" to it.startFrame.toDouble(), "dr" to it.durationFrames.toDouble()) })

    /** The file's `op`: lottie-android's parser keeps `op - 0.01` as the end frame (iOS: `op`). */
    private fun op(c: LottieComposition) = Math.round((c.endFrame + 0.01f) * 1000.0) / 1000.0

    // ---- playing (main) ---------------------------------------------------------------------------------------------

    private fun progress(c: LottieComposition, f: Float) = ((f - c.startFrame) / max(c.endFrame - c.startFrame, 1f)).coerceIn(0f, 1f)

    private fun seek(f: Float) { val c = lottie.composition ?: return; lottie.progress = progress(c, f) }

    private fun play(from: Float, to: Float, at: Float, loops: Int, speed: Float, ev: Boolean) {
        val c = lottie.composition ?: return
        events = ev
        lottie.pauseAnimation()
        lottie.setMinAndMaxProgress(progress(c, min(from, to)), progress(c, max(from, to)))
        lottie.repeatMode = LottieDrawable.RESTART
        lottie.repeatCount = if (loops < 0) LottieDrawable.INFINITE else loops
        lottie.speed = if (from > to) -speed else speed
        seek(at)
        playing = true
        lottie.resumeAnimation()
    }

    private var scale = ImageView.ScaleType.FIT_CENTER
        set(v) { field = v; main.post { view?.scaleType = v } }

    private fun num(v: Any?, default: Float = 0f): Float = (v as? Number)?.toFloat() ?: default

    private companion object { const val TIMEOUT_MS = 30_000 }

    /** The element's view: measured with the ratio, clipped; pauses its lottie while detached. */
    private inner class Holder(context: Context) : ImageView(context) {
        private var wasPlaying = false
        init { isClickable = false; isFocusable = false }

        override fun onDraw(canvas: android.graphics.Canvas) {
            canvas.save()
            canvas.clipRect(0, 0, width, height) // `cover` crops to the box, as the svg / canvas viewport does
            super.onDraw(canvas)
            canvas.restore()
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val n = natural ?: size
            if (n[0] <= 0f || n[1] <= 0f) return setMeasuredDimension(0, 0)
            val density = resources.displayMetrics.density
            val w = if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED) Math.round(n[0] * density) else MeasureSpec.getSize(widthMeasureSpec)
            setMeasuredDimension(w, Math.round(w * n[1] / n[0]))
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            if (wasPlaying && playing) lottie.resumeAnimation()
            wasPlaying = false
        }

        override fun onDetachedFromWindow() {
            if (lottie.isAnimating) { wasPlaying = true; lottie.pauseAnimation() }
            super.onDetachedFromWindow()
        }
    }
}

// glimm's band, natively: the "Glimm" module the glimm shim calls (src/runtime/shims/glimm.js
// ). The twin of ios/Runtime/Presentation/NNGlimmBand.swift.
//
// glimm 0.4.1 plays its WebGL band over the viewport around a navigation; this is its covered sweep (the path of
// browsers without View Transitions) above the activity's window: `cover` sweeps the band with the page's colour behind
// it (the curtain, a soft edge 6 % wide on the band's centre: glimm's mask) until the curtain covers the screen; the
// shim then navigates (NNNavigator shows the route without its slide while `covers`) and calls `reveal`: the band
// crosses again, the curtain uncovering the new page behind it, then the band fades (outroMs). `hide` lifts the curtain
// at once (the new page is late, as glimm's HOLD_MS), `cancel` removes everything. The band is glimm's fragment shader
// in AGSL (Android 13+; full-bleed: no feather, curve 0, span 1); the uniforms are glimm's. Before Android 13: a short
// cross-fade through the page's colour instead.

package dev.nextnative.render

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import dev.nextnative.app.NNNavigator
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNPromise
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

class NNGlimmModule : NNModule {
    @Suppress("UNCHECKED_CAST")
    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        when (method) {
            "cover" -> NNGlimmBand.cover(args.firstOrNull() as? Map<String, Any?> ?: emptyMap(), promise)
            "reveal" -> NNGlimmBand.reveal(promise)
            "hide" -> { NNGlimmBand.current?.hideCurtain(); promise.resolve(null) }
            "cancel" -> { NNGlimmBand.current?.finish(false); promise.resolve(null) }
            else -> promise.reject("E_NO_METHOD", "Glimm.$method does not exist")
        }
    }
}

class NNGlimmBand private constructor(context: Context, private val o: Map<String, Any?>) : View(context) {
    private enum class Phase { COVER, HOLD, REVEAL, OUTRO }
    private var phase = Phase.COVER
    private val shaded = shader != null
    private val curtain = Paint()
    private val band = Paint()
    private var curtainHidden = false
    private var surface = Color.WHITE
    private var promise: NNPromise? = null
    private var phaseStart = 0L
    private var phaseMs = 0.0
    private var from = 0.0 // the cover's starting progress (a sweep taking over one that was covering)
    private var progress = 0.0

    companion object {
        /** The curtain covers the screen: a navigation now shows its page without the slide (NNNavigator). */
        val covers: Boolean get() = current?.let { it.phase == Phase.HOLD && !it.curtainHidden } == true
        var current: NNGlimmBand? = null
            private set
        private val epoch = SystemClock.uptimeMillis()
        private val hueShift = Math.random().toFloat() * 0.4f // glimm's, once per controller
        private val shader: RuntimeShader? by lazy {
            if (Build.VERSION.SDK_INT >= 33) runCatching { RuntimeShader(SHADER) }.getOrNull() else null
        }

        fun cover(options: Map<String, Any?>, promise: NNPromise) {
            val activity = NNNavigator.activity ?: return promise.resolve(true)
            val root = activity.window.decorView as? ViewGroup ?: return promise.resolve(true)
            var start = 0.0
            current?.let { b ->
                // glimm's curtain.begin: a covered screen stays covered, a cover in the same direction goes on from there
                start = if (b.phase != Phase.COVER) 1.0 else if (b.o["direction"] == options["direction"]) b.progress else 0.0
                b.finish(false)
            }
            val b = NNGlimmBand(activity, options)
            current = b
            b.from = start
            b.promise = promise
            b.surface = NNNavigator.top?.canvasColor?.takeIf { it != 0 }?.let { it or (0xFF shl 24) } ?: Color.WHITE
            root.addView(b, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            b.begin(Phase.COVER, if (!b.shaded) 150.0 else b.number("sweepMs", 1100.0) * b.number("midpoint", 0.56) * (1 - start))
        }

        fun reveal(promise: NNPromise) {
            val b = current
            if (b == null || b.phase != Phase.HOLD) return promise.resolve(true)
            b.promise = promise
            b.begin(Phase.REVEAL, if (!b.shaded) 150.0 else b.number("sweepMs", 1100.0) * (1 - b.number("midpoint", 0.56)))
        }

        // glimm 0.4.1's FS (src/core/shader.ts) in AGSL, without the feather, curve and span (full-bleed defaults)
        private const val SHADER = """
uniform float2 uRes;
uniform float uTime;
uniform float uProgress;
uniform float uAlpha;
uniform float uBandTight;
uniform float uPosStart;
uniform float uPosEnd;
uniform float uHueShift;
uniform float uDirection;
uniform float uWaveAmount;
uniform float uRippleAmount;
uniform float uWaveSpeed;
uniform float uBrightness;
uniform float uSwellAmount;
uniform float3 uPalA;
uniform float3 uPalB;
uniform float3 uPalC;
uniform float3 uPalD;
float3 pal(float t) { return uPalA + uPalB * cos(6.28318530718 * (uPalC * t + uPalD)); }
half4 main(float2 fc) {
  float2 uv = float2(fc.x / uRes.x, 1.0 - fc.y / uRes.y); // GL's gl_FragCoord: origin bottom-left
  float axis = mix(uv.x, uv.y, uDirection);
  float cross = mix(uv.y, uv.x, uDirection);
  float pos = uPosStart + uProgress * (uPosEnd - uPosStart);
  float tw = uTime * uWaveSpeed;
  float waveX = sin(cross * 4.2 + tw * 0.08 + 0.3) * 0.004 * uWaveAmount;
  float d = (axis - pos) - waveX;
  float band = exp(-d * d * uBandTight);
  float dh = -2.0 * d * uBandTight * band;
  float2 slope = float2(mix(dh, 0.0, uDirection), mix(0.0, dh, uDirection));
  float3 N = normalize(float3(-slope.x * 0.18, slope.y * 0.18, 1.0));
  float behind = max(-d * sign(uPosEnd - uPosStart), 0.0);
  float trail = smoothstep(0.0, 0.08, behind) * (1.0 - smoothstep(0.12, 0.65, behind)) * 0.10;
  float focus = 4.0 * uProgress * (1.0 - uProgress);
  float halo = exp(-d * d * 2.5) * 0.05 * focus;
  float intensity = clamp(max(band, trail) + halo * (1.0 - band), 0.0, 1.0);
  float ripple = sin(cross * 12.0 + axis * 3.0 + tw * 0.40) * 0.015 * uRippleAmount;
  float t = N.x * 0.12 + N.y * 0.08 + axis * 0.90 + cross * 0.16 + ripple + uHueShift + uTime * 0.04;
  float3 col = (pal(t) * 0.50 + pal(t - 0.18) * 0.25 + pal(t + 0.18) * 0.25) * uBrightness;
  float3 H = normalize(normalize(float3(0.35, 0.55, 0.9)) + float3(0.0, 0.0, 1.0));
  float fresnel = pow(1.0 - clamp(N.z, 0.0, 1.0), 3.0);
  float spec = pow(clamp(dot(N, H), 0.0, 1.0), 80.0);
  float entry = mix(0.2, 1.0, focus);
  float bodyA = intensity * uAlpha * entry;
  float high = band * uAlpha * entry * uSwellAmount;
  float3 emit = (col * fresnel * 0.55 + float3(spec) * 1.1) * high;
  return half4(half3(col * bodyA + emit), half(min(bodyA + (fresnel * 0.4 + spec * 0.9) * high, 1.0)));
}
"""
    }

    init {
        isClickable = false
        isFocusable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun hideCurtain() { curtainHidden = true; invalidate() }

    /** Removes the band; its pending call resolves `completed`. */
    fun finish(completed: Boolean) {
        (parent as? ViewGroup)?.removeView(this)
        if (current === this) current = null
        val p = promise
        promise = null
        p?.resolve(completed)
    }

    private fun number(key: String, fallback: Double) = (o[key] as? Number)?.toDouble() ?: fallback

    private fun begin(next: Phase, ms: Double) {
        phase = next
        phaseStart = SystemClock.uptimeMillis()
        phaseMs = if (next == Phase.OUTRO) ms else max(80.0, ms) // (glimm's playSweep: at least 80 ms a pass)
        postInvalidateOnAnimation()
    }

    /** glimm's easing, sampled by the shim (65 values over 0..1), at `x`. */
    private fun eased(x: Double): Double {
        val table = o["easing"] as? List<*> ?: return x
        if (table.size < 2) return x
        val f = min(max(x, 0.0), 1.0) * (table.size - 1)
        val i = min(f.toInt(), table.size - 2)
        val a = (table[i] as? Number)?.toDouble() ?: 0.0
        val b = (table[i + 1] as? Number)?.toDouble() ?: 1.0
        return a + (b - a) * (f - i)
    }

    override fun onDraw(canvas: Canvas) {
        val raw = if (phaseMs <= 0) 1.0 else min(1.0, (SystemClock.uptimeMillis() - phaseStart) / phaseMs)
        val peak = min(max(number("peakAlpha", 1.0), 0.0), 1.5)
        var again = true
        when (phase) {
            Phase.COVER -> {
                progress = from + (1 - from) * eased(raw)
                draw(canvas, progress, true, progress, peak)
                if (raw >= 1) { // covered: the curtain holds, the band is gone; the shim navigates
                    phase = Phase.HOLD
                    again = false
                    invalidate()
                    val p = promise
                    promise = null
                    p?.resolve(true)
                }
            }
            Phase.HOLD -> { draw(canvas, 1.0, true, 0.0, 0.0); again = false }
            Phase.REVEAL -> {
                progress = eased(raw)
                draw(canvas, progress, false, progress, peak)
                if (raw >= 1) {
                    curtainHidden = true
                    begin(Phase.OUTRO, if (!shaded) 0.0 else number("outroMs", 220.0))
                }
            }
            Phase.OUTRO -> {
                val e = if (raw < 0.5) 4 * raw * raw * raw else 1 - (-2 * raw + 2).pow(3) / 2 // easeInOutCubic
                draw(canvas, 1.0, false, 1.0, peak * (1 - e))
                if (raw >= 1) { finish(true); again = false }
            }
        }
        if (again) postInvalidateOnAnimation()
    }

    /** The curtain's edge at `p` (glimm's covered sweep: (-0.2 + 1.4p) along the travel axis, 6 % soft), and the band. */
    private fun draw(canvas: Canvas, p: Double, covering: Boolean, bandProgress: Double, alpha: Double) {
        val w = width.toFloat()
        val h = height.toFloat()
        val direction = o["direction"] as? String ?: "ltr"
        if (!curtainHidden) {
            if (!shaded) { // the cross-fade: the curtain's opacity
                curtain.shader = null
                curtain.color = surface
                curtain.alpha = ((if (covering) p else 1 - p) * 255).toInt().coerceIn(0, 255)
                canvas.drawRect(0f, 0f, w, h, curtain)
            } else if (phase == Phase.HOLD) {
                curtain.shader = null
                curtain.color = surface
                canvas.drawRect(0f, 0f, w, h, curtain)
            } else {
                val edge = -0.2 + 1.4 * p
                val a = (edge - 0.03).toFloat()
                val b = (edge + 0.03).toFloat()
                // the gradient between the soft edge's two ends, the colours clamped beyond them
                val (x0, y0, x1, y1) = when (direction) {
                    "rtl" -> listOf(w * (1 - a), 0f, w * (1 - b), 0f)
                    "ttb" -> listOf(0f, h * a, 0f, h * b)
                    "btt" -> listOf(0f, h * (1 - a), 0f, h * (1 - b))
                    else -> listOf(w * a, 0f, w * b, 0f)
                }
                val clear = surface and 0x00FFFFFF
                curtain.color = Color.BLACK
                curtain.shader = LinearGradient(x0, y0, x1, y1, if (covering) surface else clear, if (covering) clear else surface,
                    Shader.TileMode.CLAMP)
                canvas.drawRect(0f, 0f, w, h, curtain)
            }
        }
        val s = shader ?: return
        if (alpha <= 0 || w <= 0 || h <= 0) return
        val (axis, start, end) = when (direction) { // glimm's dirToUniforms (overscan 0.2)
            "rtl" -> Triple(0f, 1.2f, -0.2f)
            "ttb" -> Triple(1f, 1.2f, -0.2f)
            "btt" -> Triple(1f, -0.2f, 1.2f)
            else -> Triple(0f, -0.2f, 1.2f)
        }
        val clamp = { k: String, d: Double, lo: Double, hi: Double -> min(max(number(k, d), lo), hi).toFloat() }
        s.setFloatUniform("uRes", w, h)
        s.setFloatUniform("uTime", (SystemClock.uptimeMillis() - epoch) / 1000f)
        s.setFloatUniform("uProgress", bandProgress.toFloat())
        s.setFloatUniform("uAlpha", alpha.toFloat())
        s.setFloatUniform("uBandTight", clamp("bandTight", 14.0, 0.1, 200.0))
        s.setFloatUniform("uPosStart", start)
        s.setFloatUniform("uPosEnd", end)
        s.setFloatUniform("uHueShift", hueShift)
        s.setFloatUniform("uDirection", axis)
        s.setFloatUniform("uWaveAmount", clamp("waveAmount", 0.0, 0.0, 2.0))
        s.setFloatUniform("uRippleAmount", clamp("rippleAmount", 1.0, 0.0, 2.0))
        s.setFloatUniform("uWaveSpeed", clamp("waveSpeed", 1.0, 0.0, 3.0))
        s.setFloatUniform("uBrightness", clamp("brightness", 1.0, 0.0, 1.5))
        s.setFloatUniform("uSwellAmount", clamp("swellAmount", 0.55, 0.0, 1.0))
        val palette = o["palette"] as? Map<*, *>
        for ((k, u) in listOf("a" to "uPalA", "b" to "uPalB", "c" to "uPalC", "d" to "uPalD")) {
            val v = palette?.get(k) as? List<*>
            val c = FloatArray(3) { (v?.getOrNull(it) as? Number)?.toFloat() ?: 0.5f }
            s.setFloatUniform(u, c[0], c[1], c[2])
        }
        band.shader = s
        canvas.drawRect(0f, 0f, w, h, band)
    }
}

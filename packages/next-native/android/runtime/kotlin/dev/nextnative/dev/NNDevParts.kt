// What the dev button and its menu are made of (debug builds only), the twin of ios/Runtime/Dev/NNDevParts.swift: the
// mark (next-native's logo, a stroke that draws itself while next dev compiles), a surface (Material, its colours the
// system's), a tool (icon + label, ripple and on states), the list of the screen's issues, and the stage they are in,
// which animates from one layout to the next. Framework views only; main thread.

package dev.nextnative.dev

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.content.res.Resources
import android.os.Build
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.animation.Interpolator
import android.view.animation.LinearInterpolator
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import dev.nextnative.render.NNSVGPath
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** The colours: the system's (Android 12+), or neutral ones. */
class NNDevColors(context: Context) {
    val dark = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    private fun system(id: Int, fallback: Int, c: Context) = if (Build.VERSION.SDK_INT >= 31) c.getColor(id) else fallback
    val surface = if (dark) system(android.R.color.system_neutral1_800, 0xFF262522.toInt(), context)
        else system(android.R.color.system_neutral1_10, 0xFFFBFAF7.toInt(), context)
    val ink = if (dark) 0xFFF3F1EA.toInt() else 0xFF15140F.toInt()
    val muted = alpha(ink, 0.64f)
    val fill = alpha(ink, 0.08f)
    val line = alpha(ink, 0.14f)
    val accent = if (dark) system(android.R.color.system_accent1_200, 0xFFA8C7FA.toInt(), context) else system(android.R.color.system_accent1_600, 0xFF0B57D0.toInt(), context)
    val onAccent = if (dark) system(android.R.color.system_accent1_900, 0xFF062E6F.toInt(), context) else Color.WHITE
    val red = if (dark) 0xFFFF6B64.toInt() else 0xFFC5221F.toInt()
    val amber = if (dark) 0xFFFFB74D.toInt() else 0xFFB26A00.toInt()
    companion object {
        const val errorSurface = 0xFFC5221F.toInt()
        fun alpha(c: Int, a: Float) = Color.argb((a * 255).toInt(), Color.red(c), Color.green(c), Color.blue(c))
    }
}

/** A spring from 0 to 1 over the animation's time (`bounce` 0: critically damped). */
class NNDevSpring(private val bounce: Float) : Interpolator {
    override fun getInterpolation(t: Float): Float {
        val z = 1.0 - bounce
        val w = 2 * PI * 1.25 // (settled at t = 1)
        if (t >= 1f) return 1f
        if (z >= 1.0) return (1 - exp(-w * t) * (1 + w * t)).toFloat()
        val d = w * sqrt(1 - z * z)
        return (1 - exp(-z * w * t) * (cos(d * t) + z * w / d * kotlin.math.sin(d * t))).toFloat()
    }
}

/** Measured and laid out at (`l`, `t`), `w` × `h` px: the dev tools place their views themselves. */
fun View.put(l: Float, t: Float, w: Float, h: Float) {
    val iw = max(0, Math.round(w)); val ih = max(0, Math.round(h))
    measure(View.MeasureSpec.makeMeasureSpec(iw, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(ih, View.MeasureSpec.EXACTLY))
    layout(Math.round(l), Math.round(t), Math.round(l) + iw, Math.round(t) + ih)
}

/** A group whose children are put by hand. */
open class NNDevGroup(context: Context) : ViewGroup(context) {
    override fun onMeasure(w: Int, h: Int) = setMeasuredDimension(MeasureSpec.getSize(w), MeasureSpec.getSize(h))
    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {}
}

/** Over the app's content; touches pass through except on the tools. [animate] runs a layout and moves the surfaces and
 *  what is right in them from where they are to where it puts them (position, size, corner radius, alpha, scale). */
class NNDevStage(context: Context) : NNDevGroup(context) {
    var onPlace: (() -> Unit)? = null
    var onColors: (() -> Unit)? = null

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) { onPlace?.invoke() }
    override fun onConfigurationChanged(c: Configuration?) { super.onConfigurationChanged(c); onColors?.invoke() }

    private class Snap(val v: View) {
        val l = v.left.toFloat(); val t = v.top.toFloat(); val w = v.width.toFloat(); val h = v.height.toFloat()
        val alpha = v.alpha; val scale = v.scaleX; val rotation = v.rotation; val tx = v.translationX; val ty = v.translationY
        val radius = (v as? NNDevSurface)?.radius ?: 0f
    }

    private fun snaps(): List<Snap> {
        val out = ArrayList<Snap>()
        for (i in 0 until childCount) {
            val s = getChildAt(i)
            if (s.visibility == GONE) continue
            out.add(Snap(s))
            if (s is NNDevSurface) for (j in 0 until s.content.childCount) out.add(Snap(s.content.getChildAt(j)))
            if (s is NNDevSurface) out.addAll(s.over.map { Snap(it) })
        }
        return out
    }

    private var running: ValueAnimator? = null
    private var done: (() -> Unit)? = null
    val isAnimating: Boolean get() = running != null

    fun animate(ms: Long, bounce: Float, done: (() -> Unit)? = null, body: () -> Unit) {
        val from = snaps().associateBy { it.v }
        running?.let { running = null; it.cancel() }
        this.done = done
        body()
        if (!isAttachedToWindow || !ValueAnimator.areAnimatorsEnabled()) { this.done = null; done?.invoke(); return }
        val to = snaps().filter { from.containsKey(it.v) }
        fun apply(f: Float) {
            val k = f.coerceIn(0f, 1f)
            for (b in to) {
                val a = from[b.v] ?: continue
                fun mix(x: Float, y: Float) = x + (y - x) * f
                (b.v as? NNDevSurface)?.radius = max(0f, mix(a.radius, b.radius))
                val text = b.v is TextView // (its size at once: an ellipsis would come and go)
                b.v.put(mix(a.l, b.l), mix(a.t, b.t), if (text) b.w else max(0f, mix(a.w, b.w)), if (text) b.h else max(0f, mix(a.h, b.h)))
                b.v.alpha = a.alpha + (b.alpha - a.alpha) * k
                if (b.v !is NNDevSurface) { b.v.scaleX = mix(a.scale, b.scale); b.v.scaleY = b.v.scaleX } // (a surface's scale is its press's)
                b.v.rotation = mix(a.rotation, b.rotation)
                b.v.translationX = mix(a.tx, b.tx); b.v.translationY = mix(a.ty, b.ty)
            }
        }
        apply(0f)
        running = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = ms
            interpolator = NNDevSpring(bounce)
            addUpdateListener { if (running === it) apply(it.animatedValue as Float) }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(a: Animator) {
                    if (running !== a) return
                    running = null
                    apply(1f)
                    this@NNDevStage.done.also { this@NNDevStage.done = null }?.invoke()
                }
            })
            start()
        }
    }

    /** A layout while one animates: the animation goes on to it. */
    fun settle(body: () -> Unit) { if (isAnimating) animate(260, 0f, done, body) else body() }
}

/** A floating surface; `content` is clipped to its shape, `over` (the badge) is not. */
class NNDevSurface(context: Context) : NNDevGroup(context) {
    private val shape = GradientDrawable()
    val content = object : NNDevGroup(context) {
        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {}
    }
    val over = ArrayList<View>()
    /** A press's scale (its own animator: a layout that animates meanwhile leaves it alone). */
    private var press = 1f
        set(v) { field = v; scaleX = v; scaleY = v }
    private var pressing: ValueAnimator? = null
    fun press(to: Float, ms: Long, bounce: Float, from: Float = press) {
        pressing?.cancel()
        if (!ValueAnimator.areAnimatorsEnabled()) { press = to; return }
        pressing = ValueAnimator.ofFloat(from, to).apply { duration = ms; interpolator = NNDevSpring(bounce); addUpdateListener { press = it.animatedValue as Float }; start() }
    }
    var colors = NNDevColors(context)
        private set
    var error = false
        set(v) { field = v; paint() }
    /** What is drawn on it. */
    val ink: Int get() = if (error) Color.WHITE else colors.ink
    var radius = 0f
        set(v) {
            field = v
            shape.cornerRadius = v
            invalidateOutline()
            content.invalidateOutline()
        }

    init {
        background = shape
        clipChildren = false
        elevation = 6 * resources.displayMetrics.density
        isClickable = true // touches on it stay on it
        val round = object : ViewOutlineProvider() {
            override fun getOutline(v: View, o: Outline) = o.setRoundRect(0, 0, v.width, v.height, min(radius, min(v.width, v.height) / 2f))
        }
        outlineProvider = round
        content.outlineProvider = round
        content.clipToOutline = true
        addView(content)
        paint()
    }

    fun paint() {
        colors = NNDevColors(context)
        shape.setColor(if (error) NNDevColors.errorSurface else colors.surface)
        shape.setStroke(max(1, (0.5f * resources.displayMetrics.density).toInt()), if (error) 0 else colors.line)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = content.put(0f, 0f, (r - l).toFloat(), (b - t).toFloat())

    fun place(f: RectF, r: Float) {
        radius = r
        put(f.left, f.top, f.width(), f.height())
    }
}

/** The next-native mark: one stroke, an N run twice (viewBox 0 0 612 325). `drawing`: the stroke draws itself, again and
 *  again, over a faint track. */
class NNDevMark(context: Context) : View(context) {
    companion object { const val ASPECT = 325f / 612f }
    private val full = Path()
    private val part = Path()
    private val measure = PathMeasure()
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private var from = 0f
    private var to = 1f
    private var animator: ValueAnimator? = null
    var color = Color.WHITE
        set(v) { field = v; invalidate() }

    var drawing = false
        set(v) {
            if (v == field) return
            field = v
            animator?.cancel()
            animator = null
            from = 0f
            to = 1f
            if (isAttachedToWindow) run()
            invalidate()
        }

    private fun run() {
        if (!ValueAnimator.areAnimatorsEnabled()) return
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            interpolator = LinearInterpolator()
            fun ease(x: Float): Float { val k = x.coerceIn(0f, 1f); return k * k * (3 - 2 * k) }
            if (drawing) { // drawn, held a moment, undrawn from its start
                duration = 1500
                repeatCount = ValueAnimator.INFINITE
                addUpdateListener { val t = it.animatedValue as Float; to = ease(t / 0.5f); from = ease((t - 0.6f) / 0.4f); invalidate() }
            } else { // whole again, drawn once more
                duration = 300
                addUpdateListener { to = ease(it.animatedValue as Float); from = 0f; invalidate() }
            }
            start()
        }
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); if (drawing) run() }
    override fun onDetachedFromWindow() { super.onDetachedFromWindow(); animator?.cancel(); animator = null; from = 0f; to = 1f }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        val k = w / 612f
        full.reset()
        full.moveTo(40 * k, 285 * k)
        for ((x, y) in listOf(40 to 40, 305 to 285, 305 to 40, 572 to 285, 572 to 40)) full.lineTo(x * k, y * k)
        pen.strokeWidth = 80 * k
        measure.setPath(full, false)
    }

    override fun onDraw(canvas: Canvas) {
        pen.color = color
        if (drawing) { pen.alpha = 56; canvas.drawPath(full, pen); pen.color = color }
        if (from <= 0f && to >= 1f) return canvas.drawPath(full, pen)
        if (to <= from) return
        part.rewind()
        measure.getSegment(from * measure.length, to * measure.length, part, true)
        part.rLineTo(0f, 0f)
        canvas.drawPath(part, pen)
    }
}

/**
 * The dev tools' icons: Hugeicons' free set, stroke rounded (github.com/hugeicons, @hugeicons/core-free-icons 4.4.0),
 * as path data in its 24 x 24 box. The Swift twin (ios/Runtime/Dev/NNDevParts.swift) has the same text. Its licence:
 *
 * MIT License. Copyright (c) 2025 Hugeicons
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
 * persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
 * Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 * `px` square, every icon with the one weight of 1.5 dp whatever its size.
 */
class NNDevIcon(name: String, private val px: Int, color: Int) : Drawable() {
    private val path = NNSVGPath.parse(PATHS.getValue(name))
    private val density = Resources.getSystem().displayMetrics.density
    private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND; this.color = color }
    override fun getIntrinsicWidth() = px
    override fun getIntrinsicHeight() = px
    override fun setAlpha(a: Int) { p.alpha = a }
    override fun setColorFilter(f: ColorFilter?) { p.colorFilter = f }
    @Deprecated("") override fun getOpacity() = PixelFormat.TRANSLUCENT

    override fun draw(canvas: Canvas) {
        val s = canvas.save()
        val k = bounds.width() / 24f
        canvas.translate(bounds.left.toFloat(), bounds.top.toFloat())
        canvas.scale(k, k)
        p.strokeWidth = 1.5f * density / k
        canvas.drawPath(path, p)
        canvas.restoreToCount(s)
    }

    private companion object {
        val PATHS = mapOf(
            "highlight" to // SquareDashed
                "M6.29219 2.75143C5.25295 2.94471 4.4881 3.28657 3.88343 3.89124C3.27876 4.49591 2.93689 5.26076 2.74361 6.3" +
                "M17.6922 2.75143C18.7314 2.94471 19.4963 3.28657 20.1009 3.89124C20.7056 4.49591 21.0475 5.26076 21.2408 6.3" +
                "M13.8922 2.50495C13.3078 2.5 12.6761 2.5 11.9922 2.5C11.3083 2.5 10.6766 2.5 10.0922 2.50495M21.4872 10.1" +
                "C21.4922 10.6844 21.4922 11.3161 21.4922 12C21.4922 12.6839 21.4922 13.3156 21.4872 13.9001M2.49714 10.1" +
                "C2.49219 10.6844 2.49219 11.3161 2.49219 12C2.49219 12.6839 2.49219 13.3156 2.49714 13.9001M2.74361 17.7" +
                "C2.93689 18.7392 3.27876 19.5041 3.88343 20.1088C4.4881 20.7134 5.25295 21.0553 6.29219 21.2486M21.2408 17.7" +
                "C21.0475 18.7392 20.7056 19.5041 20.1009 20.1088C19.4963 20.7134 18.7314 21.0553 17.6922 21.2486M13.8922 21.495" +
                "C13.3078 21.5 12.6761 21.5 11.9922 21.5C11.3083 21.5 10.6767 21.5 10.0923 21.495",
            "inspect" to // CursorInWindow
                "M15.7793 12.9054L19.1313 14.2171C21.0646 14.9736 22.0313 15.3518 21.9992 15.9518" +
                "C21.9672 16.5519 20.9583 16.827 18.9407 17.3773C18.34 17.5411 18.0396 17.6231 17.8313 17.8313" +
                "C17.623 18.0396 17.5411 18.3399 17.3772 18.9407C16.827 20.9583 16.5518 21.9672 15.9518 21.9992" +
                "C15.3518 22.0313 14.9736 21.0646 14.217 19.1313L12.9054 15.7793C12.1134 13.7552 11.7173 12.7431 12.2302 12.2302" +
                "C12.7431 11.7173 13.7552 12.1134 15.7793 12.9054ZM21 11V8C21 5.17157 21 3.75736 20.1213 2.87868" +
                "C19.2426 2 17.8284 2 15 2H8C5.17157 2 3.75736 2 2.87868 2.87868C2 3.75736 2 5.17157 2 8V13" +
                "C2 15.8284 2 17.2426 2.87868 18.1213C3.75736 19 5.17157 19 8 19H10M2 6H21",
            "fps" to "M2 13H6L9 4L14 20L17 11H22",
            "reload" to // Refresh01
                "M20.4879 15C19.2524 18.4956 15.9187 21 12 21C7.02943 21 3 16.9706 3 12C3 7.02943 7.02943 3 12 3" +
                "C15.7292 3 18.9286 5.26806 20.2941 8.5M15 9H18C19.4142 9 20.1213 9 20.5607 8.56066C21 8.12132 21 7.41421 21 6V3",
            "home" to // Home01 (Next Native Go's "Go home")
                "M15 17C14.2005 17.6224 13.1502 18 12 18C10.8498 18 9.79952 17.6224 9 17M2.35139 13.2135" +
                "C1.99837 10.9162 1.82186 9.76763 2.25617 8.74938C2.69047 7.73112 3.65403 7.03443 5.58114 5.64106L7.02099 4.6" +
                "C9.41829 2.86667 10.617 2 12.0002 2C13.3834 2 14.582 2.86667 16.9793 4.6L18.4192 5.64106" +
                "C20.3463 7.03443 21.3098 7.73112 21.7441 8.74938C22.1784 9.76763 22.0019 10.9162 21.6489 13.2135L21.3478 15.1724" +
                "C20.8474 18.4289 20.5972 20.0572 19.4292 21.0286C18.2613 22 16.5538 22 13.139 22H10.8614" +
                "C7.44652 22 5.73909 22 4.57118 21.0286C3.40327 20.0572 3.15305 18.4289 2.65261 15.1724L2.35139 13.2135Z",
            "close" to // Cancel01
                "M18.9991 19L5 5.00098M19 5L5.00092 18.999",
            "parent" to // ArrowUp02
                "M12 5.5V19M18 11C18 11 13.5811 5.00001 12 5C10.4188 4.99999 6 11 6 11",
            "source" to // SourceCode
                "M17 8L18.8398 9.85008C19.6133 10.6279 20 11.0168 20 11.5C20 11.9832 19.6133 12.3721 18.8398 13.1499L17 15M7 8" +
                "L5.16019 9.85008C4.38673 10.6279 4 11.0168 4 11.5C4 11.9832 4.38673 12.3721 5.16019 13.1499L7 15M14.5 4L9.5 20",
            "copy" to // Copy01
                "M7.5 14.5C7.5 11.2002 7.5 9.55025 8.52513 8.52513C9.55025 7.5 11.2002 7.5 14.5 7.5" +
                "C17.7998 7.5 19.4497 7.5 20.4749 8.52513C21.5 9.55025 21.5 11.2002 21.5 14.5" +
                "C21.5 17.7998 21.5 19.4497 20.4749 20.4749C19.4497 21.5 17.7998 21.5 14.5 21.5" +
                "C11.2002 21.5 9.55025 21.5 8.52513 20.4749C7.5 19.4497 7.5 17.7998 7.5 14.5ZM7.5 16.5" +
                "C6.10355 16.5 5.40533 16.5 4.84402 16.3036C3.83866 15.9518 3.0482 15.1613 2.69641 14.156" +
                "C2.5 13.5947 2.5 12.8964 2.5 11.5V9.5C2.5 6.20017 2.5 4.55025 3.52513 3.52513C4.55025 2.5 6.20017 2.5 9.5 2.5" +
                "H11.5C12.8964 2.5 13.5947 2.5 14.156 2.69641C15.1613 3.0482 15.9518 3.83866 16.3036 4.84402" +
                "C16.5 5.40533 16.5 6.10355 16.5 7.5",
            "copied" to // Tick02
                "M5 14L8.5 17.5L19 6.5",
            "error" to // AlertCircle
                "M22 12C22 17.5228 17.5228 22 12 22C6.4772 22 2 17.5228 2 12C2 6.4772 6.4772 2 12 2C17.5228 2 22 6.4772 22 12Z" +
                "M12 8V12M12.125 15.75H12M12.25 15.75C12.25 15.8881 12.1381 16 12 16C11.8619 16 11.75 15.8881 11.75 15.75" +
                "C11.75 15.6119 11.8619 15.5 12 15.5C12.1381 15.5 12.25 15.6119 12.25 15.75Z",
            "hint" to // Bulb
                "M17.2916 16C18.9525 14.5341 20 12.3894 20 10C20 5.58173 16.4182 2 12 2C7.58173 2 4 5.58173 4 10" +
                "C4 12.3894 5.04751 14.5341 6.70836 16M12 11V16M8.5 19H15.5M10 22H14",
            "web" to // Globe02
                "M22 12C22 17.5228 17.5228 22 12 22C6.4772 22 2 17.5228 2 12C2 6.4772 6.4772 2 12 2C17.5228 2 22 6.4772 22 12Z" +
                "M8 12C8 18 12 22 12 22C12 22 16 18 16 12C16 6 12 2 12 2C12 2 8 6 8 12ZM21 15H3M21 9H3",
            "chevron" to // ArrowRight01
                "M9.00005 6C9.00005 6 15 10.4189 15 12C15 13.5812 9 18 9 18",
        )
    }
}

/** One of the dev tools, as the menu shows it. */
data class NNDevTool(val id: String, val title: String, val on: Boolean = false)

/** A tool's tile: its icon over its label. On it is filled. */
class NNDevToolView(context: Context, var tool: NNDevTool) : NNDevGroup(context) {
    private val d = resources.displayMetrics.density
    private val fill = View(context)
    private val icon = View(context)
    private val title = TextView(context).apply { isSingleLine = true; ellipsize = TextUtils.TruncateAt.END; includeFontPadding = false }
    var onTap: (() -> Unit)? = null

    init {
        clipChildren = false
        title.textSize = 11f
        title.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        title.gravity = Gravity.CENTER
        for (v in listOf(fill, icon, title)) { v.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO; addView(v) }
        isClickable = true
        isFocusable = true
        setOnClickListener {
            performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY)
            if (tool.id == "reload") { icon.rotation = 0f; icon.animate().rotation(360f).setDuration(500).setInterpolator(NNDevSpring(0.1f)).start() }
            onTap?.invoke()
        }
        update(tool)
    }

    override fun getAccessibilityClassName(): CharSequence = "android.widget.Button"

    fun update(t: NNDevTool) {
        tool = t
        val c = NNDevColors(context)
        val ink = if (t.on) c.onAccent else c.ink
        icon.background = NNDevIcon(t.id, (22 * d).toInt(), ink)
        title.text = t.title
        title.setTextColor(ink)
        val base = GradientDrawable().apply { cornerRadius = 18 * d; setColor(if (t.on) c.accent else c.fill) }
        val mask = GradientDrawable().apply { cornerRadius = 18 * d; setColor(Color.WHITE) }
        fill.background = RippleDrawable(ColorStateList.valueOf(NNDevColors.alpha(ink, 0.18f)), base, mask)
        contentDescription = t.title
        isSelected = t.on
        if (Build.VERSION.SDK_INT >= 30) stateDescription = if (t.on) "On" else null
    }

    override fun setPressed(pressed: Boolean) {
        if (pressed == isPressed) return
        super.setPressed(pressed)
        fill.isPressed = pressed
        animate().scaleX(if (pressed) 0.94f else 1f).scaleY(if (pressed) 0.94f else 1f).setDuration(if (pressed) 90 else 320).setInterpolator(NNDevSpring(if (pressed) 0f else 0.4f)).start()
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val w = (r - l).toFloat(); val h = (b - t).toFloat(); val i = 22 * d
        fill.put(0f, 0f, w, h)
        icon.put(w / 2 - i / 2, h / 2 - 23 * d, i, i)
        title.put(2 * d, h / 2 + 4 * d, w - 4 * d, 16 * d)
    }
}

/** How many issues the screen has. */
class NNDevBadge(context: Context) : TextView(context) {
    private val d = resources.displayMetrics.density
    private val shape = GradientDrawable().apply { cornerRadius = 8.5f * d }
    init { textSize = 10.5f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER; includeFontPadding = false; background = shape; visibility = GONE }
    fun set(count: Int, color: Int, ink: Int) {
        visibility = if (count == 0) GONE else VISIBLE
        text = if (count > 99) "99+" else "$count"
        shape.setColor(color)
        setTextColor(ink)
    }
    fun wanted(): Float = max(17 * d, paint.measureText(text.toString()) + 9 * d)
}

/** The screen's issues: errors (a tap: Next's overlay for it again), notices, hints, web islands with why; scrolls past
 *  its room. */
class NNDevIssues(context: Context) : ScrollView(context) {
    private val d = resources.displayMetrics.density
    private val list = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    var onError: (() -> Unit)? = null
    init { addView(list, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)); isVerticalScrollBarEnabled = false }

    // (its parents do not clip: the tools' presses reach out)
    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) { super.onSizeChanged(w, h, ow, oh); clipBounds = android.graphics.Rect(0, 0, w, h) }

    /** The height its rows take at `width`. */
    fun wanted(width: Float): Float {
        list.measure(MeasureSpec.makeMeasureSpec(width.toInt(), MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
        return list.measuredHeight.toFloat()
    }

    fun show(o: NNDevOverlay) {
        val c = NNDevColors(context)
        list.removeAllViews()
        fun text(s: CharSequence, size: Float, color: Int, lines: Int = 100) = TextView(context).apply { text = s; textSize = size; setTextColor(color); maxLines = lines; ellipsize = TextUtils.TruncateAt.END }
        if (o.count == 0 && o.entries.isEmpty()) list.addView(text("No issues on this screen", 13f, c.muted).apply { gravity = Gravity.CENTER; setPadding(0, (8 * d).toInt(), 0, (8 * d).toInt()) })
        fun row(icon: String, tint: Int, title: String, message: String, tap: (() -> Unit)? = null) {
            val r = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                val base = GradientDrawable().apply { cornerRadius = 16 * d; setColor(NNDevColors.alpha(c.ink, 0.06f)) }
                background = if (tap == null) base else RippleDrawable(ColorStateList.valueOf(NNDevColors.alpha(c.ink, 0.16f)), base, base)
                val p = (10 * d).toInt()
                setPadding(p, p, p, p)
                if (tap != null) setOnClickListener { tap() }
            }
            r.addView(View(context).apply { background = NNDevIcon(icon, (18 * d).toInt(), tint) }, LinearLayout.LayoutParams((18 * d).toInt(), (18 * d).toInt()).apply { topMargin = (1 * d).toInt() })
            r.addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(text(title, 13.5f, c.ink, 2).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) })
                addView(text(message, 11f, c.muted, 12).apply { typeface = Typeface.MONOSPACE })
            }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = (10 * d).toInt() })
            if (tap != null) r.addView(View(context).apply { background = NNDevIcon("chevron", (16 * d).toInt(), c.muted) }, LinearLayout.LayoutParams((16 * d).toInt(), (16 * d).toInt()).apply { gravity = Gravity.CENTER_VERTICAL })
            list.addView(r, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { if (list.childCount > 0) topMargin = (6 * d).toInt() })
        }
        for (e in o.entries) if (e.kind == NNDevOverlay.Kind.NOTICE) row("hint", c.accent, e.title, e.message) else row("error", c.red, e.title, e.message) { onError?.invoke() }
        for (h in o.hints) row("hint", c.amber, h.title, h.message)
        for (i in o.islands.take(8)) row("web", c.accent, i.name, i.why)
        if (o.islands.isNotEmpty()) list.addView(text((if (o.islands.size > 8) "+${o.islands.size - 8} more (dev log). " else "") +
            "Web islands are WebViews. Add \"use web\" to say so, or a .native.tsx variant to keep one native.", 11f, c.muted).apply { setPadding((4 * d).toInt(), (8 * d).toInt(), (4 * d).toInt(), (2 * d).toInt()) })
    }
}

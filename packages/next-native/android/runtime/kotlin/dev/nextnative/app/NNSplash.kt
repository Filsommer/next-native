// The splash after the system's (SPEC §4.12), the twin of ios/Runtime/App/NNSplash.swift. The system splash is the
// theme's (Android 12+'s SplashScreen of nn_splash_background and nn_splash_icon; API 29–30 start on the window
// background nn_splash_window: build-direct.mjs themesXml, src/cli/splash.ts) and ends with the first frame, the
// prerendered page. When the app wants more (the `nn_splash` string resource: `until=content`, an animation, an exit):
//   * Android 12+ without an intro file or a Splash.Root: the system's own splash view is kept (setOnExitAnimationListener)
//     until the launch route's content is ready (`timeout` at most), its animated icon running, then it leaves (`fade`,
//     `zoom`); nothing to match, it is the same view;
//   * else the activity's container gets an overlay in the first frame drawn from the same resources (the colour, the
//     image at the same dp size in the window's middle), which plays the intro from its first frame (an animated image
//     on ImageDecoder, a video on MediaPlayer, a Lottie JSON when the app links lottie-android:
//     android/splash/NNSplashLottie.kt), waits as iOS's and leaves the same way. A `<Splash.Root>` (next-native/splash) of
//     the first page is lifted into it at the first mount: its box view moves there (the fixed layer's later child
//     lists leave it out: NNBoxView.setBoxChildren), its CSS animations running, over everything until its animation
//     ends, the content is ready or `Splash.done()` is called. After that Splash.Root renders nothing. An app whose
//     module map has Splash.Root gets the overlay from onCreate (`root=1`): the system splash hands over to the same
//     picture (else it cross-fades onto an overlay made at the first mount, without the logo), the logo stays until the
//     first frame is shown, and the root's CSS animations restart when they are first seen: the first frame, or the
//     system splash's hand-over if that comes later (under load, ~0.1-0.5 s: they had run under it).
// A launch whose route the bundle lacks (NNLaunch.awaitsServer: its first frame is the route's waiting state, the
// pre-draw hold no longer waits on the network) holds the splash for any app until the route paints (`holdsPaint`,
//): its first rows, the page, the page kept from an earlier session offline or its
// error page; a spinner under the image after 0.6 s; PAINT_DEADLINE_MS at most, then the error page in the splash's
// colours, retried as any; system bar icons readable on the splash's colour meanwhile. iOS's twin.

package dev.nextnative.app

import android.app.Activity
import android.content.Context
import android.graphics.SurfaceTexture
import android.graphics.drawable.Animatable2
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.render.NNBoxView

/** An intro player (ImageDecoder, MediaPlayer, Lottie): shows its first frame once created, plays once, keeps its last. */
interface NNSplashPlayer {
    val view: View
    fun play(done: () -> Unit)
}

object NNSplash {
    class Settings(val until: String, val exit: String, val timeoutMs: Double, val animation: String?, val animationWidth: Float,
                   val imageWidth: Float, val imageHeight: Float, val root: Boolean)

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var overlay: Overlay? = null
    /** An overlay is up (renders tell it when content is shown: NNNavigator.show). */
    val waitsForContent: Boolean get() = overlay != null
    /** A Splash.Root was taken (or the splash is over): later renders leave it out (nn-core reads it). */
    @Volatile @JvmStatic var rootTaken = false
    /** The Splash.Root element of the first page (nn-core: NNTreeRenderer), lifted at the first mount (main). */
    @Volatile @JvmStatic var pendingRoot: Pair<NNElement, NNDocument>? = null
    /** The lifted Splash.Root's view: the fixed layer's child lists leave it out (NNBoxView.setBoxChildren). */
    @Volatile @JvmStatic var lifted: View? = null

    private fun res(c: Context, name: String, type: String) = c.resources.getIdentifier(name, type, c.packageName)

    /** The `nn_splash` resource ("until=content;timeout=3000;exit=fade;…"): an app with an overlay has it. */
    fun settings(c: Context): Settings? {
        val id = res(c, "nn_splash", "string").takeIf { it != 0 } ?: return null
        val m = c.getString(id).split(';').mapNotNull { kv -> kv.split('=', limit = 2).takeIf { it.size == 2 }?.let { it[0] to it[1] } }.toMap()
        return Settings(m["until"] ?: "first-frame", m["exit"] ?: "none", m["timeout"]?.toDoubleOrNull() ?: 3000.0, m["animation"],
            m["animationWidth"]?.toFloatOrNull() ?: 0f, m["imageWidth"]?.toFloatOrNull() ?: 0f, m["imageHeight"]?.toFloatOrNull() ?: 0f, m["root"] == "1")
    }

    /** This launch's splash waits for the first launch's check (NNDeployments.launched holds only when it does). */
    @Volatile var holdsFirstLaunch = false
        private set

    /** This launch's splash waits for the launch route's first paint (NNLaunch.awaitsServer; iOS NNSplash.holdsPaint). */
    @Volatile var holdsPaint = false
        private set

    /** How long a launch waits for its route's first paint before its error page (NNServerHints.SLOW): NNHttp's 15 s
     *  connect timeout, the pre-draw hold's old bound, iOS's. Tests (debuggable): `--el NNSplashDeadline <ms>`. */
    const val PAINT_DEADLINE_MS = 15_000L
    @Volatile var paintDeadlineMs = PAINT_DEADLINE_MS

    /** A bare error page's colours (NNRoutes.errorPayload without the app's layouts), CSS light-dark() pairs: the
     *  splash's background (null without one: the page's canvas) and text readable on it (iOS NNSplash.errorColors). */
    @Volatile var errorColors: Pair<String?, String>? = null
        private set

    /** While a launch's splash covers the screen: whether its colour wants light system bar icons (null: none covers it). */
    @Volatile private var lightIcons: Boolean? = null

    /** WCAG 2 relative luminance below 0.179: white text contrasts more than black (iOS NNSplash.isDark). */
    fun isDark(c: Int): Boolean {
        fun lin(v: Int): Double { val x = v / 255.0; return if (x <= 0.04045) x / 12.92 else Math.pow((x + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin((c shr 16) and 255) + 0.7152 * lin((c shr 8) and 255) + 0.0722 * lin(c and 255) < 0.179
    }

    /** The splash's background in one appearance (null: the app has none). */
    private fun splashColor(c: Context, night: Boolean?): Int? {
        val id = res(c, "nn_splash_background", "color").takeIf { it != 0 } ?: return null
        if (night == null) return c.getColor(id)
        val conf = android.content.res.Configuration(c.resources.configuration)
        conf.uiMode = (conf.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK.inv()) or
            (if (night) android.content.res.Configuration.UI_MODE_NIGHT_YES else android.content.res.Configuration.UI_MODE_NIGHT_NO)
        return c.createConfigurationContext(conf).getColor(id)
    }

    /** onCreate: the bare error page's colours from the splash's resources. */
    private fun prepare(a: Activity) {
        val l = splashColor(a, false)
        val d = splashColor(a, true)
        fun css(c: Int) = "rgb(${(c shr 16) and 255}, ${(c shr 8) and 255}, ${c and 255})"
        fun ink(c: Int?, night: Boolean) = if (c?.let(::isDark) ?: night) "#fff" else "#000"
        errorColors = Pair(if (l != null && d != null) "light-dark(${css(l)}, ${css(d)})" else null, "light-dark(${ink(l, false)}, ${ink(d, true)})")
        if (a.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            a.intent?.getLongExtra("NNSplashDeadline", 0L)?.takeIf { it > 0 }?.let { paintDeadlineMs = it }
        }
    }

    /** NNNavigator.applyBarAppearance: while a launch's splash covers the screen, its icons readable on the splash's
     *  colour (true: applied). */
    fun applyBars(a: Activity): Boolean {
        val light = lightIcons ?: return false
        NNSystemBars.icons(a.window, light, light)
        return true
    }

    /** nn-core, a render into the top screen (NNNavigator.show): the launch route has painted once it shows something of
     *  its own, not a payload that only redirects (an in-band redirect() to /login: the splash stays until the target
     *  paints), nor an empty one (the waiting state of nothing: NNRoutes.waitingPayload, an adopted deployment's page
     *  before its answer). The splash leaves after the frame that shows it. */
    fun painted(screen: NNScreen, payload: dev.nextnative.model.NNRoutePayload) {
        if (!holdsPaint || !paints(payload.tree) || redirects(payload.tree)) return
        served()
        screen.afterApplied(Runnable { android.view.Choreographer.getInstance().postFrameCallback { overlay?.resolve("paint") } })
    }

    /** Whether `nodes` draw anything: more than segment markers and blank elements without content (iOS NNSplash.paints). */
    fun paints(nodes: List<dev.nextnative.model.NNNode>): Boolean = nodes.any { n ->
        if (n is dev.nextnative.model.NNNode.Element && (n.tag == "nn-segment" || n.props.isEmpty())) paints(n.children) else true
    }

    private fun redirects(nodes: List<dev.nextnative.model.NNNode>): Boolean = nodes.any { n ->
        when (n) {
            is dev.nextnative.model.NNNode.Redirect -> true
            is dev.nextnative.model.NNNode.Element -> redirects(n.children)
            is dev.nextnative.model.NNNode.Client -> redirects(n.children)
            is dev.nextnative.model.NNNode.Suspense -> redirects(n.children)
            else -> false
        }
    }

    /** The launch route painted (or its deadline passed): a later activity of this process holds only for its own launch
     *  (NNLaunch.open from a reopen sets awaitsServer again). */
    private fun served() { holdsPaint = false; NNLaunch.served() }

    /** The deadline passed with the launch route still unpainted (main): its error page (retried as any), then the
     *  splash goes after the frame that shows it. */
    private fun paintDeadlinePassed() = NNCore.post {
        served()
        val s = NNNavigator.top
        if (s != null && !s.isDetached && s.source == "loading") {
            NNNavigator.launchTimedOut(s)
            s.afterApplied(Runnable { android.view.Choreographer.getInstance().postFrameCallback { overlay?.resolve("paint") } })
        } else main.post { overlay?.resolve("paint") }
    }

    /** onCreate, the container in place: the overlay of an app that has one, or the system splash kept (Android 12+);
     *  for any app when a new binary's first launch waits for its check (NNDeployments.willHoldFirstLaunch): Android 12+
     *  keeps its own splash view (no icon drawn again: no jump at a hand-over), API 29–30 an overlay of the splash window
     *  background. */
    fun install(a: Activity, container: FrameLayout, late: Boolean = false) {
        val s = settings(a)
        if (!late) prepare(a)
        holdsFirstLaunch = NNDeployments.willHoldFirstLaunch()
        if (!late) holdsPaint = NNLaunch.screen != null && NNLaunch.awaitsServer // (each activity's own launch)
        if (s == null && !holdsFirstLaunch && !holdsPaint) return
        val held = holdsFirstLaunch || holdsPaint
        if (!late && Build.VERSION.SDK_INT >= 31 && s?.animation == null && s?.root != true && pendingRoot == null) {
            val o = Overlay(a, s, null, held)
            overlay = o
            a.splashScreen.setOnExitAnimationListener { view -> o.system = view } // the first frame is ready: hold it
            if (s != null) o.waitFor(s)
            if (holdsFirstLaunch) o.waitForFirstLaunch()
            if (holdsPaint) o.waitForPaint()
            return
        }
        val o = Overlay(a, s, container, held)
        overlay = o
        if (s != null) o.waitFor(s)
        if (holdsFirstLaunch) o.waitForFirstLaunch()
        if (holdsPaint) o.waitForPaint()
        // the system splash goes at once, no cross-fade: the overlay under it continues it
        if (Build.VERSION.SDK_INT >= 31) a.splashScreen.setOnExitAnimationListener { o.handedOver(it) }
    }

    /** MainActivity's bind of the first screen, before its first frame: when the preload ended after onCreate, install
     *  could not tell yet whether this launch holds (a new binary's first launch is a cold one: often the case). An
     *  overlay of the canvas colour: the system splash may have gone with the first (empty) frame already. */
    fun installLate(a: Activity, container: FrameLayout) {
        val paint = !holdsPaint && NNLaunch.awaitsServer // (the preload ended after onCreate)
        val first = !holdsFirstLaunch && NNDeployments.willHoldFirstLaunch()
        if (!paint && !first) return
        if (paint) holdsPaint = true
        val shown = overlay
        if (!first && shown != null) { shown.waitForPaint(); return } // the app's own overlay waits for the paint too
        overlay?.cancel()
        overlay = null
        install(a, container, late = true)
    }

    /** The first-launch OTA check settled (latest confirmed, adopted, or fell back): release the splash hold. */
    fun resolveFirstLaunch() { main.post { overlay?.resolveFirstLaunch() } }

    /** API 29–30: the first page is mounted; its canvas replaces the splash window background (or nn_canvas does). */
    fun mounted(a: Activity) {
        if (Build.VERSION.SDK_INT < 31 && res(a, "nn_splash_window", "drawable") != 0) {
            a.window.setBackgroundDrawable(ColorDrawable(a.getColor(res(a, "nn_canvas", "color"))))
        }
        liftRoot(a)
    }

    /** The first frame is on screen: the intro starts (its first frame is the one on screen). */
    fun firstFrame() { overlay?.let { it.shown(); it.play(); it.resolve("frame") } }

    /** A screen's render is on screen (main): the launch route's content is once it is complete, its loading state and a
     *  prerendered shell's dynamic holes filled (later than the launch's content-ready mark for a shell). */
    fun contentShown(s: NNScreen?) {
        val o = overlay ?: return
        if (s != null && s.source != "loading" && s.payload?.isComplete != false) o.resolve("content")
    }

    /** `Splash.done()` from an island. */
    fun done() { main.post { overlay?.resolve("done") } }

    /** The first mount (main): a Splash.Root in it moves to the overlay (made for it when the app has none), where the
     *  mounter keeps laying it out (its frame in its old parent's coordinates) and its box is centred on the window
     *  (Overlay.adopt). */
    private fun liftRoot(a: Activity) {
        val (el, _) = pendingRoot ?: return
        pendingRoot = null
        val view = el.box?.view ?: return
        val layer = view.parent as? View ?: return
        if (rootTaken) return
        rootTaken = true
        // a launch that held the splash for its route: an intro (`until` animation) after a wait over INTRO_AFTER_WAIT_MS
        // would be a second wait, so it is left out (the splash leaves as for any page); content / done still lift (iOS)
        val held = overlay
        if (holdsPaint && (el.props["data-nn-until"]?.string ?: "animation") == "animation" && held != null &&
            System.nanoTime() - held.installed > INTRO_AFTER_WAIT_MS * 1_000_000) {
            lifted = view // (the fixed layer's child lists leave it out)
            (view.parent as? ViewGroup)?.removeView(view)
            return
        }
        val container = a.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as? FrameLayout ?: return
        val o = overlay?.takeIf { it.container != null } ?: Overlay(a, settings(a), container).also {
            overlay?.cancel()
            overlay = it
            if (Build.VERSION.SDK_INT >= 31) a.splashScreen.setOnExitAnimationListener { v -> it.handedOver(v) } // no cross-fade
        }
        lifted = view
        (view.parent as? ViewGroup)?.removeView(view)
        o.adopt(view, layer)
        val p = el.props
        p["data-nn-exit"]?.string?.let { o.exit = it }
        val timeout = p["data-nn-timeout"]?.string?.toDoubleOrNull() ?: 3000.0
        when (p["data-nn-until"]?.string ?: "animation") {
            "content" -> o.wait("content", timeout)
            "done" -> o.wait("done", timeout)
            else -> o.waitForAnimations(view)
        }
    }

    private fun finished(o: Overlay) {
        if (overlay === o) overlay = null
        rootTaken = true
        if (lightIcons != null) { lightIcons = null; NNNavigator.applyBarAppearance() } // (the page's bars again)
    }

    /** MainActivity.onDestroy: the lifted Splash.Root's view and an overlay still up belong to `a` and kept it alive
     *  for the process (`lifted` stays set after the splash leaves: its document's renders leave the view out; that
     *  document closes with the activity). */
    fun activityDestroyed(a: Activity) {
        if (lifted?.context === a) lifted = null
        overlay?.takeIf { it.a === a }?.let { it.cancel(); overlay = null }
    }

    /** The overlay: the system splash's colour and image (the same resources), the intro over it or a lifted
     *  Splash.Root. Leaves once nothing is waited for. `container` null: Android 12+'s own splash view is held instead. */
    /** `held`: a launch's wait (the first launch's check, the route's first paint): the splash's picture without an
     *  overlay of the app's own, leaving with a fade (a paint within QUICK_MS of the install: a cut, as the system's). */
    private class Overlay(val a: Activity, s: Settings?, val container: FrameLayout?, held: Boolean = false) {
        var exit = (s?.exit ?: "fade").let { if (held && it == "none") "fade" else it }
        private var cutsIfQuick = held && s == null
        val installed = System.nanoTime()
        /** The colour the overlay shows (the splash's, else the canvas's). */
        private val background = (res(a, "nn_splash_background", "color").takeIf { it != 0 } ?: res(a, "nn_canvas", "color")).takeIf { it != 0 }?.let { a.getColor(it) }
        var system: android.window.SplashScreenView? = null
            set(v) { field = v; if (done) leave() else if (spinnerDue) addSpinner() }
        private val waits = HashSet<String>()
        private var done = false
        private var root: FrameLayout? = null
        private var logo: View? = null
        private var spinner: android.widget.ProgressBar? = null
        private var spinnerDue = false
        private var player: NNSplashPlayer? = null
        private var adopted: View? = null
        private var firstShown = false
        /** Bumped when the lifted root's clocks restart: waitForAnimations' earlier timers are stale. */
        private var clock = 0
        private val density = a.resources.displayMetrics.density

        init {
            if (container != null) {
                val r = FrameLayout(a)
                val bg = res(a, "nn_splash_background", "color").takeIf { it != 0 } ?: res(a, "nn_canvas", "color")
                if (bg != 0) r.setBackgroundColor(a.getColor(bg))
                // API 29–30, a first launch's hold without a splash overlay: the launch window's own background (icon included)
                val window = res(a, "nn_splash_window", "drawable")
                if (held && s == null && Build.VERSION.SDK_INT < 31 && window != 0) r.background = a.getDrawable(window)
                // Android 12+, a launch's hold made after onCreate (installLate): the system splash's icon, as it draws
                // it (the splash's image in its 288 dp box, src/cli/splash.ts), so its hand-over cannot be seen
                val icon = res(a, "nn_splash_icon", "drawable")
                if (held && s == null && Build.VERSION.SDK_INT >= 31 && icon != 0) {
                    val v = ImageView(a)
                    v.setImageResource(icon)
                    r.addView(v, centered(288f, 288f))
                    logo = v
                }
                r.isClickable = true // the page under it takes no touches
                r.translationZ = 1e5f // above the screens the navigator adds and the toast layer
                container.addView(r, FrameLayout.LayoutParams(-1, -1))
                root = r
                val image = res(a, "nn_splash_image", "drawable")
                if (s != null && image != 0 && s.imageWidth > 0) {
                    val v = ImageView(a)
                    v.setImageResource(image)
                    v.scaleType = ImageView.ScaleType.FIT_CENTER
                    r.addView(v, centered(s.imageWidth, s.imageHeight))
                    logo = v
                }
                val raw = res(a, "nn_splash_animation", "raw")
                if (s?.animation != null && raw != 0) {
                    val p = try { player(a, s.animation, raw) } catch (e: Throwable) { android.util.Log.w("next-native", "splash animation: $e"); null }
                    if (p != null) {
                        val w = s.animationWidth
                        val h = if (s.imageWidth > 0) w * s.imageHeight / s.imageWidth else w
                        r.addView(p.view, if (w > 0) centered(w, h) else FrameLayout.LayoutParams(-1, -1))
                        player = p
                        waits.add("animation") // played from the first frame (firstFrame)
                    }
                }
            }
            waits.add("frame") // it leaves after the first frame at the earliest (an exit after a prerendered page)
        }

        /** Until the first launch's check ends (`resolveFirstLaunch`); 30 s after the launch at the latest (a launch that
         *  never reaches NNDeployments.launched must not keep a silent splash), unless a require-latest hold still runs
         *  (NNDeployments.splashCapReached: its own end, or the retry card over it, takes the splash away). */
        fun waitForFirstLaunch() {
            if ("ota" in waits) return
            waits.add("ota")
            main.postDelayed({
                if (!done && "ota" in waits && NNDeployments.splashCapReached()) resolve("ota")
            }, left(30000.0))
            cutsIfQuick = false
            main.postDelayed({ spinnerDue = true; addSpinner() }, 600) // (a quick check never shows one)
        }

        /** Until the launch route paints (NNSplash.painted), `paintDeadlineMs` after the launch at the latest; the
         *  system bars readable on the splash's colour meanwhile. */
        fun waitForPaint() {
            if ("paint" in waits || done) return
            waits.add("paint")
            main.postDelayed({ if (!done && "paint" in waits) paintDeadlinePassed() },
                left(paintDeadlineMs.toDouble()))
            main.postDelayed({ spinnerDue = true; addSpinner() }, 600) // (a fast server never shows one)
            background?.let { lightIcons = isDark(it); applyBars(a) }
        }

        /** A small spinner under the launch image, on the overlay or on the held system splash (once it is handed over). */
        private fun addSpinner() {
            val parent: ViewGroup = root ?: system ?: return
            if (done || ("ota" !in waits && "paint" !in waits) || spinner != null) return
            val pb = android.widget.ProgressBar(a).apply { isIndeterminate = true; alpha = 0f }
            // (in the colour that reads on the splash's: the theme's accent may not)
            background?.let { pb.indeterminateTintList = android.content.res.ColorStateList.valueOf(if (isDark(it)) 0xB3FFFFFF.toInt() else 0x73000000) }
            val size = (28 * density).toInt()
            parent.addView(pb, FrameLayout.LayoutParams(size, size, android.view.Gravity.CENTER).apply { topMargin = (144 * density).toInt() })
            spinner = pb
            pb.animate().alpha(1f).setDuration(200).start()
        }

        fun resolveFirstLaunch() {
            if ("paint" !in waits) spinner?.visibility = View.GONE // (the route's wait goes on under the same spinner)
            resolve("ota")
        }

        private fun centered(w: Float, h: Float) =
            FrameLayout.LayoutParams((w * density).toInt(), (h * density).toInt(), android.view.Gravity.CENTER)

        /** The intro starts: its first frame is the launch image, which goes (a transparent intro would show it through;
         *  a video, opaque, covers it once its first frame renders). */
        fun play() {
            val p = player ?: return
            if (p !is VideoPlayer) logo?.visibility = View.GONE
            p.play { main.post { resolve("animation") } }
        }

        /** What is left of `ms` after the launch: counted from this overlay's install (the activity's onCreate), not from
         *  the process's start: an activity started again in a living process (Back, then the launcher) is a launch of
         *  its own (iOS NNSplashOverlay.left). */
        private fun left(ms: Double) = maxOf(ms - (System.nanoTime() - installed) / 1e6, 0.0).toLong()

        fun waitFor(s: Settings) { if (s.until == "content") wait("content", s.timeoutMs) }

        fun wait(what: String, timeoutMs: Double? = null) {
            waits.add(what)
            if (timeoutMs != null) main.postDelayed({ resolve(what) }, left(timeoutMs))
        }

        /** The root keeps the frame the mounter gives it in its old parent, the fixed layer (a FrameLayout's own layout
         *  pass would put it at 0,0: its CSS-centred logo 38 dp above the launch image's), and that layer, the viewport
         *  between the system bars, is centred on the window, as the launch image is (in place, the logo was 14 dp under
         *  it on a Pixel 9 Pro: a jump at the hand-over). */
        fun adopt(view: View, layer: View) {
            val host = object : FrameLayout(a) {
                override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
                    // (a root in a page taller than the window stays where it was)
                    val fits = layer.width <= r - l && layer.height <= b - t
                    val at = IntArray(2).also { if (!fits) layer.getLocationInWindow(it) }
                    translationX = if (fits) (r - l - layer.width) / 2f else at[0].toFloat()
                    translationY = if (fits) (b - t - layer.height) / 2f else at[1].toFloat()
                    pivotX = (r - l) / 2f - translationX // the zoom exit scales about the window's centre
                    pivotY = (b - t) / 2f - translationY
                }
            }
            val frame = intArrayOf(view.left, view.top, view.right, view.bottom)
            root?.addView(host, FrameLayout.LayoutParams(-1, -1))
            host.addView(view)
            view.layout(frame[0], frame[1], frame[2], frame[3])
            adopted = view
            player?.view?.visibility = View.GONE
            if (firstShown) logo?.visibility = View.GONE // else it stays under the root until its first frame is shown
        }

        /** The first frame is on screen (the system splash may still be over it). */
        fun shown() {
            firstShown = true
            if (adopted != null) { logo?.visibility = View.GONE; restartClocks() }
        }

        /** Android 12+: the system splash is handed over (after the app's first frame), removed at once: the overlay
         *  under it is the same picture. A lifted root's animations ran under it: they start now. */
        fun handedOver(v: android.window.SplashScreenView) {
            v.remove()
            if (firstShown) restartClocks()
        }

        /** The lifted root's CSS animations start again with the next frame (they were stamped by frames nobody saw). */
        private fun restartClocks() {
            val view = adopted ?: return
            if (done) return
            fun walk(v: View) {
                if (v is NNBoxView) v.animations?.timelines?.let { tls ->
                    for (t in tls) if (!t.paused) t.startNanos = -1
                    if (tls.isNotEmpty()) dev.nextnative.render.NNAnimator.watch(v)
                }
                if (v is ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i))
            }
            walk(view)
            if ("animation" in waits && player == null) { clock++; checkAnimations(view, clock) }
        }

        /** Until the CSS animations of a Splash.Root's subtree end (known once main stamped their start). */
        fun waitForAnimations(view: View) {
            waits.add("animation")
            checkAnimations(view, clock)
        }

        private fun checkAnimations(view: View, gen: Int) {
            var polls = 0
            fun check() {
                if (gen != clock) return
                var end = 0L
                var known = true
                fun walk(v: View) {
                    if (!known) return
                    if (v is NNBoxView) for (t in v.animations?.timelines ?: emptyList()) {
                        if (t.iterations.isInfinite() || t.paused) continue
                        if (t.startNanos < 0) { known = false; return }
                        end = maxOf(end, t.startNanos + ((t.delayMs + t.durationMs * t.iterations) * 1e6).toLong())
                    }
                    if (v is ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i))
                }
                walk(view)
                polls++
                if (!known) { if (polls < 120) main.postDelayed(::check, 16) else resolve("animation"); return }
                main.postDelayed({ if (gen == clock) resolve("animation") }, maxOf((end - System.nanoTime()) / 1_000_000, 0L))
            }
            main.postDelayed(::check, 16)
        }

        fun cancel() { waits.clear(); done = true; root?.let { (it.parent as? ViewGroup)?.removeView(it) } }

        fun resolve(what: String) {
            if (!waits.remove(what) || waits.isNotEmpty() || done) return
            done = true
            if (cutsIfQuick && exit == "fade" && System.nanoTime() - installed < QUICK_MS * 1_000_000) exit = "none"
            root?.isClickable = false // the page takes touches during the exit
            finished(this)
            leave()
        }

        private fun leave() {
            val target: View = root ?: system ?: return // the system splash not handed over yet: when it is
            val remove = {
                system?.remove()
                root?.let { (it.parent as? ViewGroup)?.removeView(it) }
                root = null
                lifted?.let { (it.parent as? ViewGroup)?.removeView(it) }
            }
            val zoomed = if (root != null) root!!.let { r -> (0 until r.childCount).map { r.getChildAt(it) }.lastOrNull { it.visibility == View.VISIBLE } } else system?.iconView
            when (exit) {
                "fade" -> target.animate().alpha(0f).setDuration(300).withEndAction { remove() }.start()
                "zoom" -> {
                    zoomed?.animate()?.scaleX(2.5f)?.scaleY(2.5f)?.setDuration(400)?.start()
                    target.animate().alpha(0f).setDuration(400).withEndAction { remove() }.start()
                }
                else -> remove()
            }
        }
    }

    private const val QUICK_MS = 250L
    /** The longest launch wait after which a `<Splash.Root>` intro still plays (iOS: the same). */
    private const val INTRO_AFTER_WAIT_MS = 800L

    private fun player(a: Activity, kind: String, raw: Int): NNSplashPlayer? = when (kind) {
        "image" -> ImagePlayer(a, raw)
        "video" -> VideoPlayer(a, raw)
        else -> Class.forName("dev.nextnative.splash.NNSplashLottie").getConstructor(Context::class.java, Int::class.javaPrimitiveType)
            .newInstance(a, raw) as NNSplashPlayer // linked when the app's splash is a Lottie JSON
    }

    /** An animated WebP or GIF (ImageDecoder): its first frame decoded here, played once, the last frame kept. */
    private class ImagePlayer(a: Activity, raw: Int) : NNSplashPlayer {
        private val drawable: Drawable = android.graphics.ImageDecoder.decodeDrawable(android.graphics.ImageDecoder.createSource(a.resources, raw))
        override val view = ImageView(a).also { it.setImageDrawable(drawable); it.scaleType = ImageView.ScaleType.FIT_CENTER }

        override fun play(done: () -> Unit) {
            val d = drawable as? AnimatedImageDrawable ?: return done()
            d.repeatCount = 0
            d.registerAnimationCallback(object : Animatable2.AnimationCallback() {
                override fun onAnimationEnd(drawable: Drawable?) = done()
            })
            d.start()
        }
    }

    /** A short muted video (MediaPlayer on a TextureView, aspect fit; full screen: aspect fill). Hidden until its first
     *  frame renders: the image under it is the same picture. */
    private class VideoPlayer(private val a: Activity, private val raw: Int) : NNSplashPlayer, TextureView.SurfaceTextureListener {
        private val player = MediaPlayer()
        private var surface: Surface? = null
        private var onDone: (() -> Unit)? = null
        private var started = false
        override val view = TextureView(a).also { it.surfaceTextureListener = this; it.alpha = 0f }

        override fun play(done: () -> Unit) { onDone = done; if (view.isAvailable) start(view.surfaceTexture!!) }

        private fun start(texture: SurfaceTexture) {
            if (started) return
            started = true
            try {
                player.setDataSource(a, Uri.parse("android.resource://${a.packageName}/$raw"))
                player.setSurface(Surface(texture).also { surface = it })
                player.setVolume(0f, 0f)
                player.setOnVideoSizeChangedListener { _, w, h -> fit(w, h) }
                player.setOnInfoListener { _, what, _ -> if (what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) view.alpha = 1f; false }
                player.setOnCompletionListener { finish() }
                player.setOnErrorListener { _, _, _ -> finish(); true }
                player.setOnPreparedListener { it.start() }
                player.prepareAsync()
            } catch (e: Exception) { finish() }
        }

        private var video = intArrayOf(0, 0)

        private fun fit(w: Int, h: Int) {
            video = intArrayOf(w, h)
            if (w == 0 || h == 0 || view.width == 0) return
            val fill = view.layoutParams.width == -1
            val sx = view.width / w.toFloat(); val sy = view.height / h.toFloat()
            val s = if (fill) maxOf(sx, sy) else minOf(sx, sy)
            val m = android.graphics.Matrix()
            m.setScale(w * s / view.width, h * s / view.height, view.width / 2f, view.height / 2f)
            view.setTransform(m)
        }

        private fun finish() { onDone?.invoke(); onDone = null }

        override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) { if (onDone != null) start(surface) }
        // a fold or rotation during the intro: the transform is the view's size's (it stretched at the old one's)
        override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = fit(video[0], video[1])
        override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean { player.release(); surface?.release(); surface = null; return true }
        override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
    }
}

/** `Splash.done()` (next-native/splash in the islands): a `<Splash.Root until="done">` leaves. */
object NNSplashModule : dev.nextnative.modules.NNModule {
    override fun call(method: String, args: List<Any?>, promise: dev.nextnative.modules.NNPromise) {
        if (method != "done") return promise.reject("E_NO_METHOD", "Splash.$method does not exist")
        NNSplash.done()
        promise.resolve(null)
    }
}

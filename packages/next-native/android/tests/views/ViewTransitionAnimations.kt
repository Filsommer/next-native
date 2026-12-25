// The new state of a running view transition is live: its element is INVISIBLE in place and drawn in the overlay
// (render/NNViewTransition), so NNAnimator must go on stepping the animations inside it. android-idle-cpu-settings
// dropped every view that is not shown: a spinner froze and a fade-in stayed at its first frame until the transition
// ended. Also that change's own point: a page out of sight asks for no frames, shown again it goes on. Real Views below
// a real ViewRootImpl without a surface, a real NNDocument, NNMounter and Choreographer; run by views.sh.

import android.content.Context
import android.graphics.Matrix
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNAnimator
import dev.nextnative.render.NNMounter
import dev.nextnative.render.NNViewTransition
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checked = 0
private fun check(ok: Boolean, what: String) { checked += 1; if (!ok) failures.add(what) }

/** A view root as a window's, its views attached and the window visible, without adding the window (no permission). */
internal fun attachTestRoot(context: Context, v: View) {
    // (the window manager opens no session for a process that is no app's: one that answers nothing)
    val session = Class.forName("android.view.IWindowSession")
    Class.forName("android.view.WindowManagerGlobal").getDeclaredField("sWindowSession").apply { isAccessible = true }.set(null,
        java.lang.reflect.Proxy.newProxyInstance(session.classLoader, arrayOf(session)) { _, m, _ ->
            when (m.returnType) { Int::class.javaPrimitiveType -> 0; Boolean::class.javaPrimitiveType -> false; Long::class.javaPrimitiveType -> 0L; Float::class.javaPrimitiveType -> 0f; else -> null }
        })
    val display = (context.getSystemService(Context.DISPLAY_SERVICE) as android.hardware.display.DisplayManager).getDisplay(0)
    val root = Class.forName("android.view.ViewRootImpl").getConstructor(Context::class.java, android.view.Display::class.java)
        .newInstance(context.createDisplayContext(display), display)
    root.javaClass.getDeclaredField("mView").apply { isAccessible = true }.set(root, v) // (mAdded stays false: no traversal)
    for (size in listOf("mWidth", "mHeight")) root.javaClass.getDeclaredField(size).apply { isAccessible = true }.setInt(root, 800) // (what getGlobalVisibleRect clips to)
    val info = root.javaClass.getDeclaredField("mAttachInfo").apply { isAccessible = true }.get(root)
    fun set(name: String, value: Any) = info.javaClass.getDeclaredField(name).apply { isAccessible = true }.set(info, value)
    set("mWindowVisibility", View.VISIBLE)
    set("mRootView", v)
    View::class.java.getDeclaredMethod("assignParent", Class.forName("android.view.ViewParent")).apply { isAccessible = true }.invoke(v, root)
    View::class.java.getDeclaredMethod("dispatchAttachedToWindow", info.javaClass, Int::class.javaPrimitiveType).apply { isAccessible = true }.invoke(v, info, View.VISIBLE)
    check(v.isAttachedToWindow && v.isShown && v.windowVisibility == View.VISIBLE, "the harness: the root is attached and shown")
}

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val main = Handler(Looper.getMainLooper())
    val container = FrameLayout(context)
    val page = FrameLayout(context)
    container.addView(page)
    attachTestRoot(context, container)
    container.layout(0, 0, 400, 800); page.layout(0, 0, 400, 800)
    check(page.getGlobalVisibleRect(android.graphics.Rect()), "the harness: the page is in the window")
    NNViewTransition.overlayParent = container

    fun anim(name: String, d: Double, n: String) =
        """"animationName": ["$name"], "animationDuration": [$d], "animationTimingFunction": ["linear"], "animationDelay": [0], "animationIterationCount": [$n], "animationDirection": ["normal"], "animationFillMode": ["both"], "animationPlayState": ["running"]"""
    NNYogaNative.load(1f)
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color", "visibility"], "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]],
       "nn-vt-root": [[0, "", {"display": "block"}]], "nn-vt-group": [[0, "", {"display": "block", "width": 400, "height": 300}]], "nn-vt-pair": [[0, "", {"display": "block"}]],
       "nn-vt-old": [[0, "", {"display": "block"}]], "nn-vt-new": [[0, "", {"display": "block", "width": 400, "height": 300, ${anim("fade", 2.0, "1")}}]]},
     "classes": {
       "box": [[1, "", {"height": 300, "viewTransitionName": "box"}]],
       "spin": [[2, "", {"height": 40, "width": 40, ${anim("rot", 1.0, "\"infinite\"")}}]],
       "in": [[3, "", {"height": 40, ${anim("fade", 1.0, "1")}}]],
       "hide": [[4, "", {"visibility": "hidden"}]]},
     "keyframes": {"rot": [[1, {"transform": {"${'$'}css": "translateX(200px)"}}]], "fade": [[0, {"opacity": 0}]]}}
    """.toByteArray())
    var spin: NNElement? = null; var fadeIn: NNElement? = null; var box: NNElement? = null; var hidden: NNElement? = null
    lateinit var doc: NNDocument
    val mounter = NNMounter(context, 1f)
    NNCore.post {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 800.0)).also { doc = it }
        d.schedule = { r -> NNCore.post(r) }
        d.scheduleAfter = { ms, r -> NNCore.postDelayed(r, ms) }
        d.onTransaction = { t -> main.post {
            mounter.apply(t)
            t.root?.let { mounter.viewFor(it) }?.let { if (it.parent == null) page.addView(it) }
        } }
        fun el(tag: String, cls: String, kids: List<NNElement> = emptyList()): NNElement {
            val e = d.createElement(tag, mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
        }
        spin = el("div", "spin"); fadeIn = el("div", "in"); hidden = el("div", "spin hide")
        box = el("div", "box", listOf(spin!!, fadeIn!!, hidden!!))
        d.setRoot(el("html", "", listOf(el("body", "", listOf(box!!)))))
        d.flush()
    }
    /** Where the spinner is drawn (its translation), and the entrance's opacity. */
    fun x() = FloatArray(9).also { (spin?.box?.view?.animationMatrix ?: Matrix()).getValues(it) }[Matrix.MTRANS_X]
    fun moves(then: (Int) -> Unit) { // distinct places in 15 looks, 20 ms apart
        val seen = HashSet<Float>()
        fun look(n: Int) { seen.add(x()); if (n > 0) main.postDelayed({ look(n - 1) }, 20) else then(seen.size) }
        look(14)
    }
    fun frames(then: (Long) -> Unit) { val f = NNAnimator.frames; main.postDelayed({ then(NNAnimator.frames - f) }, 300) }
    fun done() {
        println("view transition animations: ${checked - failures.size}/$checked")
        failures.forEach { println("FAILED: $it") }
        exitProcess(if (failures.isEmpty()) 0 else 1)
    }
    main.postDelayed({ failures.add("timed out"); done() }, 60_000)

    fun hiddenPage() {
        moves { n ->
            check(n >= 5, "the transition over, its element in place: the spinner runs ($n places)")
            page.visibility = View.INVISIBLE // another tab, a push
            main.postDelayed({ frames { f ->
                check(f == 0L, "a page out of sight: no frames ($f in 300 ms)")
                page.visibility = View.VISIBLE
                moves { m -> check(m >= 5, "the page shown again: the spinner runs ($m places)"); done() }
            } }, 100)
        }
    }
    fun transition() {
        val v = box!!.box!!.view!!
        fun ended() { if (v.visibility != View.VISIBLE) main.postDelayed({ ended() }, 50) else hiddenPage() }
        fun running(tries: Int) {
            if (v.visibility == View.VISIBLE) { // (not up yet)
                if (tries == 0) { check(false, "the transition starts"); done() }
                main.postDelayed({ running(tries - 1) }, 10); return
            }
            val from = fadeIn!!.box!!.view!!.alpha
            moves { n ->
                val to = fadeIn!!.box!!.view!!.alpha
                check(v.visibility == View.INVISIBLE, "the transition still runs after the looks")
                check(n >= 5, "a transform animation inside the new state runs ($n places in 300 ms)")
                check(to > from, "an entrance inside the new state runs (opacity $from, 300 ms later $to)")
                check(NNAnimator.inSight(spin!!.box!!.view!!), "the spinner is in sight")
                check(!NNAnimator.inSight(hidden!!.box!!.view!!), "a visibility: hidden box in the new state is not")
                page.visibility = View.INVISIBLE // the overlay draws the element still (a leaving page's)
                moves { m -> check(m >= 5, "below a hidden page too ($m places)"); page.visibility = View.VISIBLE; ended() }
            }
        }
        running(500)
    }
    fun mounted() {
        if (fadeIn?.box?.view?.isAttachedToWindow != true) { main.postDelayed({ mounted() }, 10); return }
        NNCore.post { NNViewTransition.beginIsland(doc, emptyList())!!.run(doc, null) }
        transition()
    }
    mounted()
    Looper.loop()
}

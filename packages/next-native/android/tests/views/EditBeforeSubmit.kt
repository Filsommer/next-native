// A tap must observe exactly the edits made before the lift, even when nn-core is busy.
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNInput
import dev.nextnative.app.NNScreen
import dev.nextnative.app.NNScreenView
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNControlView
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val context = testControlContext()
    NNYogaNative.load(1f)
    val main = Handler(Looper.getMainLooper())
    main.postDelayed({ error("edit before submit timed out") }, 30_000)
    val host = NNScreenView(context)
    attachTestRoot(context, host)
    fun exact(n: Int) = View.MeasureSpec.makeMeasureSpec(n, View.MeasureSpec.EXACTLY)
    host.measure(exact(400), exact(400))
    host.layout(0, 0, 400, 400)
    val dir = File(System.getenv("CLASSPATH")!!.substringBefore(':')).parentFile!!
    val styles = File.createTempFile("submit", ".json", dir)
    styles.writeText("""{"v":1,"rem":16,"tags":{"form":[[1,"",{"display":"block"}]],
        "input":[[2,"",{"display":"block"}]],"button":[[3,"",{"display":"block"}]]}}""")
    NNCore.post {
        val bundle = NNBundle(context.assets, 1f, dir = dir, manifest = mapOf("styles" to styles.name))
        val screen = NNScreen(bundle, "/")
        val d = screen.document
        d.schedule = {}
        d.env = d.env.copy(width = 400.0, height = 400.0)
        val form = d.createElement("form")
        val field = d.createElement("input", mapOf("defaultValue" to NNValue.Str("ab")))
        val button = d.createElement("button")
        d.append(field, form)
        d.append(button, form)
        d.setRoot(form)
        d.flush()
        val control = d.control(field)!!
        val spec = control.spec(null, bundle.fonts, FloatArray(4))
        val box = button.box!!
        val events = mutableListOf<String>()
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                // Record each event at its target, before it bubbles through the form.
                when (event) {
                    "input", "change" -> if (element === field) events.add("$event=${control.value}")
                    "click" -> if (element === button) events.add("$event=${control.value}")
                    "submit" -> events.add("$event=${control.value}")
                }
                return if (event == "submit") NNDocument.PREVENT_DEFAULT else 0
            }
        }
        main.post {
            val input = NNInput(screen)
            val submit = NNBoxView(context, false, 1f)
            submit.tag = box
            host.fixed.addView(submit)
            submit.layout(0, 0, 120, 60)
            val view = NNControlView(context, 1f)
            host.fixed.addView(view)
            view.apply(spec)
            view.measure(exact(300), exact(64))
            view.layout(0, 80, 300, 144)
            val edit = view.editText!!
            check(edit.requestFocus())
            val ime = edit.onCreateInputConnection(EditorInfo())!!
            edit.setSelection(2)
            val down = SystemClock.uptimeMillis()
            fun touch(action: Int) {
                val ev = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, 10f, 10f, 0)
                input.observe(host, ev)
                ev.recycle()
            }
            touch(MotionEvent.ACTION_DOWN)
            NNCore.post {
                val queued = CountDownLatch(1)
                main.post {
                    check(ime.commitText("X", 1))
                    touch(MotionEvent.ACTION_UP)
                    check(edit.text.toString() == "abX")
                    check(ime.commitText("Y", 1))
                    queued.countDown()
                }
                check(queued.await(5, TimeUnit.SECONDS))
                NNCore.post {
                    val want = listOf("input=abX", "change=abX", "click=abX", "submit=abX", "input=abXY", "change=abXY")
                    println("edit before submit: $events")
                    check(events == want) { "edit before submit: $events, expected $want" }
                    exitProcess(0)
                }
            }
        }
    }
    Looper.loop()
}

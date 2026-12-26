// TalkBack can send ACTION_CLICK without first sending ACTION_FOCUS or a key event.
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import dev.nextnative.app.NNAXSnapshotBuilder
import dev.nextnative.app.NNAccessibilityProvider
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNScreen
import dev.nextnative.app.NNScreenView
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNElementState
import java.io.File
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val context = testControlContext()
    NNYogaNative.load(1f)
    val main = Handler(Looper.getMainLooper())
    main.postDelayed({ error("accessibility activation timed out") }, 15_000)
    val host = NNScreenView(context)
    val dir = File(System.getenv("CLASSPATH")!!.substringBefore(':')).parentFile!!
    val styles = File.createTempFile("activation", ".json", dir)
    styles.writeText("""{"v":1,"rem":16,"tags":{"html":[[1,"",{"display":"block"}]],
        "button":[[2,"",{"display":"block","width":120,"height":40}]]}}""")
    NNCore.post {
        val screen = NNScreen(NNBundle(context.assets, 1f, dir = dir, manifest = mapOf("styles" to styles.name)), "/")
        val d = screen.document
        d.schedule = {}
        d.env = d.env.copy(width = 400.0, height = 400.0)
        val root = d.createElement("html")
        val opener = d.createElement("button", mapOf("aria-label" to NNValue.Str("Open")))
        val target = d.createElement("button", mapOf("aria-label" to NNValue.Str("Target")))
        d.append(opener, root)
        d.append(target, root)
        d.setRoot(root)
        d.flush()
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                if (event == "click" && element === opener) NNFocus.focus(target, d, scroll = false)
                return 0
            }
        }
        // The same handler after a touch must still suppress the ring.
        d.setPressed(opener, true)
        d.setPressed(opener, false)
        d.click(opener)
        check(d.focusedElement === target && !d.focusVisible) { "touch click showed a ring" }
        NNFocus.blur(d)
        val snapshot = NNAXSnapshotBuilder().build(d)
        main.post {
            val provider = NNAccessibilityProvider(host, screen)
            provider.update(snapshot)
            // A native tab receives the tap after this screen was prepared.
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                val event = MotionEvent.obtain(0, 0, action, 0f, 0f, 0)
                NNNavigator.touched(event)
                event.recycle()
            }
            check(NNNavigator.inputModality.pointer)
            check(provider.actionForTests("Open", "button", AccessibilityNodeInfo.ACTION_CLICK))
            NNCore.post {
                check(d.focusedElement === target) { "click did not transfer focus" }
                check(target.state.contains(NNElementState.focusVisible)) { "accessibility click after native tap lost :focus-visible" }
                check(!NNNavigator.inputModality.pointer) { "other screens still see a touch" }
                println("Accessibility activation passed (visible focus after a native tap)")
                exitProcess(0)
            }
        }
    }
    Looper.loop()
}

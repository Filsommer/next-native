// Exercise the framework EditText's IME connection across a controlled value echo and a later paint.
// Like ControlFocusLifetime, this needs testControlContext on the API 37 emulator.
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNControlView
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val context = testControlContext()
    NNYogaNative.load(1f)
    val main = Handler(Looper.getMainLooper())
    val root = FrameLayout(context)
    attachTestRoot(context, root)
    root.layout(0, 0, 400, 512)
    main.postDelayed({ error("controlled composition timed out") }, 30_000)

    NNCore.post {
        val fonts = NNFonts(emptyMap(), null, "", 1f)
        val table = NNStyleTable("""{"v":1,"rem":16}""".toByteArray())
        val d = NNDocument(table, fonts, NNStyleEnv(dark = false, width = 400.0, height = 512.0))
        d.schedule = {}
        val field = d.createElement("input", mapOf("value" to NNValue.Str("ab")))
        val control = d.control(field)!!
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                if (event == "change") d.setProps(field, mapOf("value" to NNValue.Str(control.value)))
                return 0
            }
        }
        fun spec() = control.spec(null, fonts, FloatArray(4))
        val initial = spec()
        main.post {
            val view = NNControlView(context, 1f)
            root.addView(view)
            view.apply(initial)
            view.measure(View.MeasureSpec.makeMeasureSpec(300, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(64, View.MeasureSpec.EXACTLY))
            view.layout(0, 0, 300, 64)
            val edit = view.editText!!
            check(edit.requestFocus())
            val ime = edit.onCreateInputConnection(EditorInfo())!!
            edit.setSelection(1)
            check(ime.setComposingText("かな", 1))
            NNCore.post {
                check(field.props["value"]?.string == "aかなb")
                val composing = spec()
                main.post {
                    view.apply(composing)
                    check(edit.selectionStart == 3 && edit.selectionEnd == 3)
                    check(BaseInputConnection.getComposingSpanStart(edit.text) == 1)
                    check(BaseInputConnection.getComposingSpanEnd(edit.text) == 3)
                    check(ime.commitText("仮名", 1))
                    edit.setSelection(1, 3)
                    NNCore.post {
                        check(field.props["value"]?.string == "a仮名b")
                        val committed = spec()
                        main.post {
                            view.apply(committed)
                            check(edit.selectionStart == 1 && edit.selectionEnd == 3)
                            check(BaseInputConnection.getComposingSpanStart(edit.text) == -1)
                            println("controlled composition and selection passed")
                            exitProcess(0)
                        }
                    }
                }
            }
        }
    }
    Looper.loop()
}

// A new EditText can represent the same control after a row leaves and re-enters the window.
// Run on real attached Views, including a tab prepared while invisible.
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.forms.NNControlSpec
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
    val other = View(context).apply { isFocusableInTouchMode = true }
    root.addView(other)
    other.layout(0, 0, 100, 40)
    check(other.requestFocus())
    val page = FrameLayout(context).apply { visibility = View.INVISIBLE }
    root.addView(page)
    page.layout(0, 40, 400, 512)
    fun mount(s: NNControlSpec): NNControlView {
        page.removeAllViews()
        val v = NNControlView(context, 1f)
        page.addView(v)
        v.apply(s)
        v.measure(View.MeasureSpec.makeMeasureSpec(300, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(64, View.MeasureSpec.EXACTLY))
        v.layout(0, 0, 300, 64)
        return v
    }

    main.postDelayed({ error("focus lifetime timed out") }, 30_000)
    NNCore.post {
        val fonts = NNFonts(emptyMap(), null, "", 1f)
        val table = NNStyleTable("""{"v":1,"rem":16}""".toByteArray())
        fun field(auto: Boolean) = NNDocument(table, fonts, NNStyleEnv(dark = false, width = 400.0, height = 512.0)).let { d ->
            d.schedule = {}
            d.control(d.createElement("input", mapOf("inputMode" to NNValue.Str("none"), "autoFocus" to NNValue.Bool(auto))))!!
        }
        val auto = field(true).spec(null, fonts, FloatArray(4))
        val explicit = field(false)
        check(explicit.focus())
        explicit.blur()
        val blurred = explicit.spec(null, fonts, FloatArray(4))
        check(explicit.focus())
        val reissued = explicit.spec(null, fonts, FloatArray(4))
        main.post {
            val first = mount(auto)
            main.post {
                check(other.hasFocus()) { "an invisible tab stole focus" }
                page.visibility = View.VISIBLE
                first.onVisibilityAggregated(true)
                main.post {
                    check(first.hasFocus()) { "the tab lost its pending autofocus" }
                    check(other.requestFocus())
                    mount(auto)
                    main.post {
                        check(other.hasFocus()) { "a recycled input replayed autofocus" }
                        mount(blurred)
                        check(other.hasFocus()) { "a blurred input replayed focus" }
                        check(mount(reissued).hasFocus()) { "an earlier blur overrode the new focus" }
                        check(other.requestFocus())
                        NNCore.post {
                            val afterNativeBlur = explicit.spec(null, fonts, FloatArray(4))
                            main.post {
                                mount(afterNativeBlur)
                                check(other.hasFocus()) { "focus replayed after native blur" }
                                println("focus lifetime passed")
                                exitProcess(0)
                            }
                        }
                    }
                }
            }
        }
    }
    Looper.loop()
}

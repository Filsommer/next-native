// Interactive validation and the keyboard's Previous/Next must bring an unmounted row back as a real,
// focused EditText. Use the same attached, surface-free view root as ViewTransitionAnimations.
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNFocus
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.Flight
import dev.nextnative.forms.NNForms
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNMounter
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val context = testControlContext()
    NNYogaNative.load(1f)
    val main = Handler(Looper.getMainLooper())
    val page = FrameLayout(context)
    attachTestRoot(context, page)
    page.layout(0, 0, 400, 512)
    val mounter = NNMounter(context, 1f)
    var step = 0
    var original: EditText? = null
    main.postDelayed({ error("virtual form focus timed out at step $step") }, 30_000)

    NNCore.post {
        val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
          "html":[[1,"",{"display":"block"}]],"body":[[2,"",{"display":"block","margin":0}]],
          "form":[[3,"",{"display":"block","height":512,"overflowY":"auto"}]],
          "div":[[4,"",{"display":"block"}]],"input":[[5,"",{"display":"block","height":64,"width":200}]]},
          "classes":{"row":[[6,"",{"height":64}]]}}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 512.0))
        val rows = (1..64).joinToString(",") { i ->
            val field = when (i) {
                1 -> """["$","input",null,{"id":"first","inputMode":"none","enterKeyHint":"next"}]"""
                64 -> """["$","input",null,{"id":"last","inputMode":"none","enterKeyHint":"previous","required":true}]"""
                else -> "null"
            }
            """["$","div",null,{"className":"row","children":$field}]"""
        }
        val form = """["$","form",null,{"id":"editor","children":["$","div",null,{"id":"list","children":[$rows]}]}]"""
        val tree = """["$","html",null,{"children":["$","body",null,{"children":$form}]}]"""
        val response = """0:{"f":[[["",{}],[$tree,{},null,false,null],null,false]],"b":"t"}""" + "\n"
        d.schedule = { NNCore.post(it) }
        d.delegate = object : NNDocumentDelegate {
            override fun scroll(document: NNDocument, box: NNBox?, x: Float?, y: Float?, smooth: Boolean, by: Boolean) {
                main.post { box?.view?.scrollContentTo(null, y?.let { Math.round(it) }, false) }
            }
        }
        // A later paint can re-send the same control spec. React only to a new focus request.
        val seen = mutableMapOf<Int, Int>()
        d.onTransaction = { t ->
            val request = t.ops.firstOrNull { op ->
                val spec = op.control ?: return@firstOrNull false
                val id = spec.control.element.id
                spec.focusRequest > spec.focusCancelled && spec.focusRequest > (seen.put(id, spec.focusRequest) ?: 0)
            }
            val field = request?.control?.control?.element
            val name = field?.props?.get("id")?.string
            main.post {
                mounter.apply(t)
                t.root?.let { mounter.viewFor(it) }?.let { if (it.parent == null) page.addView(it) }
                if (request != null) {
                    val want = if (step % 2 == 1) "first" else "last"
                    check(name == want) { "step $step wanted $want, got $name" }
                    val edit = request.box.view?.accessibilityView as EditText
                    val rect = Rect()
                    check(edit.isAttachedToWindow && edit.isFocused && page.findFocus() === edit) { "$name did not take focus" }
                    check(edit.height > 0 && edit.getGlobalVisibleRect(rect) && rect.height() == edit.height &&
                        rect.top >= 0 && rect.bottom <= page.height) {
                        "$name not fully visible at $rect"
                    }
                    when (++step) {
                        1, 2 -> {
                            if (step == 1) {
                                original = edit
                                edit.setText("draft")
                            }
                            val action = if (step == 1) EditorInfo.IME_ACTION_PREVIOUS else EditorInfo.IME_ACTION_NEXT
                            check(edit.imeOptions and EditorInfo.IME_MASK_ACTION == action)
                            edit.onEditorAction(action)
                        }
                        // Back and forward between fields, then wrap in each direction.
                        3, 4, 5, 6 -> {
                            val forward = step == 4 || step == 5
                            if (step == 3) {
                                check(edit !== original && edit.text.toString() == "draft") { "draft did not remount" }
                                edit.append("!")
                            }
                            NNCore.post {
                                if (step == 3) {
                                    val model = d.control(d.element("last")!!)!!
                                    check(model.value == "draft!") { "first edit after remount lost: ${model.value}" }
                                }
                                check(NNFocus.move(d, forward))
                            }
                        }
                        else -> {
                            check(edit.text.toString() == "draft!")
                            NNCore.post {
                                NNForms.reset(d.element("editor")!!, d)
                                d.flush()
                                check(d.control(d.element("last")!!)!!.value.isEmpty())
                                main.post {
                                    check(edit.text.isEmpty()) { "reset left stale text in the remounted field: ${edit.text}" }
                                    println("virtual form focus: validation, Previous, Next, Tab, Shift-Tab, editing and reset passed")
                                    exitProcess(0)
                                }
                            }
                        }
                    }
                }
            }
        }
        d.setRoot(NNTreeRenderer(d).render(Flight.parse(response.toByteArray(), null).tree).root!!)
        d.setVisibleRect(0.0, 512.0)
        d.flush()
        main.post {
            NNCore.post {
                check(d.element("list")!!.virtual != null && d.element("last")!!.box == null)
                check(!NNForms.validate(d.element("editor")!!, true, d))
            }
        }
    }
    Looper.loop()
}

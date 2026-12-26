// A flush can reach main after the exit but before nn-core handles gone, or inside dismiss.
// Drive the two sides in that order without a screen posting gone or an animation clock.
import android.content.Context
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import dev.nextnative.app.NNSheetLayer
import dev.nextnative.app.NNSheetView
import dev.nextnative.app.NNSheetView.State
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNMounter
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{"div":[[0,"",{"display":"block"}]]}}""".toByteArray())
    val failures = mutableListOf<String>()
    fun open(kind: String): Pair<NNDocument, NNElement> {
        val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
        doc.schedule = {} // flush explicitly
        val overlay = doc.createElement("nn-overlay", mapOf("kind" to NNValue.Str(kind), "open" to NNValue.Bool(true)))
        if (kind == "dialog") doc.setProps(overlay, mapOf("data-native-overlay" to NNValue.Str("sheet")))
        doc.append(doc.createElement("div", mapOf("\$nnPart" to NNValue.Str("popup"))), overlay)
        val root = doc.createElement("div", emptyMap())
        doc.append(overlay, root)
        doc.setRoot(root)
        doc.flush()
        return doc to overlay
    }
    for (answer in listOf("unmount", "unmount and flush", "close", "preventDefault", "controlled")) {
        val (doc, overlay) = open("drawer")
        val sheet = doc.sheets.topmost()!!
        val initial = doc.sheets.specs().single()
        val view = NNSheetView(context, NNSheetLayer(context), initial)
        val content = View(context)
        view.update(initial, content)
        view.layout(0, 0, 400, 800)
        view.showAtRest()
        view.dismissByUser("swipe", 0f)
        view.finishAnimation()
        fun commit(expected: State, phase: String) {
            doc.setNeedsFlush()
            doc.flush()
            view.update(doc.sheets.specs().single(), content)
            if (view.state != expected) failures.add("$answer $phase: ${view.state}, expected $expected")
        }
        commit(State.GONE, "before gone")
        val events = mutableListOf<String>()
        doc.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                events.add(event)
                if (event == "dismiss") {
                    commit(State.GONE, "during dismiss")
                    when (answer) {
                        "unmount" -> document.remove(element) // onOpenChange removes the still-open subtree
                        "unmount and flush" -> { document.remove(element); document.flush() }
                        "close" -> document.setProps(element, mapOf("open" to NNValue.Bool(false)))
                        "preventDefault" -> return NNDocument.PREVENT_DEFAULT
                    }
                }
                return 0
            }
        }
        doc.sheets.commitDismiss(initial.key, "swipe")
        doc.sheets.gone(initial.key)
        if (answer.startsWith("unmount") || answer == "close") {
            if (doc.sheets.isSheet(overlay) || sheet.order != initial.order) failures.add("$answer kept a dismissed sheet")
            doc.flush()
            check(doc.sheets.specs().isEmpty())
        } else {
            commit(State.ENTERING, "kept open")
            view.finishAnimation()
            commit(State.UP, "after re-entry")
        }
        check(events == if (answer == "close") listOf("dismiss", "closed") else listOf("dismiss")) { "$answer $events" }
        doc.dispose()
    }
    fun checkTap(layer: NNSheetLayer, blocked: Boolean, phase: String) {
        if (layer.takes(100f, 100f) != blocked) failures.add("$phase: NNInput expected blocked=$blocked")
        val t = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(t, t, action, 100f, 100f, 0)
            if (layer.dispatchTouchEvent(event) != blocked) failures.add("$phase: ${MotionEvent.actionToString(action)} expected blocked=$blocked")
            event.recycle()
        }
    }
    // An open modal blocks a second tap both during exit and before re-entry.
    for (reason in listOf("swipe", "outside-press", "escape-key")) for (accept in listOf(false, true)) {
        val (doc, overlay) = open("drawer")
        val layer = NNSheetLayer(context)
        val mounter = NNMounter(context, 1f)
        layer.apply(doc.sheets.specs(), mounter)
        layer.measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY))
        layer.layout(0, 0, 400, 800)
        val view = layer.overlayTop!!
        view.showAtRest()
        val events = mutableListOf<String>()
        doc.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                events.add(event)
                if (event == "dismiss") {
                    check(payload["reason"] == reason)
                    if (accept) document.setProps(overlay, mapOf("open" to NNValue.Bool(false)))
                }
                return 0
            }
        }
        view.dismissByUser(reason, 0f)
        checkTap(layer, true, "$reason before JS")
        doc.sheets.commitDismiss(view.spec.key, reason)
        doc.flush()
        layer.apply(doc.sheets.specs(), mounter)
        check(view.state == State.LEAVING)
        checkTap(layer, !accept, "$reason leaving, accept=$accept")
        check(events == listOf("dismiss"))
        view.finishAnimation()
        check(view.state == State.GONE && layer.scrimLevel == 0f)
        checkTap(layer, !accept, "after exit, accept=$accept")
        doc.sheets.gone(view.spec.key)
        doc.flush()
        layer.apply(doc.sheets.specs(), mounter)
        check(events == if (accept) listOf("dismiss", "closed") else listOf("dismiss"))
        check(if (accept) layer.childCount == 0 else view.state == State.ENTERING)
        checkTap(layer, !accept, "after gone, accept=$accept")
        doc.dispose()
    }
    // Switch back to a sheet before vanish finishes. A later dismissal must leave the same view in
    // the layer until gone, so a queued open commit can't create a second sheet for that order.
    for (kind in listOf("drawer", "dialog")) for (reason in listOf("swipe", "outside-press")) {
        val (doc, overlay) = open(kind)
        val layer = NNSheetLayer(context)
        val mounter = NNMounter(context, 1f)
        fun applySheets() {
            doc.flush()
            layer.apply(doc.sheets.specs(), mounter)
            layer.measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY))
            layer.layout(0, 0, 400, 800)
        }
        applySheets()
        val view = layer.overlayTop!!
        view.showAtRest()
        doc.setProps(overlay, mapOf("data-native-overlay" to NNValue.Str("inline")))
        applySheets()
        check(view.state == State.LEAVING)
        doc.setProps(overlay, mapOf("data-native-overlay" to NNValue.Str("sheet")))
        applySheets()
        check(view.state == State.ENTERING)
        view.finishAnimation()
        val order = view.spec.order
        view.dismissByUser(reason, 0f)
        view.finishAnimation()
        doc.setNeedsFlush()
        applySheets()
        val current = layer.getChildAt(0) as NNSheetView
        check(current.spec.order == order)
        // Detached views don't run the posted auto-entry.
        if (current.state == State.OFF) current.enter(animated = true)
        if (current !== view || current.state != State.GONE) failures.add("$kind $reason reopened order $order")
        checkTap(layer, true, "$kind $reason still open")
        doc.setProps(overlay, mapOf("open" to NNValue.Bool(false)))
        applySheets()
        checkTap(layer, false, "$kind $reason late close")
        doc.sheets.gone(view.spec.key)
        applySheets()
        if (layer.childCount != 0) failures.add("$kind $reason started another exit: ${current.state}")
        doc.dispose()
    }
    failures.forEach { println("FAILED: $it") }
    if (failures.isNotEmpty()) exitProcess(1)
    println("SheetDismissal: unmount, close, preventDefault, controlled and interrupted drawer/dialog exits passed")
}

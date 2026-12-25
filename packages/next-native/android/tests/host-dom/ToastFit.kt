// ui-sdk-shim-visual-parity (2): a toast viewport asking for `fit` (the UI SDK shim: its <ol> list is shrink-to-fit at the
// region's start, web.css's toast-list) lays every card out as wide as the widest card's max-content, at most the
// viewport's width, at the viewport's start; MAIN laid each card out at the viewport's width (UI SDK's 22rem region: every
// toast 352 wide on a phone, Chrome's content-sized). Cards of text-free boxes (the host JVM has no android.graphics text):
// 200 + 2 × 16 and 120 + 2 × 16 px → both 232 wide; a Base UI viewport (no `fit`) keeps its width. iOS NNToastLayer.layout
// does the same (its toast window needs an app scene: shown by the gallery's shots).
// The fix round: the shim sends UI SDK's list as `list` {gap 8, expanded, fit} over Base UI's pile config, and native
// applies it only while the cards are in flow (web.css's <ol>); shadcn's `absolute` cards on UI SDK (its own collapsed
// pile, as Chrome draws it) keep the pile: viewport-wide, collapsed, gap 12 (MAIN's shim spread the list over every region).
// Usage: java … ToastFitKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]}}""".toByteArray())
    fun n(v: Double) = NNValue.Number(v)
    fun s(v: String) = NNValue.Str(v)
    fun stack(fit: Boolean, list: Boolean = false, absolute: Boolean = false): dev.nextnative.dom.NNToastStack? {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = { }
        fun el(props: Map<String, NNValue>, vararg style: Pair<String, NNValue>, kids: List<NNElement> = emptyList()) =
            d.createElement("div", props + ("style" to NNValue.Obj(mapOf(*style)))).also { e -> for (k in kids) d.append(k, e) }
        fun card(id: String, w: Double) = el(mapOf("\$nnToast" to NNValue.Obj(mapOf("id" to s(id)))), "display" to s("flex"), "padding" to n(16.0),
            *(if (absolute) arrayOf("position" to s("absolute"), "width" to s("100%")) else emptyArray()),
            kids = listOf(el(emptyMap(), "width" to n(w), "height" to n(20.0), "flexShrink" to n(0.0))))
        val config = if (list) mutableMapOf<String, NNValue>("gap" to n(12.0), "peek" to n(12.0), "expanded" to NNValue.Bool(false),
            "list" to NNValue.Obj(mapOf("gap" to n(8.0), "expanded" to NNValue.Bool(true), "fit" to NNValue.Bool(true))))
        else mutableMapOf<String, NNValue>("gap" to n(8.0), "expanded" to NNValue.Bool(true))
        if (fit) config["fit"] = NNValue.Bool(true)
        val viewport = el(mapOf("\$nnToastViewport" to NNValue.Obj(config)), "position" to s("fixed"), "bottom" to n(0.0), "right" to n(0.0),
            "width" to n(352.0), "margin" to n(16.0))
        val toaster = d.createElement("nn-toaster", emptyMap()).also { t -> for (k in listOf(viewport, card("2", 120.0), card("1", 200.0))) d.append(k, t) }
        d.setRoot(d.createElement("html", emptyMap()).also { d.append(toaster, it) }); d.flush(); d.flush()
        return d.toasts.stack
    }
    var fails = 0
    val fitted = stack(true)?.anchor?.toList()
    if (fitted?.getOrNull(0) != 102 || fitted.getOrNull(2) != 696) {
        fails++; println("FAIL ui-sdk-shim-visual-parity (2): a `fit` viewport's cards: anchor $fitted px (x 102 = 34 dp, 696 = 232 dp wide: the widest card; MAIN 1056)")
    }
    val base = stack(false)?.anchor?.toList()
    if (base?.getOrNull(0) != 102 || base.getOrNull(2) != 1056) {
        fails++; println("FAIL ui-sdk-shim-visual-parity (2): a viewport without `fit` keeps its width: anchor $base px (x 102, 1056 = 352 dp wide)")
    }
    val flow = stack(false, list = true)
    if (flow?.anchor?.getOrNull(2) != 696 || flow.expanded != true || flow.gap != 24f) {
        fails++; println("FAIL ui-sdk-shim-visual-parity fix: `list` with cards in flow (UI SDK's web.css): anchor ${flow?.anchor?.toList()}, expanded ${flow?.expanded}, gap ${flow?.gap} px (696 = 232 dp wide, expanded, 24 = 8 dp; MAIN ignored `list`: 1056, collapsed, 36)")
    }
    val pile = stack(false, list = true, absolute = true)
    if (pile?.anchor?.getOrNull(2) != 1056 || pile.expanded != false || pile.gap != 36f) {
        fails++; println("FAIL ui-sdk-shim-visual-parity fix: `list` with absolute cards (shadcn's pile on UI SDK) keeps the pile: anchor ${pile?.anchor?.toList()}, expanded ${pile?.expanded}, gap ${pile?.gap} px (1056 = 352 dp wide, collapsed, 36 = 12 dp)")
    }
    println("ui-sdk-shim-visual-parity toast fit + list: ${4 - fails}/4 passed")
    exitProcess(if (fails == 0) 0 else 1)
}

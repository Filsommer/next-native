// A gesture can add a touch listener or clear a missing data attribute before the scroll starts.
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
        "html":[[1,"",{"display":"block"}]],"div":[[2,"",{"display":"block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    val unsafe = Class.forName("sun.misc.Unsafe")
    val instance = unsafe.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null)
    val screen = unsafe.getMethod("allocateInstance", Class::class.java).invoke(instance, NNScreen::class.java) as NNScreen
    NNScreen::class.java.getDeclaredField("document").also { it.isAccessible = true }.set(screen, d)
    val s = NNIslandScreen(1, screen, true)
    val root = d.createElement("html", emptyMap())
    val el = d.createElement("div", emptyMap(), 27)
    d.append(el, root)
    d.setRoot(root)
    val events = "\$events"
    val absent = """[6,27,{"data-dragging":null}]"""
    fun commit(stream: String, expectLayout: Boolean, allowSkip: Boolean = true) {
        val result = s.applyCommit(stream.toByteArray(), allowSkip)
        check(result == expectLayout) { "Expected layout=$expectLayout for $stream" }
        if (result) d.flush()
    }

    commit(absent, true) // before the first layout
    val before = s.opCount
    commit(absent, false)
    commit("""[6,27,{"$events":["onTouchStart"]}]""", false)
    commit("""[6,27,{"$events":["onTouchStart","onTouchMoveActive","onTouchEnd"]}]""", false)
    check(el.props[events]?.array?.map { it.string } == listOf("onTouchStart", "onTouchMoveActive", "onTouchEnd"))
    check(s.opCount == before + 3 && !el.styleDirty)
    commit("""[6,27,{"$events":["onTouchStart"]}]""", true) // removal
    commit("""[6,27,{"$events":["onTouchMove","onTouchEnd"]}]""", true) // replaced prefix
    commit("""[6,27,{"$events":["onTouchMove","onTouchEnd","onClick"]}]""", true)
    commit("""[6,27,{"$events":["onAnimationsEnd"]}]""", true)
    commit("""[6,27,{"$events":["onAnimationsEnd","onTouchCancel"]}]""", true)
    commit("""[6,27,{"data-dragging":""}]""", true)
    commit("""[6,27,{"data-dragging":""},6,27,{"data-unused":null}]""", false)
    commit("[]", false)
    commit(absent, true)
    check("data-dragging" !in el.props)
    commit("""[6,27,{"aria-hidden":null}]""", true)
    commit("""[6,27,{"data-dragging":null,"title":"active"}]""", true)
    commit("""[6,27,{"data-dragging":null},6,27,{"title":"ended"}]""", true)
    check(el.props["title"]?.string == "ended")
    commit("""[6,27,{"title":"mixed"},6,27,{"data-dragging":null}]""", true)
    commit(absent.dropLast(1), true)
    commit(absent, true, allowSkip = false) // mount or earlier writes in the batch
    d.setNeedsFlush()
    commit(absent, true)
    d.commitPending = true
    commit(absent, true)
    d.commitPending = true
    d.flushForRead()
    commit(absent, true) // the previous layout still needs mounting
    commit(absent, false)
    commit("""[6,999,{"data-dragging":null}]""", true)
    commit("""[1,28,"nn-slot",{}]""", true)
    commit("""[6,28,{"data-dragging":null}]""", true)
    commit("""[10,29,":root"]""", true)
    commit("""[6,29,{"data-dragging":null}]""", true)
    println("TouchCommit: OK")
}

// TalkBack double-taps the last focused node if exploring a label produces no hover target.
// Check the same hit test as hover, with separate control and text bounds for both label forms.
import android.os.Looper
import android.view.View
import dev.nextnative.app.NNAccessibilityProvider
import dev.nextnative.app.NNAXSnapshotBuilder
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNInput
import dev.nextnative.app.NNScreen
import dev.nextnative.app.NNScreenView
import dev.nextnative.dom.NNBox
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNBoxView
import java.io.File

fun main() {
    Looper.prepareMainLooper()
    val context = testControlContext()
    NNYogaNative.load(1f)
    val dir = File(System.getenv("CLASSPATH")!!.substringBefore(':')).parentFile!!
    val styles = File.createTempFile("labels", ".json", dir)
    styles.writeText("""{"v":1,"rem":16,"tags":{
        "html":[[1,"",{"display":"block"}]],"label":[[2,"",{"display":"flex"}]],
        "button":[[4,"",{"display":"block","width":100,"height":20}]],
        "input":[[3,"",{"display":"block","width":20,"height":20}]]}}""")
    val screen = NNScreen(NNBundle(context.assets, 1f, dir = dir, manifest = mapOf("styles" to styles.name)), "/")
    val host = NNScreenView(context)
    host.input = NNInput(screen)
    attachTestRoot(context, host)
    val size = View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY)
    host.measure(size, size)
    host.layout(0, 0, 400, 400)
    host.document.layout(0, 0, 400, 400)
    val d = screen.document
    d.schedule = {}
    d.env = d.env.copy(width = 400.0, height = 400.0)
    val root = d.createElement("html")
    val news = d.createElement("input", mapOf("type" to NNValue.Str("checkbox")))
    val wrap = d.createElement("label")
    d.append(news, wrap)
    d.append(d.createText("News"), wrap)
    val terms = d.createElement("input", mapOf("type" to NNValue.Str("checkbox"), "id" to NNValue.Str("consent")))
    val separate = d.createElement("label", mapOf("htmlFor" to NNValue.Str("consent")))
    d.append(d.createText("Terms"), separate)
    for (el in listOf(wrap, terms, separate)) d.append(el, root)
    d.setRoot(root)
    d.flush()
    fun mount(box: NNBox, x: Int, y: Int, width: Int) {
        val v = NNBoxView(context, false, 1f)
        v.tag = box
        box.view = v
        host.document.addView(v)
        v.layout(x, y, x + width, y + 20)
    }
    mount(news.box!!, 0, 0, 20)
    mount(wrap.box!!.items.first { it.isAnonymous }, 30, 0, 100)
    mount(terms.box!!, 0, 40, 20)
    mount(separate.box!!, 30, 40, 100)
    val provider = NNAccessibilityProvider(host, screen)
    val builder = NNAXSnapshotBuilder()
    provider.update(builder.build(d))
    fun at(x: Int, y: Int) = provider.nodeAtForTests(x, y)?.get("name")
    val boxes = listOf(at(10, 10), at(10, 50))
    check(boxes == listOf("News", "Terms")) { "Control hits: $boxes" }
    val labels = listOf(at(60, 10), at(60, 50))
    check(labels == boxes) { "Label hits: $labels, expected $boxes" }
    check(at(60, 30) == null)
    val cover = d.createElement("button", mapOf("aria-label" to NNValue.Str("Cover")))
    d.append(cover, root)
    d.flush()
    mount(cover.box!!, 30, 0, 100)
    provider.update(builder.build(d))
    check(at(60, 10) == "Cover")
    // A snapshot must discard the association when htmlFor changes, even with the same label box.
    d.setProps(separate, mapOf("htmlFor" to NNValue.Str("missing")))
    d.flush()
    provider.update(builder.build(d))
    check(provider.nodeAtForTests(60, 50)?.get("role") != "checkbox")
    provider.release()
    d.dispose()
    println("Toggle label exploration passed (wrapping, htmlFor, gap, overlay)")
    kotlin.system.exitProcess(0)
}

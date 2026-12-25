// A tall web island at the top follows the page through an x-only clip. Promoting it
// over the native fixed layer instead puts its entire contents in front of dialogs.
import android.content.Context
import android.os.Looper
import android.widget.FrameLayout
import dev.nextnative.app.NNPageScrollView
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNPaint
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.web.NNWebIslandView

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    val page = NNPageScrollView(context)
    val root = FrameLayout(context)
    page.addView(root)
    fun checkParent(x: String, y: String, followsPage: Boolean) {
        val box = NNBoxView(context, false, 1f)
        root.addView(box)
        box.applyPaint(NNPaint.from(NNComputedStyle.initial.apply {
            this[NNProp.overflowX] = NNStyleValue.Keyword(x)
            this[NNProp.overflowY] = NNStyleValue.Keyword(y)
        }))
        val wrapper = FrameLayout(context)
        box.contentView.addView(wrapper)
        val actual = NNWebIslandView.scrollPageOf(wrapper)
        check(actual === (if (followsPage) page else null)) { "overflow $x $y, follows page: ${actual === page}" }
    }
    checkParent("visible", "visible", true)
    checkParent("clip", "visible", true)
    checkParent("visible", "clip", false)
    checkParent("clip", "clip", false)
    checkParent("hidden", "hidden", false)
    checkParent("auto", "hidden", false)
    checkParent("hidden", "auto", false)
    println("Web island scroll parent: 7/7")
}

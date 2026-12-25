// CSS 2.1 §10.3.3, §10.4. No box-sizing reset. Chrome values from the same cases as iOS Tests/DOM.
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""
    {"v":1,"rem":16,"tags":{"html":[[0,"",{"display":"block"}]],"body":[[1,"",{"display":"block","margin":0}]],
      "div":[[1,"",{"display":"block"}]],"main":[[1,"",{"display":"block","margin":"auto","maxWidth":500,
        "paddingTop":24,"paddingRight":18,"paddingBottom":24,"paddingLeft":18}]]},
     "classes":{"short":[[2,"",{"width":80,"height":10}]],"fit":[[3,"",{"width":"fit-content"}]],
       "bar":[[4,"",{"width":640,"height":1}]],"border":[[5,"",{"borderLeftStyle":"solid","borderRightStyle":"solid","borderLeftWidth":2,"borderRightWidth":2}]],
       "end":[[6,"",{"marginRight":0}]],"rtl":[[7,"",{"direction":"rtl"}]],
       "offset":[[8,"",{"position":"relative","maxWidth":80,"left":20}]],
       "back":[[9,"",{"position":"relative","maxWidth":80,"right":20}]]}}
    """.toByteArray())
    var failures = 0
    fun page(width: Double, classes: String, x: Float, outer: Float, inner: Float, fit: Boolean = false, rtl: Boolean = false) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = width, height = 800.0))
        d.schedule = { }
        fun el(tag: String, cls: String, vararg kids: NNElement): NNElement {
            val e = d.createElement(tag, mapOf("className" to NNValue.Str(cls)))
            for (k in kids) d.append(k, e)
            return e
        }
        val content = el("div", "", el("div", "short"))
        val main = el("main", classes, content)
        val parent = if (fit) el("div", "fit", el("div", "bar"), main) else main
        d.setRoot(el("html", "", el("body", if (rtl) "rtl" else "", parent)))
        d.flush()
        val f = main.box!!.layoutFrame
        val w = content.box!!.layoutFrame[2]
        if (f[0] != x || f[2] != outer || w != inner) {
            println("FAIL centered page $width $classes fit=$fit: x ${f[0]}, outer ${f[2]}, inner $w")
            failures++
        }
    }
    page(390.0, "", 0f, 390f, 354f)
    page(800.0, "", 132f, 536f, 500f)
    page(390.0, "border", 0f, 390f, 350f)
    page(800.0, "border", 50f, 540f, 500f, fit = true)
    page(800.0, "border end", 100f, 540f, 500f, fit = true)
    page(390.0, "offset", 157f, 116f, 80f)
    page(390.0, "back", 117f, 116f, 80f, rtl = true) // RTL parent, LTR child (no inheritance in this table)
    page(390.0, "back end", 254f, 116f, 80f)
    check(failures == 0)
    println("centered page: ok")
}

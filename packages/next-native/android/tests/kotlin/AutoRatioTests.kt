// dom/NNAutoRatio.kt (`aspect-ratio: auto <ratio>`, CSS Sizing 4 §5.1): the converter's `[auto, r]` and NNCSSText's
// inline form, resolved as the style pass does: a replaced element's natural ratio (`auto`), else the ratio in the
// content box (a border-box element with px edges laid out as content-box). The layout checks are the iOS DOM suite's
// "css-decisions-build aspect-ratio" block; this is the shared value logic (the Swift twin: DOM/NNAutoRatio.swift).
import dev.nextnative.dom.NNAutoRatio
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import kotlin.system.exitProcess

private var failures = 0
private fun check(ok: Boolean, message: () -> String) { if (!ok) { failures++; println("FAIL ${message()}") } }

fun main() {
    val auto = NNStyleValue.Keyword("auto")
    fun lst(r: Double) = NNStyleValue.Lst(listOf(auto, NNStyleValue.Num(r)))
    // inline / CSSOM text as the converter types the class (inline-parity: `.p6 { aspect-ratio: auto 16/9 }`)
    check(NNCSSText.plain(NNProp.aspectRatio, "auto 16 / 9") == lst(16.0 / 9)) { "auto 16 / 9: ${NNCSSText.plain(NNProp.aspectRatio, "auto 16 / 9")}" }
    check(NNCSSText.plain(NNProp.aspectRatio, "4/3 auto") == lst(4.0 / 3)) { "4/3 auto: ${NNCSSText.plain(NNProp.aspectRatio, "4/3 auto")}" }
    check(NNCSSText.plain(NNProp.aspectRatio, "auto") == auto && NNCSSText.plain(NNProp.aspectRatio, "1 / 0") == auto) { "auto, 1 / 0" }
    check(NNCSSText.plain(NNProp.aspectRatio, "16 / 9") == NNStyleValue.Num(16.0 / 9)) { "16 / 9" }
    check(NNAutoRatio.ratio(lst(2.0)) == 2.0 && NNAutoRatio.ratio(NNStyleValue.Num(2.0)) == null && NNAutoRatio.ratio(auto) == null) { "ratio()" }

    val table = NNStyleTable("""{"v": 1, "classes": {
        "bb": [[1, "", {"boxSizing": "border-box", "width": 320, "padding": 20, "aspectRatio": ["auto", 1.7778]}]],
        "pct": [[2, "", {"boxSizing": "border-box", "width": "100%", "maxWidth": "calc(100% + -10px)", "paddingLeft": 16, "paddingRight": 16, "minHeight": 0, "flexBasis": 200, "aspectRatio": ["auto", 2]}]],
        "cb": [[3, "", {"boxSizing": "content-box", "width": 320, "padding": 20, "aspectRatio": ["auto", 2]}]],
        "nopad": [[4, "", {"boxSizing": "border-box", "width": 320, "aspectRatio": ["auto", 2]}]],
        "pctpad": [[5, "", {"boxSizing": "border-box", "width": 320, "paddingTop": "10%", "aspectRatio": ["auto", 2]}]],
        "pcth": [[6, "", {"boxSizing": "border-box", "height": 100, "paddingTop": "10%", "aspectRatio": ["auto", 2]}]],
        "pctx": [[7, "", {"boxSizing": "border-box", "width": 320, "minWidth": 0, "paddingLeft": "5%", "paddingRight": 4, "aspectRatio": ["auto", 2]}]]
    }}""".toByteArray())
    val env = NNStyleEnv(false, 402.0, 874.0)
    fun style(cls: String, natural: Boolean = false, row: Boolean? = null): NNComputedStyle {
        val s = NNStyleResolver.compute(table.rules("div", cls), table = table, env = env, parent = null)
        NNAutoRatio.resolve(s, NNAutoRatio.ratio(s[NNProp.aspectRatio])!!, natural) { row }
        return s
    }
    val bb = style("bb")
    check(bb[NNProp.boxSizing].keyword == "content-box" && bb[NNProp.width].number == 280.0 && bb[NNProp.aspectRatio].number == 1.7778) {
        "border-box + 20 px padding: content-box ${bb[NNProp.boxSizing]} width ${bb[NNProp.width]} ratio ${bb[NNProp.aspectRatio]}"
    }
    val pct = style("pct", row = true)
    check(pct[NNProp.width] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), NNStyleValue.Num(-32.0)))
        && pct[NNProp.maxWidth] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), NNStyleValue.Num(-42.0)))
        && pct[NNProp.minHeight].number == 0.0 && pct[NNProp.flexBasis].number == 168.0) {
        "percentages as calc(% - edges): ${pct[NNProp.width]} ${pct[NNProp.maxWidth]} ${pct[NNProp.minHeight]} basis ${pct[NNProp.flexBasis]}"
    }
    check(style("pct", row = false)[NNProp.flexBasis].number == 200.0) { "a column item's basis: its vertical edges (none)" }
    val cb = style("cb"); val nopad = style("nopad")
    check(cb[NNProp.width].number == 320.0 && nopad[NNProp.boxSizing].keyword != "content-box" && cb[NNProp.aspectRatio].number == 2.0
        && nopad[NNProp.aspectRatio].number == 2.0) { "content-box, no padding: unchanged sizes" }
    // percentage paddings: a vertical one under an auto height (content-box, the width unchanged); under a px height the
    // border box keeps the ratio (a percentage of the width cannot come off a height); a horizontal one off the width
    val pctpad = style("pctpad"); val pcth = style("pcth"); val pctx = style("pctx")
    check(pctpad[NNProp.boxSizing].keyword == "content-box" && pctpad[NNProp.width].number == 320.0 && pcth[NNProp.boxSizing].keyword != "content-box"
        && pcth[NNProp.height].number == 100.0) { "a vertical % padding: ${pctpad[NNProp.boxSizing]} ${pctpad[NNProp.width]}, under a px height ${pcth[NNProp.boxSizing]}" }
    check(pctx[NNProp.width] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(-5.0), NNStyleValue.Num(316.0))) && pctx[NNProp.minWidth].number == 0.0) {
        "a horizontal % padding: width ${pctx[NNProp.width]} min-width ${pctx[NNProp.minWidth]}"
    }
    val nat = style("bb", natural = true)
    check(nat[NNProp.aspectRatio] == auto && nat[NNProp.width].number == 320.0 && nat[NNProp.boxSizing].keyword != "content-box") { "a known natural ratio: auto" }
    // fix round (the skeptic's inhBS / inhW / inhAR): the style children inherit is the cascade's, not the resolved one
    // (NNDocument keeps a copy in NNElement.autoRatioCascade; layout reads the resolved style; NNYoga.kt counts
    // percentage edges for the content-box ratio). Children of the resolved style were content-box / 280 / a plain ratio.
    val kids = NNStyleTable("""{"v": 1, "classes": {
        "p": [[1, "", {"boxSizing": "border-box", "width": 300, "padding": 20, "aspectRatio": ["auto", 2]}]],
        "k": [[2, "", {"boxSizing": "inherit", "width": "inherit", "aspectRatio": "inherit"}]]
    }}""".toByteArray())
    val parent = NNStyleResolver.compute(kids.rules("div", "p"), table = kids, env = env, parent = null)
    val resolved = parent.copy()
    NNAutoRatio.resolve(resolved, NNAutoRatio.Layout(2.0, false, null))
    val kid = NNStyleResolver.compute(kids.rules("div", "k"), table = kids, env = env, parent = parent)
    check(resolved[NNProp.boxSizing].keyword == "content-box" && resolved[NNProp.width].number == 260.0 && parent[NNProp.width].number == 300.0
        && kid[NNProp.boxSizing].keyword == "border-box" && kid[NNProp.width].number == 300.0 && kid[NNProp.aspectRatio] == lst(2.0)) {
        "children inherit the cascade's style: box-sizing ${kid[NNProp.boxSizing]} width ${kid[NNProp.width]} aspect-ratio ${kid[NNProp.aspectRatio]} (resolved: ${resolved[NNProp.boxSizing]} ${resolved[NNProp.width]})"
    }
    if (failures == 0) println("auto-ratio: all checks passed") else { println("auto-ratio: $failures failed"); exitProcess(1) }
}

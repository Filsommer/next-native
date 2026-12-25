// Twin of the iOS DOM scroll observer test.
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNLayoutAnimations
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""
{"v":1,"rem":16,"inherited":["color"],"tags":{"*":[[0,"",{"display":"block","boxSizing":"border-box"}]]},
 "classes":{"tile":[[1,"",{"opacity":0.2,"height":10}],
                    [2,"",{"opacity":0.8},{"r":[" ",{"a":[["data-visible"]]}]}],
                    [3,"",{"opacity":0.6},{"r":[" ",{"c":["active"]}]}],
                    [4,"",{"height":33},{"r":[" ",{"a":[["data-tall"]]}]}]],
            "bar":[[5,"",{"opacity":0.5},{"a":[["data-scrolled"]]}],
                   [6,"",{"transform":{"${'$'}css":"translateY(12px)"},"filter":{"${'$'}css":"grayscale(1)"},"color":"#ff0000"},{"a":[["data-tint"]]}]],
            "active":[]},
 "descendants":{"region":[[7,"",{"animationPlayState":["paused"]},{"r":[" ",{"a":[["data-away"]]}]}]]}}
""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); while (pending.isNotEmpty()) pending.removeFirst().run() }
    val root = d.createElement("main", mapOf("className" to NNValue.Str("region")))
    val section = d.createElement("section")
    val tile = d.createElement("div", mapOf("className" to NNValue.Str("tile")))
    val bar = d.createElement("header", mapOf("className" to NNValue.Str("bar")))
    d.append(bar, root)
    d.append(section, root)
    d.append(tile, section)
    repeat(48) { d.append(d.createElement("div"), section) }
    d.setRoot(root)
    flush()
    var layouts = 0
    d.delegate = object : NNDocumentDelegate {
        override fun didLayout(document: NNDocument) { layouts++ }
    }
    val before = d.styleComputes
    d.setProps(section, mapOf("data-visible" to NNValue.Str("")))
    d.setProps(section, mapOf("data-visible" to null))
    d.setProps(section, mapOf("data-visible" to NNValue.Str("")))
    d.setProps(bar, mapOf("data-scrolled" to NNValue.Str("")))
    flush()
    check(tile.box?.style?.get(NNProp.opacity)?.number == 0.8 && bar.box?.style?.get(NNProp.opacity)?.number == 0.5)
    check(d.styleComputes - before == 2 && layouts == 0) { "observer computed ${d.styleComputes - before}, layouts $layouts" }
    val next = d.styleComputes
    d.setProps(section, mapOf("className" to NNValue.Str("active")))
    flush()
    check(tile.style?.get(NNProp.opacity)?.number == 0.6 && d.styleComputes - next == 1 && layouts == 0)
    val unchanged = d.styleComputes
    d.setProps(section, mapOf("data-visible" to NNValue.Str("still present")))
    d.setProps(section, mapOf("data-unused" to NNValue.Str("")))
    flush()
    check(d.styleComputes == unchanged && layouts == 0)
    val old = bar.style!!
    d.setProps(bar, mapOf("data-tint" to NNValue.Str("")))
    flush()
    check(listOf(NNProp.color, NNProp.filter, NNProp.transform).all { bar.box?.style?.get(it) != old[it] } && layouts == 0)
    val pause = d.styleComputes
    d.setProps(section, mapOf("data-away" to NNValue.Str("")))
    flush()
    check(section.children.all { it.style?.get(NNProp.animationPlayState)?.list?.firstOrNull()?.keyword == "paused" } &&
        d.styleComputes == pause && layouts == 0)
    d.setProps(section, mapOf("data-away" to null))
    flush()
    check(tile.style?.get(NNProp.animationPlayState)?.list?.firstOrNull()?.keyword == "running" && layouts == 0)
    d.setProps(section, mapOf("className" to null, "data-tall" to NNValue.Str("")))
    flush()
    check(tile.style?.get(NNProp.opacity)?.number == 0.8 && tile.box?.layoutFrame?.get(3) == 33f && layouts > 0)
    checkAttributeInheritance()
    checkPseudoPlayback()
    println("attribute invalidation: ok")
}

// A class rematch can introduce explicit inheritance in the same batch or after
// a parent-only paint. Same rules and write orders as the Swift DOM test.
private fun checkAttributeInheritance() {
    val rules = listOf(
        Triple("opacity", "hot", ""),
        Triple("opacity", "c", ""),
        Triple("animationPlayState", "hot", ""),
        Triple("opacity", "hot", """,{"r":[">",{"c":["b"],"a":[["data-x"]]}]}""")
    )
    val failures = mutableListOf<String>()
    for ((prop, bucket, selector) in rules) {
        val play = prop == "animationPlayState"
        val value = if (play) """["paused"]""" else "0.25"
        val table = NNStyleTable("""
        {"v":1,"rem":16,"inherited":[],"tags":{"*":[[0,"",{"display":"block"}]]},
         "classes":{"b":[[1,"",{"$prop":$value},{"a":[["data-x"]]}]],
                    "$bucket":[[2,"",{"$prop":"inherit"}$selector]]}}
        """.toByteArray())
        for (order in listOf("batch", "reverse", "split", "cold")) {
            val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
            d.schedule = {} // Flush only at the explicit batch boundaries below.
            val root = d.createElement("main")
            val parent = d.createElement("div", mapOf("className" to NNValue.Str("b")))
            val child = d.createElement("div", mapOf("className" to NNValue.Str("c")))
            d.append(parent, root)
            d.append(child, parent)
            d.setRoot(root)
            if (order != "cold") d.flush()
            fun addClass() = d.setProps(child, mapOf("className" to NNValue.Str("c hot")))
            if (order == "reverse") addClass()
            d.setProps(parent, mapOf("data-x" to NNValue.Str("")))
            if (order == "split") d.flush()
            if (order != "reverse") addClass()
            d.flush()
            val actual = if (play) child.style?.get(NNProp.animationPlayState)?.list?.firstOrNull()?.keyword
                         else child.box?.style?.get(NNProp.opacity)?.number?.toString()
            if (actual != (if (play) "paused" else "0.25")) failures.add("inherit $prop .$bucket $selector $order got $actual")
        }
    }
    check(failures.isEmpty()) { failures.joinToString("\n") }
}

// An ancestor flag changes the host's play state. Generated content inherits it outside children.
private fun checkPseudoPlayback() {
    val failures = mutableListOf<String>()
    for (pseudo in listOf("before", "after")) {
        val table = NNStyleTable("""
        {"v":1,"rem":16,"inherited":[],"tags":{"*":[[0,"",{"display":"block"}]]},
         "classes":{"art":[[1,"",{"animationPlayState":["paused"]},{"r":[" ",{"a":[["data-stop"]]}]}],
                           [2,"$pseudo",{"content":"\"\"","display":"block","height":10,"animationName":["pulse"],
                             "animationDuration":[1],"animationTimingFunction":["linear"],
                             "animationIterationCount":["infinite"],"animationPlayState":"inherit"}]]},
         "keyframes":{"pulse":[[0,{"filter":{"${'$'}css":"blur(0px)"}}],[1,{"filter":{"${'$'}css":"blur(8px)"}}]]}}
        """.toByteArray())
        for (resume in listOf(false, true)) {
            NNLayoutAnimations.testClock = 100.0
            val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
            d.schedule = {}
            val root = d.createElement("main")
            val section = d.createElement("section", if (resume) mapOf("data-stop" to NNValue.Str("")) else emptyMap())
            val art = d.createElement("div", mapOf("className" to NNValue.Str("art")))
            d.append(section, root)
            d.append(art, section)
            d.setRoot(root)
            d.flush()
            fun frame(time: Double) {
                NNLayoutAnimations.testClock = time
                d.layoutAnimations.tick(time)
            }
            fun sample(state: String, blur: Double) {
                val host = art.style?.get(NNProp.animationPlayState)?.list?.firstOrNull()?.keyword
                val style = (if (pseudo == "before") art.pseudoBefore else art.pseudoAfter)?.style
                val play = style?.get(NNProp.animationPlayState)?.list?.firstOrNull()?.keyword
                val px = style?.get(NNProp.filter)?.list?.lastOrNull()?.list?.get(1)?.number
                if (host != state || play != state || px != blur)
                    failures.add("::$pseudo expected $state at ${blur}px, got host=$host pseudo=$play blur=$px")
            }
            frame(100.0)
            frame(100.25)
            if (resume) sample("paused", 0.0) else sample("running", 2.0)
            d.setProps(section, mapOf("data-stop" to if (resume) null else NNValue.Str("")))
            d.flush()
            frame(100.75)
            if (resume) sample("running", 4.0) else sample("paused", 2.0)
        }
    }
    NNLayoutAnimations.testClock = null
    check(failures.isEmpty()) { failures.joinToString("\n") }
}

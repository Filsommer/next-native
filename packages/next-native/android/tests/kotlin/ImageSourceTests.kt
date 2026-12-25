// next/image and <img srcset> (model/NNImageSource.kt), and innerHTML (model/NNHTMLFragment.kt), over the vectors ios/Tests/Flight/main.swift reads too:
// nextImage's outputs are Next's getImgProps (src/compiler/test/image-source.test.ts), chosen's Chrome's selection.
import dev.nextnative.model.*
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { checks++; if (!ok) failures.add(message()) }

private fun value(x: Any?): NNValue = when (x) {
    is String -> NNValue.Str(x)
    is Boolean -> NNValue.Bool(x)
    is Number -> NNValue.Number(x.toDouble())
    is Map<*, *> -> NNValue.Obj(x.entries.associate { (k, v) -> k as String to value(v) })
    else -> NNValue.Null
}

fun main(args: Array<String>) {
    @Suppress("UNCHECKED_CAST")
    val v = NNJSON.parse(File(args[0]).readBytes()) as Map<String, Any?>
    val base = v["config"] as Map<*, *>
    for (c in v["nextImage"] as List<*>) {
        c as Map<*, *>
        val config = NNImageConfig.from(base + ((c["config"] as? Map<*, *>) ?: emptyMap<Any, Any>()))!!
        val p = (c["props"] as Map<*, *>).entries.associate { (k, x) -> k as String to value(x) }
        fun int(x: NNValue?) = x?.number ?: x?.string?.toDoubleOrNull()
        val a = NNImageSource.nextImage(p["src"]!!.string!!, if (p["fill"]?.bool == true) null else int(p["width"]), int(p["quality"]),
            p["sizes"]?.string, p["unoptimized"]?.bool == true, config)
        val out = c["out"] as Map<*, *>
        check(a.src == out["src"] && a.srcSet == out["srcSet"] && a.sizes == out["sizes"]) { "next/image ${c["props"]}: $a" }
    }
    for (c in v["chosen"] as List<*>) {
        c as Map<*, *>
        val props = (c["props"] as Map<*, *>).entries.associate { (k, x) -> k as String to value(x) }
        val got = NNImageSource.chosen(props, NNJSON.asDouble(c["viewportWidth"])!!, NNJSON.asDouble(c["scale"])!!)
        check(got == c["out"]) { "srcset ${c["props"]} at ${c["viewportWidth"]} × ${c["scale"]}: $got" }
    }
    for (c in v["optimizedLocal"] as List<*>) {
        c as Map<*, *>
        val got = NNImageSource.optimizedLocalPath(c["src"] as String, c["path"] as String, c["dangerouslyAllowSVG"] == true)
        check(got == c["out"]) { "optimizer URL ${c["src"]}: $got" }
    }
    // media queries (NNMediaQuery) and <picture> source selection (pictureSource then chosen)
    fun env(m: Map<*, *>) = NNMediaEnv(NNJSON.asDouble(m["width"])!!, NNJSON.asDouble(m["height"]) ?: 0.0, NNJSON.asDouble(m["scale"]) ?: 1.0,
        m["dark"] == true, m["canHover"] == true, m["reduceMotion"] == true, m["contrastMore"] == true, m["reduceTransparency"] == true)
    for (c in v["media"] as List<*>) {
        c as Map<*, *>
        val got = NNMediaQuery.matches(c["query"] as String, env(c["env"] as Map<*, *>))
        check(got == c["out"]) { "media ${c["query"]} ${c["env"]}: $got" }
    }
    // color-gamut is the twins' own: the views draw sRGB (render/NNColors.kt; Chrome on that surface answers srgb only)
    val gamut = listOf("(color-gamut: srgb)", "(color-gamut: p3)", "(color-gamut: rec2020)", "(color-gamut)", "not (color-gamut: p3)")
        .map { NNMediaQuery.matches(it, NNMediaEnv(402.0, 874.0, 3.0, false, false, false, false, false)) }
    check(gamut == listOf(true, false, false, true, true)) { "media color-gamut on Android (srgb, p3, rec2020, bare, not p3): $gamut" }
    for (c in v["picture"] as List<*>) {
        c as Map<*, *>
        val e = env(c["env"] as Map<*, *>)
        val not = (c["notDecoded"] as List<*>).toSet()
        val sources = (c["sources"] as List<*>).map { s -> (s as Map<*, *>).entries.associate { (k, x) -> k as String to value(x) } }
        val img = (c["img"] as Map<*, *>).entries.associate { (k, x) -> k as String to value(x) }
        val got = NNImageSource.chosen(NNImageSource.pictureSource(sources, e) { it !in not } ?: img, e)
        check(got == c["out"]) { "picture ${c["about"]}: $got" }
    }
    // next/image of an app with its own images.loaderFile: the module map's `island` makes it an island (else native)
    val img = "[project]/node_modules/next/dist/client/image-component.js"
    val map = dev.nextnative.flight.NNModuleMap.json("""{"1":{"path":"$img","builtin":null,"internal":null,"island":true},"2":{"path":"$img","builtin":null,"internal":null}}""".toByteArray())
    check(map.resolve("1").builtin == null && map.resolve("2").builtin == "next/image") { "next/image island flag: ${map.resolve("1")} ${map.resolve("2")}" }

    // dangerouslySetInnerHTML (model/NNHTMLFragment.kt) over the vectors ios/Tests/Flight/main.swift reads too
    fun plain(x: NNValue): Any? = when (x) {
        is NNValue.Str -> x.value
        is NNValue.Bool -> x.value
        is NNValue.Obj -> x.members.mapValues { plain(it.value) }
        else -> null
    }
    fun json(nodes: List<NNNode>): List<Any?> = nodes.map { n ->
        when (n) {
            is NNNode.Element -> mapOf("tag" to n.tag, "props" to n.props.mapValues { plain(it.value) }, "children" to json(n.children))
            is NNNode.Text -> n.value
            else -> null
        }
    }
    @Suppress("UNCHECKED_CAST")
    val html = NNJSON.parse(File(args[1]).readBytes()) as Map<String, Any?>
    for (c in html["cases"] as List<*>) {
        c as Map<*, *>
        val got = json(NNHTMLFragment.parse(c["html"] as String))
        check(got == c["out"]) { "innerHTML ${c["html"]}: $got" }
    }
    if (failures.isEmpty()) println("image sources and innerHTML: $checks checks passed")
    else { failures.forEach { println("FAIL: $it") }; exitProcess(1) }
}

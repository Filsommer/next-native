// juno-gap-system-dark-class-vars through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// block of that name. An appearance setting (light / dark / system): with dark mode themed on <html> (`:root.dark`), a
// real `@media (prefers-color-scheme: dark)` follows the system's appearance (the converter's `os-dark` atom:
// NNStyleEnv.osDark), not the theme class. Chrome 157: `<html class="system">` in OS dark takes the media block's
// `:root.system` tokens, live. Usage: java … SystemDarkKt (yoga-fixtures/run.sh compiles it with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.roundToInt
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""
{"v": 1, "rem": 16, "local": [], "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]],
   ":root": [[292, "os-dark", {"--surface": "#141414"}, {"c": ["system"]}]]},
 "classes": {"swatch": [[289, "", {"backgroundColor": {"${'$'}css": "var(--surface)"}, "height": 10}]],
   "u": [[290, "os-dark", {"color": "#ff0000"}]], "system": [], "dark": [], "light": []},
 "vars": {"light": {"--surface": "#ffffff"}, "dark": {"--surface": "#141414"}},
 "darkRoot": ["class", "dark"]}
""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val swatch = d.createElement("div", mapOf("className" to NNValue.Str("swatch u")))
    val body = d.createElement("body"); d.append(swatch, body)
    val html = d.createElement("html", mapOf("className" to NNValue.Str("system"))); d.append(body, html)
    d.setRoot(html)
    flush()
    fun state(): String {
        val bg = swatch.style?.get(NNProp.backgroundColor)?.color; val ink = swatch.style?.get(NNProp.color)?.color
        return "${bg?.let { (it.r * 255).roundToInt() } ?: -1} ${if (ink?.r == 1.0 && ink.g == 0.0) "red" else "ink"}"
    }
    // the setting as the page renders it (`<html className={theme}>` from a cookie): system, light, dark, system again
    fun theme(c: String) { d.setProps(html, mapOf("className" to NNValue.Str(c))); flush() }
    val states = arrayListOf(state()) // system, OS light
    d.env = d.env.copy(osDark = true); flush()
    states.add(state()) // system, OS dark (live)
    theme("light")
    states.add(state()) // light chosen, OS dark: light tokens, the media utility still dark
    d.env = d.env.copy(osDark = false); theme("dark")
    states.add(state()) // dark chosen, OS light
    theme("system")
    states.add(state()) // system, OS light
    val want = listOf("255 ink", "20 red", "255 red", "20 ink", "255 ink")
    val failures = ArrayList<String>()
    if (states != want) failures.add("system appearance with a theme class (os-dark): $states, Chrome: $want")
    // the same tokens in the theme block and a media block (Tailwind's `@custom-variant dark` over both, the Shop):
    // `darkSystem`, the dark scheme is <html>'s theme or the system's appearance (MAIN: the theme only)
    val shopTable = NNStyleTable("""
{"v": 1, "rem": 16, "local": [], "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]},
 "classes": {"bg": [[3, "", {"height": 10}], [3, "light", {"backgroundColor": "#ffffff"}], [3, "dark", {"backgroundColor": "#0a0a0a"}]], "dark": []},
 "vars": {"light": {"--bg": "#ffffff"}, "dark": {"--bg": "#0a0a0a"}}, "darkRoot": ["class", "dark"], "darkSystem": true}
""".toByteArray())
    val sd = NNDocument(shopTable, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    sd.schedule = { pending.add(it) }
    fun sflush() { sd.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val bg = sd.createElement("div", mapOf("className" to NNValue.Str("bg")))
    val sbody = sd.createElement("body"); sd.append(bg, sbody)
    val shtml = sd.createElement("html"); sd.append(sbody, shtml)
    sd.setRoot(shtml); sflush()
    fun sstate() = bg.style?.get(NNProp.backgroundColor)?.color?.let { (it.r * 255).roundToInt() } ?: -1
    val shop = arrayListOf(sstate()) // OS light
    sd.env = sd.env.copy(osDark = true); sflush(); shop.add(sstate()) // OS dark (live)
    sd.env = sd.env.copy(osDark = false); sd.setProps(shtml, mapOf("className" to NNValue.Str("dark"))); sflush(); shop.add(sstate()) // the theme class, light system
    sd.setProps(shtml, mapOf("className" to NNValue.Str(""))); sflush(); shop.add(sstate())
    if (shop != listOf(255, 10, 10, 255)) failures.add("darkSystem (theme or system): $shop, Chrome: [255, 10, 10, 255]")
    // a media root block `:root:not(.light)` before a `:root.dark` block (the skeptic's edge G): `light+os-dark` entry
    // outside `.light`, and since juno-gap-system-dark-class-vars-fix the class reading the var reads <html>'s entry (MAIN
    // folded it per scheme: 255 in OS dark without a class while inline var() took 20). iOS: the same block in DOM main.swift
    val edgeTable = NNStyleTable("""
{"v": 1, "rem": 16, "local": [], "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]],
   ":root": [[293, "light+os-dark", {"--surface": "#141414"}, {"n": [{"c": ["light"]}]}]]},
 "classes": {"swatch": [[289, "", {"backgroundColor": {"${'$'}css": "var(--surface)"}, "height": 10}]],
   "u": [[290, "os-dark", {"color": "#ff0000"}]], "dark": [], "light": []},
 "vars": {"light": {"--surface": "#ffffff"}, "dark": {"--surface": "#141414"}},
 "darkRoot": ["class", "dark"]}
""".toByteArray())
    val ed = NNDocument(edgeTable, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    ed.schedule = { pending.add(it) }
    fun eflush() { ed.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val esw = ed.createElement("div", mapOf("className" to NNValue.Str("swatch u")))
    val ebody = ed.createElement("body"); ed.append(esw, ebody)
    val ehtml = ed.createElement("html"); ed.append(ebody, ehtml)
    ed.setRoot(ehtml); eflush()
    fun estate(): String {
        val ebg = esw.style?.get(NNProp.backgroundColor)?.color; val ink = esw.style?.get(NNProp.color)?.color
        return "${ebg?.let { (it.r * 255).roundToInt() } ?: -1} ${if (ink?.r == 1.0 && ink.g == 0.0) "red" else "ink"}"
    }
    fun etheme(c: String) { ed.setProps(ehtml, mapOf("className" to NNValue.Str(c))); eflush() }
    val edge = arrayListOf(estate()) // no class, OS light
    ed.env = ed.env.copy(osDark = true); eflush(); edge.add(estate()) // no class, OS dark (live): the system's tokens
    etheme("light"); edge.add(estate()) // light chosen, OS dark: light tokens, the media utility still dark
    etheme("dark"); edge.add(estate()) // dark chosen, OS dark
    ed.env = ed.env.copy(osDark = false); eflush(); edge.add(estate()) // dark chosen, OS light
    etheme(""); edge.add(estate()) // no class, OS light
    val edgeWant = listOf("255 ink", "20 red", "255 red", "20 red", "20 ink", "255 ink")
    if (edge != edgeWant) failures.add("media root block + light / dark theme blocks: $edge, Chrome: $edgeWant")
    // a media root block with the dark theme's very tokens plus later `:root.light` / `:root.dark` blocks (the skeptic's
    // edge A): darkSystem (folded per scheme) and lightRoot: light chosen on a dark phone stays light (MAIN: 20)
    val lightTable = NNStyleTable("""
{"v": 1, "rem": 16, "local": [], "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]},
 "classes": {"swatch": [[289, "", {"height": 10}], [289, "light", {"backgroundColor": "#ffffff"}], [289, "dark", {"backgroundColor": "#141414"}]], "dark": [], "light": []},
 "vars": {"light": {"--surface": "#ffffff"}, "dark": {"--surface": "#141414"}},
 "darkRoot": ["class", "dark"], "darkSystem": true, "lightRoot": ["class", "light"]}
""".toByteArray())
    val ld = NNDocument(lightTable, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    ld.schedule = { pending.add(it) }
    fun lflush() { ld.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val lsw = ld.createElement("div", mapOf("className" to NNValue.Str("swatch")))
    val lbody = ld.createElement("body"); ld.append(lsw, lbody)
    val lhtml = ld.createElement("html"); ld.append(lbody, lhtml)
    ld.setRoot(lhtml); lflush()
    fun lstate() = lsw.style?.get(NNProp.backgroundColor)?.color?.let { (it.r * 255).roundToInt() } ?: -1
    fun ltheme(c: String) { ld.setProps(lhtml, mapOf("className" to NNValue.Str(c))); lflush() }
    val lights = arrayListOf(lstate()) // no class, OS light
    ld.env = ld.env.copy(osDark = true); lflush(); lights.add(lstate()) // no class, OS dark (live)
    ltheme("light"); lights.add(lstate()) // light chosen, OS dark
    ltheme("dark"); lights.add(lstate()) // dark chosen, OS dark
    ld.env = ld.env.copy(osDark = false); lflush(); lights.add(lstate()) // dark chosen, OS light
    ltheme(""); lights.add(lstate()) // no class, OS light
    if (lights != listOf(255, 20, 255, 20, 20, 255)) failures.add("darkSystem + lightRoot: $lights, Chrome: [255, 20, 255, 20, 20, 255]")
    for (f in failures) println("FAIL system-dark: $f")
    println("system-dark: 4 checks, ${failures.size} failures")
    if (failures.isNotEmpty()) exitProcess(1)
}

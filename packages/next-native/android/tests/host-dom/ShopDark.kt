// root-media-custom-properties through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's block
// of that name. The Shop's theme (examples/shop/app/globals.css: tokens on `:root` under Tailwind's `@custom-variant
// dark`, a media block and a `:where(.dark, .dark *)` block) as the converter writes it (ios/Tests/Style/fixtures/
// shop-theme.json, kept current by styles.test.ts): the page follows the system's appearance, live, as in Chrome 157.
// Usage: java … ShopDarkKt <shop-theme.json> (yoga-fixtures/run.sh compiles it with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.math.roundToInt
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val d = NNDocument(NNStyleTable(File(args[0]).readBytes()), NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    // the Shop's markup: <body> (base layer: bg-background text-foreground), a card, its muted text, an input's dark: tint
    val muted = d.createElement("p", mapOf("className" to NNValue.Str("text-muted-foreground")))
    val input = d.createElement("div", mapOf("className" to NNValue.Str("border dark:bg-input/30")))
    val card = d.createElement("div", mapOf("className" to NNValue.Str("bg-card text-card-foreground")))
    d.append(muted, card); d.append(input, card)
    val body = d.createElement("body"); d.append(card, body)
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); flush()
    fun hex(c: dev.nextnative.style.NNColor?) = c?.let { "%02x%02x%02x%02x".format((it.r * 255).roundToInt(), (it.g * 255).roundToInt(), (it.b * 255).roundToInt(), (it.a * 255).roundToInt()) } ?: "-"
    fun state() = listOf(hex(body.style?.get(NNProp.backgroundColor)?.color), hex(body.style?.get(NNProp.color)?.color),
        hex(card.style?.get(NNProp.backgroundColor)?.color), hex(muted.style?.get(NNProp.color)?.color),
        hex(input.style?.get(NNProp.backgroundColor)?.color)).joinToString(" ")
    // the shell sets both on an appearance change (NNScreen.env); `dark` may then follow <html>'s theme (NNDocument.env)
    fun os(dark: Boolean) { d.env = d.env.copy(dark = dark, osDark = dark); flush() }
    val got = arrayListOf(state()) // OS light
    os(true); got.add(state()) // OS dark, while shown
    os(false); got.add(state()) // back to light
    d.setProps(html, mapOf("className" to NNValue.Str("dark"))); flush(); got.add(state()) // the web's Account → Dark (`.dark`), light system
    d.setProps(html, mapOf("className" to NNValue.Str(""))); flush()
    // the Shop's oklch tokens in sRGB, light and dark (body bg / ink, card bg, muted ink, input bg); the scheme as in Chrome 157
    val light = "ffffffff 0a0a0aff ffffffff 737373ff 00000000"
    val dark = "0a0a0aff fafafaff 171717ff a1a1a1ff ffffff0b"
    val want = listOf(light, dark, light, dark)
    val failures = ArrayList<String>()
    if (got != want) failures.add("the Shop's theme (OS light, OS dark live, light, .dark): $got, want: $want")
    for (f in failures) println("FAIL shop-dark: $f")
    println("shop-dark: 1 check, ${failures.size} failures")
    if (failures.isNotEmpty()) exitProcess(1)
}

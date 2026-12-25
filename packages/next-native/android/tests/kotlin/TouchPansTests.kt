// touch-action's value at run time (style/NNTouchPans.kt, the twin of iOS's NNTouchAction.pans(_:)): the vectors of
// ios/Tests/DOM's "touch-action fix" block. A value the converter never checked (an inline style, a custom property's)
// that is not valid CSS is no declaration, as in Chrome: all pans (touch-action-skeptic §3.2; MAIN 2ef2dd13: bogus -> 0,
// `pan-x pan-left` -> 3, `pan-y none` -> 12). Finger bits: 1 right, 2 left, 4 down, 8 up.

import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNTouchPans
import kotlin.system.exitProcess

fun main() {
    val vectors = listOf(
        null to 15, "auto" to 15, "none" to 0, "manipulation" to 15, "pan-x" to 3, "pan-y" to 12, "pan-left" to 1,
        "pan-right  pan-down" to 10, "PAN-Y pinch-zoom" to 12, "pinch-zoom" to 0, "pan-x pan-y" to 15, "pan-left pan-up pinch-zoom" to 5,
        // invalid: dropped (Chrome: all pans)
        "bogus" to 15, "pan-x pan-left" to 15, "pan-y none" to 15, "auto pan-x" to 15, "none none" to 15,
        "pinch-zoom pinch-zoom" to 15, "manipulation pan-x" to 15, "" to 15, " " to 15,
    )
    val failures = vectors.mapNotNull { (k, want) ->
        val got = NNTouchPans.of(k?.let { NNStyleValue.Keyword(it) })
        if (got == want) null else "touch-action '${k}': $got (want $want)"
    }
    failures.forEach { println("FAIL $it") }
    println("touch-action pans: ${vectors.size - failures.size}/${vectors.size}")
    if (failures.isNotEmpty()) exitProcess(1)
}

// `touch-action`'s value as the runtimes read it at run time (render/NNScrollLatch.kt NNTouchAction, the twin of iOS's
// DOM/NNScrollLatch.swift NNTouchAction.pans(_:)): its own file so the JVM tests (tests/kotlin/TouchPansTests.kt) reach it.
package dev.nextnative.style

object NNTouchPans {
    /** Finger directions: 1 right (`pan-left`), 2 left, 4 down (`pan-up`), 8 up. */
    const val ALL = 15

    /** The pans of a computed `touch-action`. A value that is not `auto | none | manipulation | [pan-x | pan-left |
     *  pan-right] || [pan-y | pan-up | pan-down] || pinch-zoom` (an inline style or a custom property's, which no
     *  converter checked: `bogus`, `pan-x pan-left`, `pan-y none`) is dropped as Chrome drops it: all pans. */
    fun of(v: NNStyleValue?): Int {
        val k = v?.keyword ?: return ALL
        if (k == "auto") return ALL // the initial value: most boxes
        val words = k.lowercase().split(' ', '\t', '\n').filter { it.isNotEmpty() } // an inline style keeps its case
        if (words.size == 1 && words[0] == "none") return 0
        var bits = 0
        var groups = 0 // 1 the x group, 2 the y group, 4 pinch-zoom: each at most once
        for (w in words) {
            val gb = when (w) {
                "pan-x" -> 0x103
                "pan-left" -> 0x101
                "pan-right" -> 0x102
                "pan-y" -> 0x20c
                "pan-up" -> 0x204
                "pan-down" -> 0x208
                "pinch-zoom" -> 0x400 // no page zoom natively
                else -> return ALL // auto / manipulation (alone: all), none with others, an unknown word
            }
            val g = gb shr 8
            if (groups and g != 0) return ALL
            groups = groups or g
            bits = bits or (gb and 15)
        }
        return if (groups == 0) ALL else bits
    }
}

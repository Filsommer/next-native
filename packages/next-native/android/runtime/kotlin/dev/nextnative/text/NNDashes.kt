package dev.nextnative.text

import kotlin.math.abs
import kotlin.math.floor

/** The dots or dashes of dotted and dashed decoration lines. Pure Kotlin so the JVM harness checks it; the Swift twin is
 *  NNTextDecoration.dashes (NNTextLayout.swift, in CSS px with the drawing's scale). */
object NNDashes {
    /** (on, gap; device px) for a dotted or dashed line `length` px long and `t` px thick, as Blink strokes them
     *  (StyledStrokeData, measured on Chrome 157's captures at DPR 1, 2 and 3; Chrome paints in device px): square dots t
     *  wide with a nominal gap t; dashes 3t with a nominal gap 2t below 3 px of thickness, 2t with a gap t from 3 px;
     *  fitted so the line starts and ends with a whole dot or dash (SelectBestDashGap). null: a dashed line no longer
     *  than two dashes is solid. */
    fun of(style: String, length: Float, t: Float): FloatArray? {
        val on = if (style == "dotted") t else t * (if (t >= 3) 2 else 3)
        val nominal = if (style == "dotted") t else t * (if (t >= 3) 1 else 2)
        if (style == "dashed" && length <= 2 * on) return null
        if (length < 2 * on) return floatArrayOf(on, length)
        val fewest = floor((length + nominal) / (on + nominal)); val most = fewest + 1
        val wide = if (fewest > 1) (length - fewest * on) / (fewest - 1) else Float.POSITIVE_INFINITY
        val narrow = (length - most * on) / (most - 1)
        return floatArrayOf(on, if (narrow <= 0 || abs(wide - nominal) < abs(narrow - nominal)) wide else narrow)
    }
}

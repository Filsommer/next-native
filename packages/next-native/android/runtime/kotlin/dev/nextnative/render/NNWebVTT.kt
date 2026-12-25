// WebVTT (W3C WebVTT §6): the cue model and the file parser of render/NNCaptions.kt, pure Kotlin (the JVM suite runs its
// vectors: android/tests/kotlin/DateValueTests.kt); the twin of NNVTTCue / NNWebVTT in ios/Runtime/DOM/NNCaptions.swift.

package dev.nextnative.render

import kotlin.math.max

data class NNVTTCue(
    var id: String = "", var start: Double = 0.0, var end: Double = 0.0,
    /** null: `auto`. A number of lines when `snapToLines`, else a percentage of the video's height. */
    var line: Double? = null, var snapToLines: Boolean = true, var lineAlign: String = "start",
    /** null: `auto` (from `align`). */
    var position: Double? = null, var positionAlign: String = "auto", var size: Double = 100.0, var align: String = "center",
    /** The cue's text as the file has it (VTTCue.text). */
    var text: String = "", var runs: List<Run> = emptyList(),
) {
    data class Run(var text: String, val bold: Boolean = false, val italic: Boolean = false, val underline: Boolean = false)

    fun json(): Map<String, Any?> = mapOf("id" to id, "startTime" to start, "endTime" to end, "text" to text, "line" to (line ?: "auto"),
        "snapToLines" to snapToLines, "position" to (position ?: "auto"), "size" to size, "align" to align, "lineAlign" to lineAlign,
        "positionAlign" to positionAlign)
}

/** The WebVTT file format's parser (W3C WebVTT §6), as NNWebVTT.swift. */
object NNWebVTT {
    fun parse(source: String): List<NNVTTCue>? {
        val lines = source.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        var first = lines.firstOrNull() ?: return null
        if (first.startsWith("﻿")) first = first.substring(1)
        if (!first.startsWith("WEBVTT") || !(first.length == 6 || first[6] == ' ' || first[6] == '\t')) return null
        val cues = ArrayList<NNVTTCue>()
        var i = 1
        while (i < lines.size && lines[i].isNotEmpty()) i++ // the header's other lines
        while (i < lines.size) {
            while (i < lines.size && lines[i].isEmpty()) i++
            val block = ArrayList<String>()
            while (i < lines.size && lines[i].isNotEmpty()) { block.add(lines[i]); i++ }
            if (block.isEmpty()) break
            val k = if (block[0].contains("-->")) 0 else 1
            if (k >= block.size || !block[k].contains("-->")) continue
            val cue = timing(block[k]) ?: continue
            if (k == 1) cue.id = block[0]
            cue.text = block.subList(k + 1, block.size).joinToString("\n")
            cue.runs = runs(cue.text)
            cues.add(cue)
        }
        return cues
    }

    /** `(hh:)mm:ss.ttt`. */
    fun timestamp(s: String): Double? {
        val parts = s.split(":")
        if (parts.size != 2 && parts.size != 3) return null
        val sec = parts.last().split(".")
        if (sec.size != 2 || sec[0].length != 2 || sec[1].length != 3 || !sec.all { p -> p.all { it in '0'..'9' } }) return null
        val s0 = sec[0].toInt(); val ms = sec[1].toInt()
        val mm = parts[parts.size - 2]
        if (s0 >= 60 || mm.length != 2 || !mm.all { it in '0'..'9' } || mm.toInt() >= 60) return null
        // hours: two or more digits (beyond a Long's: none, as the Swift twin's Int)
        val h = if (parts.size == 3) (if (parts[0].length >= 2 && parts[0].all { it in '0'..'9' }) parts[0].toLongOrNull() ?: return null else return null) else 0L
        return h * 3600.0 + mm.toInt() * 60 + s0 + ms / 1000.0
    }

    /** WebVTT's percentage: ASCII digits, optionally "." and more digits, then "%", 0..100 (toDoubleOrNull would take
     *  "+5", "1e1", "5d", "0x1p4"). The Swift twin's. */
    private fun percent(s: String): Double? {
        if (!s.endsWith("%") || !DECIMAL.matches(s.dropLast(1))) return null
        val n = s.dropLast(1).toDouble()
        return if (n <= 100.0) n else null
    }
    private val DECIMAL = Regex("[0-9]+(\\.[0-9]+)?")

    /** The timings line and its settings (WebVTT §6.3: an invalid setting is skipped). */
    fun timing(line: String): NNVTTCue? {
        val parts = line.split("-->")
        if (parts.size < 2) return null
        val start = timestamp(parts[0].trim()) ?: return null
        val tokens = parts.drop(1).joinToString("-->").split(' ', '\t').filter { it.isNotEmpty() }
        val end = tokens.firstOrNull()?.let { timestamp(it) } ?: return null
        val cue = NNVTTCue(start = start, end = end)
        for (t in tokens.drop(1)) {
            val colon = t.indexOf(':')
            if (colon < 0) continue
            val name = t.substring(0, colon); val value = t.substring(colon + 1)
            val pair = value.split(",", limit = 2)
            when (name) {
                "line" -> {
                    val p = percent(pair[0])
                    if (p != null) { cue.line = p; cue.snapToLines = false }
                    else if (DECIMAL.matches(pair[0].removePrefix("-"))) { cue.line = pair[0].toDouble(); cue.snapToLines = true }
                    else continue
                    if (pair.size == 2 && pair[1] in setOf("start", "center", "end")) cue.lineAlign = pair[1]
                }
                "position" -> {
                    val p = percent(pair[0]) ?: continue
                    cue.position = p
                    if (pair.size == 2 && pair[1] in setOf("line-left", "center", "line-right")) cue.positionAlign = pair[1]
                }
                "size" -> percent(value)?.let { cue.size = it }
                "align" -> if (value in setOf("start", "center", "end", "left", "right")) cue.align = value
            }
        }
        return cue
    }

    /** The cue text's runs: `<b>`, `<i>`, `<u>` style them; other tags keep their text; `<rt>` text is dropped. */
    fun runs(text: String): List<NNVTTCue.Run> {
        val out = ArrayList<NNVTTCue.Run>()
        var b = 0; var it = 0; var u = 0; var rt = 0
        var i = 0
        while (i < text.length) {
            val close = if (text[i] == '<') text.indexOf('>', i) else -1
            if (close >= 0) {
                var tag = text.substring(i + 1, close)
                val closing = tag.startsWith("/")
                if (closing) tag = tag.substring(1)
                val name = tag.takeWhile { c -> c != '.' && c != ' ' && c != '\t' }
                val d = if (closing) -1 else 1
                when (name) { "b" -> b = max(0, b + d); "i" -> it = max(0, it + d); "u" -> u = max(0, u + d); "rt" -> rt = max(0, rt + d) }
                i = close + 1
                continue
            }
            var next = text.indexOf('<', i + 1)
            if (next >= 0 && text.indexOf('>', next) < 0) next = -1
            if (next < 0) next = text.length
            if (rt == 0) {
                val t = entities(text.substring(i, next))
                val last = out.lastOrNull()
                if (last != null && last.bold == (b > 0) && last.italic == (it > 0) && last.underline == (u > 0)) last.text += t
                else out.add(NNVTTCue.Run(t, b > 0, it > 0, u > 0))
            }
            i = next
        }
        return out
    }

    private val NAMED = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "lrm" to "‎", "rlm" to "‏", "nbsp" to " ", "quot" to "\"", "apos" to "'")

    fun entities(s: String): String {
        if (!s.contains('&')) return s
        val out = StringBuilder()
        var i = 0
        while (i < s.length) {
            val amp = s.indexOf('&', i)
            if (amp < 0) { out.append(s, i, s.length); break }
            out.append(s, i, amp)
            val semi = s.indexOf(';', amp + 1)
            if (semi > amp && semi - amp - 1 <= 8) {
                val name = s.substring(amp + 1, semi)
                var ch = NAMED[name]
                if (ch == null && name.startsWith("#")) {
                    val num = name.substring(1)
                    val v = if (num.startsWith("x") || num.startsWith("X")) num.substring(1).toIntOrNull(16) else num.toIntOrNull()
                    if (v != null && Character.isValidCodePoint(v)) ch = String(Character.toChars(v))
                }
                if (ch != null) { out.append(ch); i = semi + 1; continue }
            }
            out.append('&')
            i = amp + 1
        }
        return out.toString()
    }
}

package dev.nextnative.runtime

import android.content.res.AssetManager
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.util.zip.Inflater

/** What the stub shows: the route's payload as text. */
class StubResult(val route: String, val rows: Int, val texts: Int, val bytes: Int, val parseMs: Double, val yoga: String, val text: String)

/** libnn.so's stub entry points (stub/jni/nn_stub.cpp). */
object NNStubNative {
  /** Lays out a row of three flex-grow children in a `width`-wide Yoga root; returns their frames as text. */
  @JvmStatic external fun yogaProbe(width: Float): String
}

/**
 * The stub's reading of the bundle: manifest.json, the route's payload (a `.rscz` decodes through [NNPayloadZ]) and a
 * minimal walk over the Flight rows that collects the text children of server elements. The real parser is A1's
 * dev.nextnative.flight port; this only proves the pipeline end to end.
 */
object StubPayload {
  fun load(assets: AssetManager, requested: String?): StubResult {
    val t0 = SystemClock.elapsedRealtimeNanos()
    val yoga = try {
      System.loadLibrary("nn")
      NNStubNative.yogaProbe(360f)
    } catch (e: Throwable) {
      "libnn: ${e.javaClass.simpleName} ${e.message}"
    }
    val manifest = try { JSONObject(assets.open("nn/manifest.json").use { String(it.readBytes()) }) } catch (e: Throwable) { null }
      ?: return StubResult("-", 0, 0, 0, 0.0, yoga, "next-native (stub): no assets/nn/manifest.json in this APK\n\n$yoga")
    val route = requested ?: manifest.optString("initialRoute", "/")
    val file = manifest.optJSONObject("routes")?.optString(route, null)
      ?: return StubResult(route, 0, 0, 0, 0.0, yoga, "next-native (stub): route $route is not in the bundle\n\n$yoga")
    val raw = assets.open("nn/$file").use { it.readBytes() }
    val bytes = if (file.endsWith(".rscz")) NNPayloadZ(raw).readAll() else raw
    val rows = FlightRows.parse(bytes)
    val texts = ArrayList<String>()
    for (id in rows.ids()) FlightRows.collect(rows.value(id), rows, texts, false, 0)
    val ms = (SystemClock.elapsedRealtimeNanos() - t0) / 1e6
    val app = manifest.optJSONObject("app")
    val head = buildString {
      append("next-native Android (phase A pipeline stub)\n")
      append("app ${app?.optString("name")} · build ${manifest.optString("buildId")}\n")
      append("route $route ← assets/nn/$file (${raw.size} B${if (raw.size != bytes.size) " → ${bytes.size} B" else ""})\n")
      append("${rows.count} rows · ${texts.size} text runs · ${"%.1f".format(ms)} ms on nn-core\n")
      append("yoga: $yoga\n")
      append(rows.errors.take(3).joinToString("") { "JSON error $it\n" })
      append("\n")
    }
    val body = texts.take(400).joinToString("\n")
    return StubResult(route, rows.count, texts.size, bytes.size, ms, yoga, head + body)
  }
}

/**
 * Flight rows by id: `<hex id>:<value>\n`, where the value is JSON, a tagged row (`I[…]`, `HL[…]`, `E{…}`, …) or a
 * text row `T<hex length>,<bytes>` without a newline.
 */
class FlightRows private constructor(private val values: HashMap<Int, Any?>, private val texts: HashMap<Int, String>, val count: Int, val errors: List<String>) {
  fun root(): Any? = values[0]
  fun ids(): List<Int> = values.keys.sorted()
  fun value(id: Int): Any? = values[id]
  fun text(id: Int): String? = texts[id]

  companion object {
    fun parse(b: ByteArray): FlightRows {
      val values = HashMap<Int, Any?>()
      val texts = HashMap<Int, String>()
      val errors = ArrayList<String>()
      var i = 0
      var count = 0
      while (i < b.size) {
        var id = 0
        while (i < b.size && b[i] != ':'.code.toByte()) { id = id * 16 + Character.digit(b[i].toInt().toChar(), 16); i++ }
        i++ // ':'
        if (i >= b.size) break
        count++
        if (b[i] == 'T'.code.toByte()) {
          i++
          var len = 0
          while (b[i] != ','.code.toByte()) { len = len * 16 + Character.digit(b[i].toInt().toChar(), 16); i++ }
          i++
          texts[id] = String(b, i, len, Charsets.UTF_8)
          i += len
          continue
        }
        var end = i
        while (end < b.size && b[end] != '\n'.code.toByte()) end++
        var start = i
        while (start < end && b[start].toInt().toChar().isLetter()) start++ // the row tag: I, HL, E, D, W, …
        if (start == i) values[id] = try { JSONTokener(String(b, start, end - start, Charsets.UTF_8)).nextValue() } catch (e: Throwable) { errors.add("row ${id.toString(16)}: ${e.message?.take(120)}"); null }
        i = end + 1
      }
      return FlightRows(values, texts, count, errors)
    }

    private val SKIP = setOf("head", "script", "style", "link", "meta", "title", "template", "noscript")

    private val REF = Regex("^\\$[L@]?([0-9a-f]+)$")

    /**
     * Text children of elements. The stub walks every row in id order instead of following references (a page reaches
     * its layout through the router tree, not through `children`); a reference to a text row (`T`) is its text. Objects
     * (the router tree of row 0, segment data) are walked through all their values; only strings in an element's
     * `children` count as text.
     */
    fun collect(v: Any?, rows: FlightRows, out: MutableList<String>, inChildren: Boolean, depth: Int) {
      if (depth > 400 || out.size > 2000) return
      when (v) {
        is JSONArray -> {
          if (v.length() >= 4 && v.opt(0) == "$") {
            val type = v.opt(1)
            if (type is String && type in SKIP) return
            val props = v.opt(3) as? JSONObject ?: return
            if (props.has("children")) collect(props.opt("children"), rows, out, true, depth + 1)
          } else {
            for (k in 0 until v.length()) collect(v.opt(k), rows, out, inChildren, depth + 1)
          }
        }
        is JSONObject -> for (k in v.keys()) collect(v.opt(k), rows, out, false, depth + 1)
        is String -> {
          val ref = REF.find(v)
          when {
            ref != null -> {
              val text = rows.text(ref.groupValues[1].toInt(16))
              if (inChildren && text != null && text.isNotBlank()) out.add(text.trim())
            }
            v.startsWith("$$") && inChildren -> out.add(v.substring(1))
            v.startsWith("$") -> {}
            inChildren && v.isNotBlank() -> out.add(v.trim())
          }
        }
        is Number -> if (inChildren) out.add(v.toString())
      }
    }
  }
}

/**
 * A `.rscz` payload: the `.rsc` bytes zlib-compressed in 64 KiB blocks (compiler platform 'android', bundle.ts
 * writeZlibBlocks). Layout as iOS's LZFSE one (NNPayloadFile.swift): "pbzz" and the block size as a big-endian UInt64,
 * then per block its raw and stored sizes (big-endian UInt64) and the bytes, zlib (RFC 1950) or stored as is when
 * both sizes are equal. The runtime reads ranges block by block; the stub decodes it whole.
 */
class NNPayloadZ(private val file: ByteArray) {
  private fun u64(at: Int): Long { var v = 0L; for (k in 0 until 8) v = (v shl 8) or (file[at + k].toLong() and 0xff); return v }

  fun readAll(): ByteArray {
    require(file.size >= 12 && String(file, 0, 4, Charsets.US_ASCII) == "pbzz") { "not a pbzz payload" }
    val blockSize = u64(4).toInt()
    val blocks = ArrayList<Triple<Int, Int, Int>>() // offset, stored size, raw size
    var at = 12
    var total = 0
    while (at + 16 <= file.size) {
      val raw = u64(at).toInt()
      val size = u64(at + 8).toInt()
      require(total % blockSize == 0 && raw in 0..blockSize && size in 0..(file.size - at - 16)) { "corrupt block at $at" }
      blocks.add(Triple(at + 16, size, raw))
      total += raw
      at += 16 + size
    }
    require(at == file.size) { "trailing bytes" }
    val out = ByteArray(total)
    var pos = 0
    val inflater = Inflater()
    for ((off, size, raw) in blocks) {
      if (size == raw) System.arraycopy(file, off, out, pos, raw)
      else {
        inflater.reset()
        inflater.setInput(file, off, size)
        var n = 0
        while (n < raw) n += inflater.inflate(out, pos + n, raw - n).also { require(it > 0 || !inflater.needsInput()) { "short block" } }
      }
      pos += raw
    }
    inflater.end()
    return out
  }
}

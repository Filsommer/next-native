// React render throughput on the real islands, for the engine bake-off:
// `am start … --es NNRoute /feed/client --es NNJSBench feed` (the demo's 5,000-row client list: filter, unfilter,
// shuffle, append) or `--es NNRoute /search --es NNJSBench search` (the Shop's live search over 5,000 products, one
// keystroke at a time). Runs on nn-core after the launch mount (whose time is in the NNJS line); each step dispatches
// the event as native would (`__nnDispatch`) and runs React's scheduler timers until idle. Per step: wall time, JS time
// (wall minus the Kotlin upcalls: commit decoding and op application, logging, web natives), op-application time and
// op count. One logcat line "NNJSBench {…}".
//
// Phase B1 adds `--es NNRoute /glass --es NNJSBench small` (the node:vm reference's "small update": 300 changes of the
// MaterialSwitch select, ops and latency of each) and `--es NNRoute /feed/animated --es NNJSBench animmount` (acceptance
// 5: the 5,000-row list mounts on nn-core, laid out there too, while main runs the page's CSS spinner; main's frames
// during that window come from NNFrameLog. The rows' transactions are counted and dropped: without phase C's virtual
// lists that many views do not fit the heap).
//
// The phone run adds a second pass to `search` (measurement only, after the timed steps): the same keystrokes with
// Intl.NumberFormat / Intl.DateTimeFormat construction, NumberFormat#format and Number#toLocaleString counted (and the
// time spent in them) per keystroke, to see whether the Shop builds formatters per row ("intlCounted").

package dev.nextnative.js

import android.os.SystemClock
import android.util.Log
import dev.nextnative.dom.NNElement
import dev.nextnative.model.NNValue
import org.json.JSONArray
import org.json.JSONObject

object NNJSBench {
    private const val TAG = "NNJSBench"

    fun run(name: String, islands: NNIslands) {
        // the animation probe reports main's frames of the mount window and of the second after it
        if (name == "animmount") android.os.Handler(android.os.Looper.myLooper()!!).postDelayed({ runNow(name, islands) }, 1500)
        else runNow(name, islands)
    }

    private fun runNow(name: String, islands: NNIslands) {
        val e = islands.engine ?: return
        val out = JSONObject()
        out.put("bench", name)
        out.put("engine", NNJSEngine.engineName)
        out.put("mount", JSONObject(islands.timings as Map<*, *>))
        out.put("pssAfterMountKB", android.os.Debug.getPss())
        try {
            when (name) {
                "feed" -> feed(e, islands, out)
                "search" -> search(e, islands, out)
                "small" -> small(e, islands, out)
                "animmount" -> {
                    out.put("animmount", JSONObject(islands.animMount as Map<*, *>))
                    out.put("mainFrames", NNFrameLog.report())
                }
                else -> out.put("error", "unknown bench $name")
            }
        } catch (x: Throwable) {
            out.put("error", x.toString())
        }
        out.put("heapEnd", JSONObject(e.stats()))
        out.put("pssEndKB", android.os.Debug.getPss())
        val g0 = SystemClock.elapsedRealtimeNanos()
        e.gc()
        out.put("gcMs", (SystemClock.elapsedRealtimeNanos() - g0) / 1e6)
        out.put("heapAfterGc", JSONObject(e.stats()))
        out.put("pssAfterGcKB", android.os.Debug.getPss())
        islands.writeFile("nn-jsbench.json", out.toString())
        Log.i(TAG, out.toString()) // cut at ~4 KB by logcat: the file has all of it
        islands.releaseFlush()
    }

    private fun step(e: NNJSEngine, islands: NNIslands, label: String, block: () -> Unit): JSONObject {
        val ops0 = opCount(islands)
        val up0 = e.upcallNanos
        val ap0 = islands.applyNanos
        val t0 = SystemClock.elapsedRealtimeNanos()
        block()
        val timers = islands.runDueTimers()
        val t1 = SystemClock.elapsedRealtimeNanos()
        return JSONObject().put("step", label).put("ms", r((t1 - t0) / 1e6)).put("jsMs", r((t1 - t0 - (e.upcallNanos - up0)) / 1e6))
            .put("applyMs", r((islands.applyNanos - ap0) / 1e6)).put("ops", opCount(islands) - ops0).put("timers", timers)
    }

    private fun feed(e: NNJSEngine, islands: NNIslands, out: JSONObject) {
        val root = islands.document?.root ?: return
        fun button(text: String) = find(root) { it.handles("onClick") && it.textContent.trim() == text }
        val steps = JSONArray()
        for (round in 1..5) {
            val popular = button("Popular only") ?: throw IllegalStateException("no 'Popular only' button")
            steps.put(step(e, islands, "filter") { dispatch(e, popular, "onClick", "{}") })
            val all = button("Show all") ?: throw IllegalStateException("no 'Show all' button")
            steps.put(step(e, islands, "unfilter") { dispatch(e, all, "onClick", "{}") })
            val shuffle = button("Shuffle") ?: throw IllegalStateException("no 'Shuffle' button")
            steps.put(step(e, islands, "shuffle") { dispatch(e, shuffle, "onClick", "{}") })
        }
        val append = button("Append 500") ?: throw IllegalStateException("no 'Append 500' button")
        steps.put(step(e, islands, "append500") { dispatch(e, append, "onClick", "{}") })
        out.put("steps", steps)
        out.put("rows", find(root) { it.tag == "p" && it.textContent.endsWith(" rows") }?.textContent)
    }

    /** The MaterialSwitch select changed 300 times (5 values in turn), as the js-engine spike's "small updates". */
    private fun small(e: NNJSEngine, islands: NNIslands, out: JSONObject) {
        val root = islands.document?.root ?: return
        val select = find(root) { it.tag == "select" && it.handles("onChange") } ?: throw IllegalStateException("no select")
        val values = listOf("glass", "glass-clear", "blur", "none", "auto")
        val ms = ArrayList<Double>()
        var lastOps = 0L
        for (i in 0 until 300) {
            val v = NNJSONWriter.write(values[i % values.size])
            val s = step(e, islands, "small") { dispatch(e, select, "onChange", """{"value":$v,"target":{"value":$v}}""") }
            ms.add(s.getDouble("ms"))
            lastOps = s.getLong("ops")
        }
        val warm = ms.drop(50).sorted()
        out.put("smallOps", lastOps)
        out.put("smallMedianMs", warm[warm.size / 2])
        out.put("smallP99Ms", warm[(warm.size * 0.99).toInt().coerceAtMost(warm.size - 1)])
    }

    private fun search(e: NNJSEngine, islands: NNIslands, out: JSONObject) {
        val root = islands.document?.root ?: return
        val input = find(root) { it.props["data-testid"]?.string == "search-input" } ?: throw IllegalStateException("no search input")
        val steps = JSONArray()
        val words = listOf("headphones", "lamp", "nimbus", "wat")
        for (word in words) {
            for (i in 1..word.length) steps.put(type(e, islands, input, word.substring(0, i), root))
            steps.put(type(e, islands, input, "", root))
        }
        out.put("steps", steps)
        try {
            e.call("eval", INTL_COUNTERS)
            val counted = JSONArray()
            for (word in words) {
                for (i in 1..word.length) counted.put(countedType(e, islands, input, word.substring(0, i), root))
                counted.put(countedType(e, islands, input, "", root))
            }
            out.put("intlCounted", counted)
        } catch (x: Throwable) {
            out.put("intlCountedError", x.toString())
        }
    }

    private const val INTL_COUNTERS = """(function () {
  var c = globalThis.__nnIntlCount = { newNumberFormat: 0, format: 0, toLocaleString: 0, newDateTimeFormat: 0, intlMs: 0 };
  var now = function () { return performance.now(); };
  var NF = Intl.NumberFormat;
  var d = Object.getOwnPropertyDescriptor(NF.prototype, "format");
  if (d && d.get) Object.defineProperty(NF.prototype, "format", { configurable: true, get: function () { var f = d.get.call(this); return function (x) { c.format++; var t = now(); var r = f(x); c.intlMs += now() - t; return r; }; } });
  else if (d && typeof d.value === "function") { var fv = d.value; NF.prototype.format = function (x) { c.format++; var t = now(); var r = fv.call(this, x); c.intlMs += now() - t; return r; }; }
  function NumberFormat(a, b) { c.newNumberFormat++; var t = now(); var r = new NF(a, b); c.intlMs += now() - t; return r; }
  NumberFormat.prototype = NF.prototype; NumberFormat.supportedLocalesOf = NF.supportedLocalesOf;
  Intl.NumberFormat = NumberFormat;
  var DTF = Intl.DateTimeFormat;
  function DateTimeFormat(a, b) { c.newDateTimeFormat++; var t = now(); var r = new DTF(a, b); c.intlMs += now() - t; return r; }
  DateTimeFormat.prototype = DTF.prototype; DateTimeFormat.supportedLocalesOf = DTF.supportedLocalesOf;
  Intl.DateTimeFormat = DateTimeFormat;
  var tls = Number.prototype.toLocaleString;
  Number.prototype.toLocaleString = function () { c.toLocaleString++; var t = now(); var r = tls.apply(this, arguments); c.intlMs += now() - t; return r; };
  return 1;
})()"""

    private fun countedType(e: NNJSEngine, islands: NNIslands, input: NNElement, text: String, root: NNElement): JSONObject {
        e.call("eval", "(function () { var c = globalThis.__nnIntlCount; for (var k in c) c[k] = 0; return 1; })()")
        val s = type(e, islands, input, text, root)
        val c = JSONObject(e.call("eval", "JSON.stringify(globalThis.__nnIntlCount)") as String)
        c.put("intlMs", r(c.optDouble("intlMs")))
        return s.put("intl", c)
    }

    private fun type(e: NNJSEngine, islands: NNIslands, input: NNElement, text: String, root: NNElement): JSONObject {
        val q = NNJSONWriter.write(text)
        val s = step(e, islands, "type:$text") { dispatch(e, input, "onChange", """{"value":$q,"target":{"value":$q}}""") }
        // the count line ("1,234 results") checks pluralize() / toLocaleString through the engine's Intl
        find(root) { it.tag == "p" && Regex("^[\\d,]+ results?$").matches(it.textContent) }?.let { s.put("results", it.textContent) }
        return s
    }

    private fun dispatch(e: NNJSEngine, el: NNElement, event: String, payload: String) {
        e.call("__nnDispatch", el.id.toDouble(), event, payload)
    }

    private fun NNElement.handles(event: String): Boolean =
        id > 0 && (props["\$events"] as? NNValue.Arr)?.items?.any { it.string == event } == true

    private fun find(el: NNElement, predicate: (NNElement) -> Boolean): NNElement? {
        if (predicate(el)) return el
        for (c in el.children) find(c, predicate)?.let { return it }
        return null
    }

    private fun opCount(islands: NNIslands): Long = islands.opCountNow

    private fun r(x: Double) = Math.round(x * 100) / 100.0
}

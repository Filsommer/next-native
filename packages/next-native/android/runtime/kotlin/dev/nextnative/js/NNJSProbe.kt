// Engine diagnostics for the bake-off (`--ez NNJSProbe true`, after the launch mount): ECMAScript feature probes (the
// js-engine spike's list), the Intl the Shop needs (format.ts's prices, counts and dates) and the rest of ECMA-402,
// Intl call cost, and what errors look like (message, stack, stack overflow, string limits, unhandled rejections, an
// error inside the bundle's own code). One logcat line "NNJSProbe {…}". Probes run as source through indirect eval, so
// one that does not parse fails alone.
// The phone run (BENCHMARK-ANDROID "PHONE") adds `intlDetail`: the per-call cost of each Intl path the Shop takes
// (lib/format.ts's formatPrice and pluralize verbatim, Number#toLocaleString, constructing formatters), run twice
// (pass 1 first thing in the probe, so its first construction is the process's first Intl use unless the islands
// used Intl at launch, as the Shop's format.ts does at module scope).

package dev.nextnative.js

import android.os.SystemClock
import android.util.Log
import org.json.JSONObject

object NNJSProbe {
    private val FEATURES = linkedMapOf(
        "es2015 let-loop closures" to "(()=>{const f=[];for(let i=0;i<3;i++)f.push(()=>i);return f.map(g=>g()).join()===\"0,1,2\"})()",
        "es2015 TDZ throws" to "(()=>{try{x;let x=1;return false}catch(e){return e instanceof ReferenceError}})()",
        "es2015 class + extends + super" to "(()=>{class A{m(){return 1}}class B extends A{m(){return super.m()+1}}return new B().m()===2})()",
        "es2015 generators" to "(()=>{function*g(){yield 1;yield 2}return [...g()].join()===\"1,2\"})()",
        "es2015 Proxy/Reflect" to "new Proxy({}, {get:()=>7}).x===7 && Reflect.ownKeys({a:1}).length===1",
        "es2017 async/await" to "typeof (async()=>{await 1})().then===\"function\"",
        "es2018 async generators + for-await" to "(()=>{async function*g(){yield 1}return typeof g().next===\"function\"})()",
        "es2018 regexp named groups/lookbehind/dotAll" to "/(?<y>\\d{4})/.exec(\"2026\").groups.y===\"2026\" && /(?<=\\$)\\d+/.exec(\"\$42\")[0]===\"42\" && /a.b/s.test(\"a\\nb\")",
        "es2018 regexp unicode property escapes" to "/\\p{Lu}/u.test(\"Á\") && /\\p{Script=Greek}/u.test(\"α\")",
        "es2020 BigInt" to "(2n**64n).toString()===\"18446744073709551616\"",
        "es2021 WeakRef / FinalizationRegistry" to "typeof WeakRef===\"function\" && typeof FinalizationRegistry===\"function\"",
        "es2022 class fields / private / static block / #x in" to "(()=>{class A{#p=1;static s;static{A.s=2}has(o){return #p in o}get(){return this.#p}#m(){return 3}m(){return this.#m()}}const a=new A();return a.get()===1&&A.s===2&&a.has(a)&&a.m()===3})()",
        "es2022 at / hasOwn / error cause / regexp d flag" to "[1,2].at(-1)===2 && Object.hasOwn({a:1},\"a\") && new Error(\"x\",{cause:1}).cause===1 && /a/d.exec(\"a\").indices[0][0]===0",
        "es2023 findLast / toSorted / toSpliced / with" to "[1,2,3].findLast(x=>x<3)===2 && [3,1].toSorted().join()===\"1,3\" && [1,2].with(0,5)[0]===5 && [1,2,3].toSpliced(0,1).length===2",
        "es2023 change-array-by-copy (values)" to "[3,1,2].toSorted().join()===\"1,2,3\" && [1,2,3].toReversed().join()===\"3,2,1\" && [1,2,3].toSpliced(1,1,9,8).join()===\"1,9,8,3\" && new Uint8Array([3,1]).toSorted().join()===\"1,3\" && [1,2,3].findLastIndex(x=>x<3)===1",
        "es2024 Object.groupBy / Map.groupBy" to "Object.groupBy([1,2,3],x=>x%2?\"o\":\"e\").o.length===2 && Map.groupBy([1],x=>x).size===1",
        "es2024 Promise.withResolvers" to "typeof Promise.withResolvers===\"function\"",
        "es2024 regexp v flag" to "/[\\p{L}--[a-z]]/v.test(\"A\")",
        "es2024 ArrayBuffer resize/transfer" to "(()=>{const b=new ArrayBuffer(1,{maxByteLength:4});b.resize(4);return b.byteLength===4 && typeof b.transfer===\"function\"})()",
        "es2024 String isWellFormed" to "\"a\".isWellFormed()===true",
        "es2025 Set methods" to "new Set([1,2]).union(new Set([3])).size===3",
        "es2025 Iterator helpers" to "typeof Iterator===\"function\" && [1,2,3].values().map(x=>x*2).toArray().join()===\"2,4,6\"",
        "es2025 Promise.try" to "typeof Promise.try===\"function\"",
        "es2025 RegExp.escape" to "typeof RegExp.escape===\"function\" && new RegExp(RegExp.escape(\"a.b*c(1)\")).test(\"xa.b*c(1)\") && !new RegExp(RegExp.escape(\"a.b\")).test(\"aXb\")",
        "es2025 Float16Array" to "typeof Float16Array===\"function\"",
        "es2025 duplicate named groups" to "/(?<a>x)|(?<a>y)/.exec(\"y\").groups.a===\"y\"",
        "es2026 Array.fromAsync" to "typeof Array.fromAsync===\"function\"",
        "es2026 Uint8Array base64" to "typeof Uint8Array.fromBase64===\"function\"",
        "es2026 Error.isError" to "typeof Error.isError===\"function\"",
        "es2026 using / DisposableStack" to "typeof DisposableStack===\"function\"",
        "queueMicrotask builtin" to "typeof queueMicrotask===\"function\"",
        "structuredClone builtin" to "typeof structuredClone===\"function\"",
        "TextEncoder builtin" to "typeof TextEncoder===\"function\"",
        "Function.prototype.toString source" to "(function f(a){return a+1}).toString().includes(\"a+1\")",
        "Error.captureStackTrace (V8 API)" to "typeof Error.captureStackTrace===\"function\"",
        "Date.parse ISO + toISOString" to "new Date(Date.parse(\"2026-10-08T01:02:03Z\")).toISOString()===\"2026-10-08T01:02:03.000Z\"",
        "Intl object" to "typeof Intl===\"object\"",
        "Intl.NumberFormat currency" to "new Intl.NumberFormat(\"en-US\",{style:\"currency\",currency:\"USD\"}).format(1234.5)===\"\$1,234.50\"",
        "Intl.NumberFormat currency maximumFractionDigits 0" to "new Intl.NumberFormat(\"en-US\",{style:\"currency\",currency:\"USD\",maximumFractionDigits:0}).format(50)===\"\$50\"",
        "Intl.NumberFormat de-DE" to "new Intl.NumberFormat(\"de-DE\").format(1234.5)===\"1.234,5\"",
        "Intl.NumberFormat compact" to "new Intl.NumberFormat(\"en\",{notation:\"compact\"}).format(1234)===\"1.2K\"",
        "Intl.NumberFormat percent" to "new Intl.NumberFormat(\"en-US\",{style:\"percent\"}).format(0.256)===\"26%\"",
        "Intl.NumberFormat formatToParts" to "new Intl.NumberFormat(\"en-US\").formatToParts(1234.5).length===4",
        "Intl.DateTimeFormat" to "new Intl.DateTimeFormat(\"en-US\",{timeZone:\"UTC\",year:\"numeric\",month:\"short\",day:\"numeric\"}).format(new Date(0))===\"Jan 1, 1970\"",
        "Intl.DateTimeFormat dateStyle" to "new Intl.DateTimeFormat(\"en-US\",{timeZone:\"UTC\",dateStyle:\"medium\"}).format(new Date(0))===\"Jan 1, 1970\"",
        "Intl.DateTimeFormat formatToParts" to "new Intl.DateTimeFormat(\"en-US\",{timeZone:\"UTC\"}).formatToParts(new Date(0)).some(p=>p.type===\"year\"&&p.value===\"1970\")",
        "Intl.Collator" to "new Intl.Collator(\"de\").compare(\"ä\",\"z\")<0",
        "Intl.PluralRules" to "new Intl.PluralRules(\"en\").select(1)===\"one\" && new Intl.PluralRules(\"en\").select(2)===\"other\"",
        "Intl.PluralRules ordinal" to "new Intl.PluralRules(\"en\",{type:\"ordinal\"}).select(2)===\"two\"",
        "Intl.RelativeTimeFormat" to "new Intl.RelativeTimeFormat(\"en\").format(-1,\"day\")===\"1 day ago\"",
        "Intl.ListFormat" to "new Intl.ListFormat(\"en\").format([\"a\",\"b\",\"c\"])===\"a, b, and c\"",
        "Intl.Segmenter" to "typeof Intl.Segmenter===\"function\"",
        "Intl.DisplayNames" to "typeof Intl.DisplayNames===\"function\"",
        "Intl.Locale" to "typeof Intl.Locale===\"function\"",
        "Intl.Locale weekInfo" to "new Intl.Locale(\"en-GB\").getWeekInfo().firstDay===1 && new Intl.Locale(\"en-US\").weekInfo.firstDay===7 && new Intl.Locale(\"en-US\").getWeekInfo().weekend.join()===\"6,7\"",
        "Intl.Locale maximize" to "new Intl.Locale(\"en\").maximize().toString()===\"en-Latn-US\" && new Intl.Locale(\"de-AT\").region===\"AT\" && new Intl.Locale(\"ar\").getTextInfo().direction===\"rtl\"",
        "Intl.DateTimeFormat formatRange" to "/^May 4\\s*\u2013\\s*10$/.test(new Intl.DateTimeFormat(\"en-US\",{timeZone:\"UTC\",month:\"short\",day:\"numeric\"}).formatRange(new Date(Date.UTC(2026,4,4)),new Date(Date.UTC(2026,4,10))))",
        "Intl.supportedValuesOf timeZone" to "Intl.supportedValuesOf(\"timeZone\").includes(\"Europe/London\") && Intl.supportedValuesOf(\"currency\").includes(\"EUR\")",
        "Number toLocaleString en-US" to "(1234.5).toLocaleString(\"en-US\")===\"1,234.5\"",
        "Number toLocaleString (5000) for pluralize" to "(5000).toLocaleString(\"en-US\")===\"5,000\"",
        "Date toLocaleDateString" to "new Date(0).toLocaleDateString(\"en-US\",{timeZone:\"UTC\"})===\"1/1/1970\"",
        "String localeCompare" to "\"a\".localeCompare(\"b\")<0 && \"ä\".localeCompare(\"z\",\"de\")<0",
    )

    /** What the Shop's lib/format.ts and its islands print (the actual strings, compared in the report); each alone. */
    private val SHOP_STRINGS = linkedMapOf(
        "cents" to "new Intl.NumberFormat(\"en-US\", { style: \"currency\", currency: \"USD\" }).format(1234.5)",
        "whole" to "new Intl.NumberFormat(\"en-US\", { style: \"currency\", currency: \"USD\", maximumFractionDigits: 0 }).format(50)",
        "big" to "new Intl.NumberFormat(\"en-US\", { style: \"currency\", currency: \"USD\" }).format(1234567.891)",
        "negative" to "new Intl.NumberFormat(\"en-US\", { style: \"currency\", currency: \"USD\" }).format(-0.5)",
        "count" to "(5000).toLocaleString(\"en-US\") + \" results\"",
        "date" to "new Intl.DateTimeFormat(\"en-US\", { month: \"short\", day: \"numeric\", year: \"numeric\", timeZone: \"UTC\" }).format(new Date(Date.UTC(2026, 8, 30)))",
        "dateTime" to "new Date(Date.UTC(2026, 8, 30, 14, 5)).toLocaleString(\"en-US\", { timeZone: \"UTC\" })",
        "time" to "new Date(Date.UTC(2026, 8, 30, 14, 5)).toLocaleTimeString(\"en-US\", { timeZone: \"UTC\" })",
        "plural" to "[0, 1, 2].map(function (n) { return new Intl.PluralRules(\"en-US\").select(n); }).join(\",\")",
        "relative" to "new Intl.RelativeTimeFormat(\"en\", { numeric: \"auto\" }).format(-1, \"day\")",
        "compact" to "new Intl.NumberFormat(\"en\", { notation: \"compact\" }).format(1234567)",
        "deDE" to "new Intl.NumberFormat(\"de-DE\", { style: \"currency\", currency: \"EUR\" }).format(1234.5)",
        "sortDe" to "[\"z\", \"ä\", \"a\"].sort(new Intl.Collator(\"de\").compare).join(\"\")",
    )

    /** 1,000 formatPrice-style calls through one cached formatter (the per-call cost of the engine's Intl). */
    private const val INTL_LOOP = """(function () {
  var f = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  var t0 = performance.now(), s = 0;
  for (var i = 0; i < 1000; i++) s += f.format(i * 1.25).length;
  var t1 = performance.now();
  var t2 = performance.now();
  for (var j = 0; j < 100; j++) new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: j % 3 });
  var t3 = performance.now();
  return JSON.stringify({ format1000Ms: +(t1 - t0).toFixed(2), construct100Ms: +(t3 - t2).toFixed(2), check: s });
})()"""

    /** Per-call cost of the Intl paths the Shop takes (measurement only; the same source on both engines). */
    private const val INTL_DETAIL = """(function () {
  var now = function () { return performance.now(); };
  function time(n, fn) {
    var s = 0, t0 = now();
    for (var i = 0; i < n; i++) s += fn(i);
    var ms = now() - t0;
    return { n: n, ms: +ms.toFixed(3), usPerCall: +((ms * 1000) / n).toFixed(2), check: s };
  }
  var out = {};
  var t0 = now();
  var cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  out.firstConstructMs = +(now() - t0).toFixed(3);
  var whole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  var t1 = now();
  var first = cents.format(1234.5);
  out.firstFormatMs = +(now() - t1).toFixed(3);
  var formatPrice = function (dollars) { return (Number.isInteger(dollars) ? whole : cents).format(dollars); };
  var pluralize = function (n, one, many) { if (many === undefined) many = one + "s"; return n.toLocaleString("en-US") + " " + (n === 1 ? one : many); };
  out.newNumberFormatCurrency = time(200, function () { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }) ? 1 : 0; });
  out.newNumberFormatPlain = time(200, function () { return new Intl.NumberFormat("en-US") ? 1 : 0; });
  out.formatCached = time(2000, function (i) { return cents.format(i * 1.25).length; });
  out.formatPrice = time(2000, function (i) { return formatPrice(i % 2 ? i + 0.99 : i).length; });
  out.toLocaleStringEnUS = time(500, function (i) { return (i * 7).toLocaleString("en-US").length; });
  out.toLocaleStringNoArgs = time(500, function (i) { return (i * 7).toLocaleString().length; });
  out.pluralize = time(500, function (i) { return pluralize(i, "result").length; });
  out.toFixedBaseline = time(2000, function (i) { return (i * 7).toFixed(0).length; });
  out.formatterPerRow = time(200, function (i) { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(i * 1.25).length; });
  out.newDateTimeFormat = time(100, function () { return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) ? 1 : 0; });
  out.newPluralRules = time(100, function () { return new Intl.PluralRules("en-US") ? 1 : 0; });
  var pr = new Intl.PluralRules("en-US");
  out.pluralRulesSelect = time(2000, function (i) { return pr.select(i).length; });
  out.newCollator = time(100, function () { return new Intl.Collator("de") ? 1 : 0; });
  out.toLocaleDateString = time(200, function (i) { return new Date(Date.UTC(2026, 8, 1 + (i % 28))).toLocaleDateString("en-US", { timeZone: "UTC" }).length; });
  out.strings = { cents: first, whole: formatPrice(50), pluralize: pluralize(5000, "result") };
  return JSON.stringify(out);
})()"""

    private fun intlDetail(e: NNJSEngine): Any = try {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val r = JSONObject(e.call("eval", INTL_DETAIL) as String)
        r.put("wallMs", (SystemClock.elapsedRealtimeNanos() - t0) / 1e6)
    } catch (x: Exception) { x.toString() }

    private val ERRORS = linkedMapOf(
        "TypeError (null property)" to "(function islandRender(){ var o = null; return o.x; })()",
        "ReferenceError" to "(function f(){ return missingVariable + 1; })()",
        "thrown Error" to "(function outer(){ function inner(){ throw new Error('boom from inner'); } inner(); })()",
        "stack overflow" to "(function r(n){ return r(n + 1) + 1; })(0)",
        "string too long" to "(function(){ var s = 'x'; for (var i = 0; i < 40; i++) s += s; return s.length; })()",
        "JSON.parse syntax" to "JSON.parse('{\"a\": 1,}')",
        "invalid regexp" to "new RegExp('(?<a>x')",
    )

    fun run(e: NNJSEngine): JSONObject {
        val out = JSONObject()
        out.put("engine", NNJSEngine.engineName)
        out.put("intlDetail1", intlDetail(e))
        out.put("intlDetail2", intlDetail(e))
        val features = JSONObject()
        var passed = 0
        for ((name, expr) in FEATURES) {
            val src = "(function(){ try { return String(!!((0, eval)(${NNJSONWriter.write(expr)}))); } catch (e) { return 'throws ' + String(e).slice(0, 100); } })()"
            val r = try { e.call("eval", src) as? String ?: "?" } catch (x: NNJSException) { "host error " + x.message?.take(100) }
            features.put(name, r)
            if (r == "true") passed++
        }
        out.put("features", features)
        out.put("featuresPassed", "$passed/${FEATURES.size}")
        val strings = JSONObject()
        for ((name, expr) in SHOP_STRINGS) {
            val src = "(function(){ try { return String((0, eval)(${NNJSONWriter.write(expr)})); } catch (e) { return 'throws ' + String(e).slice(0, 100); } })()"
            strings.put(name, try { e.call("eval", src) as? String ?: "?" } catch (x: NNJSException) { "host error " + x.message?.take(100) })
        }
        out.put("shopStrings", strings)
        out.put("intlCost", try { JSONObject(e.call("eval", INTL_LOOP) as String) } catch (x: Exception) { x.toString() })
        val errors = JSONObject()
        for ((name, code) in ERRORS) {
            val t0 = SystemClock.elapsedRealtimeNanos()
            // what a host sees: the error thrown into Kotlin by evaluation (message + stack)
            val r = try { e.call("eval", code); "no error" } catch (x: NNJSException) { x.message ?: "?" } catch (x: Throwable) { "native: $x" }
            errors.put(name, JSONObject().put("error", r.take(700)).put("ms", (SystemClock.elapsedRealtimeNanos() - t0) / 1e6))
        }
        // an error inside the bundle's own code, from bytecode: an island of a module the registry does not have
        val before = NNIslands.lastError
        NNIslands.callJS("__nnMountIsland", -999.0, "[project]/app/does-not-exist.tsx", "default", "{}", 1.0)
        errors.put("error in bundle code (unknown module, logged by the island boundary)", (NNIslands.lastError ?: "").takeIf { it != before }?.take(900) ?: "nothing logged")
        // an unhandled rejection reaches the host after the microtask queue drains
        val r0 = NNIslands.lastRejection
        e.call("eval", "Promise.reject(new Error('unhandled boom')); 1")
        NNIslands.runDueTimers()
        errors.put("unhandled rejection", (NNIslands.lastRejection ?: "").takeIf { it != r0 }?.take(500) ?: "not reported")
        out.put("errors", errors)
        NNIslands.writeFile("nn-jsprobe.json", out.toString())
        Log.i("NNJSProbe", out.optString("engine") + " features " + out.optString("featuresPassed") + " (nn-jsprobe.json)")
        return out
    }
}

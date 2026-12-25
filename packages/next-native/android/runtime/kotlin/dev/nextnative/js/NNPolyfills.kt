// Built-ins the islands bundle may use that an engine lacks, installed before the bundle on every engine (a no-op where
// they exist). The islands bundle is compiled for iOS 17's JavaScriptCore
// (`es2022` + `safari17`: syntax is lowered, built-ins are not polyfilled), so app or library code calling
// `toSorted()` works on iOS and the web; Hermes 260318099 lacks these (
// §3.6). wass-hermes-builtins added Uint8Array's base64 / hex methods (Supabase
// storage, better-auth) and the date strings Chrome's Date.parse reads that Hermes's does not ("2024/01/15",
// "Jan 15, 2024", "1/15/2024 1:05 PM": `new Date(s)` was an Invalid Date on Android only). What cannot be polyfilled
// stays a known gap: duplicate named groups and RegExp modifiers (hermesc rejects them at build time; `v`-flag literals
// are rewritten by the compiler), TDZ checks, resizable ArrayBuffers, Float16Array, DisposableStack,
// Function.prototype.toString source text.

package dev.nextnative.js

object NNPolyfills {
    /** Runs before the bundle: puts lazy getters where built-ins are missing; the first access evaluates [BODY] (from
     *  `__nnWeb.intl("polyfills")`), so an engine that compiles source at run time (Hermes) pays ~0.3 ms at launch
     *  instead of ~2 ms. Completion value: the names it stood in for, "" when none. */
    const val BOOT = """(function (g) {
  var TA = Object.getPrototypeOf(Int8Array.prototype), AP = Array.prototype, U8 = Uint8Array, U8P = Uint8Array.prototype;
  var missing = [[AP, "toReversed"], [AP, "toSorted"], [AP, "toSpliced"], [AP, "with"], [AP, "findLast"], [AP, "findLastIndex"],
    [TA, "toReversed"], [TA, "toSorted"], [TA, "with"], [Array, "fromAsync"], [RegExp, "escape"],
    [U8, "fromBase64"], [U8, "fromHex"], [U8P, "toBase64"], [U8P, "toHex"], [U8P, "setFromBase64"], [U8P, "setFromHex"]]
    .filter(function (m) { return typeof m[0][m[1]] !== "function"; });
  var done = false;
  function install() {
    if (done) return;
    done = true;
    missing.forEach(function (m) { delete m[0][m[1]]; });
    (0, eval)(g.__nnWeb.intl("polyfills"));
  }
  missing.forEach(function (m) {
    Object.defineProperty(m[0], m[1], { configurable: true,
      get: function () { install(); return m[0][m[1]]; },
      set: function (v) { Object.defineProperty(m[0], m[1], { value: v, writable: true, configurable: true }); } });
  });
  var names = missing.map(function (m) { return (m[0] === TA ? "TypedArray." : m[0] === AP ? "Array." : m[0] === U8P ? "Uint8Array.prototype." : m[0] === U8 ? "Uint8Array." : "") + m[1]; });
  // Date strings beyond ISO: Hermes rejects "2024/01/15" and "Jan 15, 2024" but reads "2024-01-15 24:30" and
  // "… 1:05:09PM +0200" (V8: Invalid Date). Date.parse and `new Date(string)` keep the engine's answer for an ISO
  // string and ask BODY's port of V8's parser for the rest; the same Date.prototype, so instanceof and subclasses hold
  var D = g.Date;
  if (D.parse("2024/01/15") !== D.parse("2024/01/15")) {
    var parse = D.parse, later = function (s) { install(); return g.__nnDateParse(s); };
    var ISO = /^[+-]?\d{4,6}(-\d\d(-\d\d)?)?(T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/;
    var parse0 = function (s) { var t = parse(s); return t === t && ISO.test(s) ? t : NaN; };
    var P = function parse(s) { s = String(s); var t = parse0(s); return t === t ? t : later(s); };
    var ND = function Date(a, b, c, d, e, f, h) {
      if (new.target === undefined) return D();
      var n = arguments.length;
      if (n === 1 && typeof a === "string") { var t = parse0(a); return Reflect.construct(D, [t === t ? t : later(a)], new.target); }
      if (new.target === ND) return n === 0 ? new D() : n === 1 ? new D(a) : Reflect.construct(D, arguments);
      return Reflect.construct(D, arguments, new.target);
    };
    ND.prototype = D.prototype;
    ND.parse = P; ND.UTC = D.UTC; ND.now = D.now;
    Object.defineProperty(D.prototype, "constructor", { value: ND, writable: true, configurable: true });
    Object.defineProperty(g, "Date", { value: ND, writable: true, configurable: true });
    names.push("Date.parse");
  }
  return names.join(",");
})(globalThis)"""

    /** The polyfills themselves (each only where the engine lacks it). */
    const val BODY = """(function (g) {
  var added = [];
  function def(o, name, fn) {
    if (typeof o[name] === "function") return;
    Object.defineProperty(o, name, { value: fn, writable: true, configurable: true });
    added.push(name);
  }
  function len(o) { var n = Math.trunc(Number(o.length)) || 0; return n < 0 ? 0 : n; }
  function rel(i, n, d) { i = i === undefined ? d : Math.trunc(Number(i)) || 0; return i < 0 ? Math.max(n + i, 0) : Math.min(i, n); }
  var AP = Array.prototype;
  def(AP, "toReversed", function () { var o = Object(this), n = len(o), a = new Array(n); for (var i = 0; i < n; i++) a[i] = o[n - 1 - i]; return a; });
  def(AP, "toSorted", function (cmp) {
    if (cmp !== undefined && typeof cmp !== "function") throw new TypeError("The comparison function must be either a function or undefined");
    var o = Object(this), n = len(o), a = new Array(n); for (var i = 0; i < n; i++) a[i] = o[i]; return a.sort(cmp);
  });
  def(AP, "toSpliced", function (start, skip) {
    var o = Object(this), n = len(o), s = rel(start, n, 0), k = arguments.length === 0 ? 0 : arguments.length === 1 ? n - s : Math.min(Math.max(Math.trunc(Number(skip)) || 0, 0), n - s);
    var a = []; for (var i = 0; i < s; i++) a.push(o[i]); for (var j = 2; j < arguments.length; j++) a.push(arguments[j]); for (i = s + k; i < n; i++) a.push(o[i]); return a;
  });
  def(AP, "with", function (index, value) {
    var o = Object(this), n = len(o), i = Math.trunc(Number(index)) || 0; if (i < 0) i += n;
    if (i < 0 || i >= n) throw new RangeError("Invalid index : " + index);
    var a = new Array(n); for (var k = 0; k < n; k++) a[k] = k === i ? value : o[k]; return a;
  });
  def(AP, "findLast", function (f, t) { var o = Object(this); for (var i = len(o) - 1; i >= 0; i--) if (f.call(t, o[i], i, o)) return o[i]; });
  def(AP, "findLastIndex", function (f, t) { var o = Object(this); for (var i = len(o) - 1; i >= 0; i--) if (f.call(t, o[i], i, o)) return i; return -1; });
  var TA = Object.getPrototypeOf(Int8Array.prototype);
  def(TA, "toReversed", function () { return this.slice().reverse(); });
  def(TA, "toSorted", function (cmp) { return this.slice().sort(cmp); });
  def(TA, "with", function (index, value) { var a = this.slice(), i = Math.trunc(Number(index)) || 0; if (i < 0) i += a.length; if (i < 0 || i >= a.length) throw new RangeError("Invalid typed array index"); a[i] = value; return a; });
  def(Array, "fromAsync", async function (items, map, thisArg) {
    var out = [], i = 0;
    if (items != null && typeof items[Symbol.asyncIterator] === "function") { for await (var v of items) out.push(map ? await map.call(thisArg, v, i++) : v); }
    else { for (var w of Array.from(items)) { w = await w; out.push(map ? await map.call(thisArg, w, i++) : w); } }
    return out;
  });
  def(RegExp, "escape", function (s) {
    if (typeof s !== "string") throw new TypeError("RegExp.escape requires a string");
    var out = "";
    for (var i = 0; i < s.length; i++) {
      var c = s[i], hex = "\\x" + ("0" + s.charCodeAt(i).toString(16)).slice(-2);
      if (i === 0 && /[0-9A-Za-z]/.test(c)) out += hex;
      else if ('^$\\.*+?()[]{}|/'.indexOf(c) >= 0) out += "\\" + c;
      else if (',-=<>#&!%:;@~`"'.indexOf(c) >= 0 || c === "'" || /[\t\n\v\f\r ]/.test(c)) out += hex;
      else out += c;
    }
    return out;
  });
  // Uint8Array base64 / hex (ES2026): to/fromBase64 (alphabet, omitPadding, lastChunkHandling), to/fromHex, setFrom*
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function u8(o) { if (!(o instanceof Uint8Array)) throw new TypeError("Receiver is not a Uint8Array"); return o; }
  function opts(o) { if (o === undefined) return {}; if (o === null || typeof o !== "object") throw new TypeError("options must be an object"); return o; }
  function alphabet(o) { var a = o.alphabet === undefined ? "base64" : o.alphabet; if (a !== "base64" && a !== "base64url") throw new TypeError("Invalid alphabet"); return a; }
  function str(s) { if (typeof s !== "string") throw new TypeError("The argument must be a string"); return s; }
  function ws(s, i) { while (i < s.length && " \t\n\f\r".indexOf(s[i]) >= 0) i++; return i; }
  function chunk(c, strict, out) { // 2-4 characters -> 1-3 bytes
    var n = c.length, v = 0;
    for (var i = 0; i < 4; i++) v = v * 64 + (i < n ? B64.indexOf(c[i]) : 0);
    var b = [v >> 16 & 255, v >> 8 & 255, v & 255];
    if (strict && n < 4 && b[n - 1] !== 0) throw new SyntaxError("Extra bits in the last base64 chunk");
    for (i = 0; i < n - 1; i++) out.push(b[i]);
  }
  function fromBase64(s, a, last, max) { // the spec's FromBase64: { read, bytes, error }
    var bytes = [], read = 0, c = "", i = 0;
    if (max === 0) return { read: 0, bytes: bytes };
    try {
      for (;;) {
        i = ws(s, i);
        if (i === s.length) {
          if (c.length) {
            if (last === "stop-before-partial") return { read: read, bytes: bytes };
            if (last === "strict" || c.length === 1) throw new SyntaxError("Incomplete base64 chunk");
            chunk(c, false, bytes);
          }
          return { read: s.length, bytes: bytes };
        }
        var ch = s[i++];
        if (ch === "=") {
          if (c.length < 2) throw new SyntaxError("Unexpected padding");
          i = ws(s, i);
          if (c.length === 2) {
            if (i === s.length) { if (last === "stop-before-partial") return { read: read, bytes: bytes }; throw new SyntaxError("Incomplete base64 padding"); }
            if (s[i] === "=") i = ws(s, i + 1);
          }
          if (i < s.length) throw new SyntaxError("Data after base64 padding");
          chunk(c, last === "strict", bytes);
          return { read: s.length, bytes: bytes };
        }
        if (a === "base64url") { if (ch === "+" || ch === "/") throw new SyntaxError("Invalid base64url character"); if (ch === "-") ch = "+"; else if (ch === "_") ch = "/"; }
        if (B64.indexOf(ch) < 0) throw new SyntaxError("Invalid base64 character");
        var left = max - bytes.length;
        if ((left === 1 && c.length === 2) || (left === 2 && c.length === 3)) return { read: read, bytes: bytes };
        c += ch;
        if (c.length === 4) { chunk(c, false, bytes); c = ""; read = i; if (bytes.length === max) return { read: read, bytes: bytes }; }
      }
    } catch (e) { return { read: read, bytes: bytes, error: e }; }
  }
  function fromHex(s, max) {
    var bytes = [], i = 0;
    if (s.length % 2) return { read: 0, bytes: bytes, error: new SyntaxError("Hex string must have an even length") };
    for (; i < s.length && bytes.length < max; i += 2) {
      var h = s.slice(i, i + 2);
      if (!/^[0-9a-fA-F]{2}/.test(h)) return { read: i, bytes: bytes, error: new SyntaxError("Invalid hex character") };
      bytes.push(parseInt(h, 16));
    }
    return { read: i, bytes: bytes };
  }
  function lastChunk(o) { var l = o.lastChunkHandling === undefined ? "loose" : o.lastChunkHandling; if (l !== "loose" && l !== "strict" && l !== "stop-before-partial") throw new TypeError("Invalid lastChunkHandling"); return l; }
  var U8 = Uint8Array, U8P = Uint8Array.prototype;
  def(U8, "fromBase64", function fromBase64_(s, o) { str(s); o = opts(o); var r = fromBase64(s, alphabet(o), lastChunk(o), Infinity); if (r.error) throw r.error; return new Uint8Array(r.bytes); });
  def(U8, "fromHex", function fromHex_(s) { var r = fromHex(str(s), Infinity); if (r.error) throw r.error; return new Uint8Array(r.bytes); });
  def(U8P, "toBase64", function toBase64(o) {
    var b = u8(this); o = opts(o);
    var a = alphabet(o), pad = !o.omitPadding, out = "";
    for (var i = 0; i < b.length; i += 3) {
      var n = b.length - i, v = b[i] << 16 | (n > 1 ? b[i + 1] << 8 : 0) | (n > 2 ? b[i + 2] : 0);
      out += B64[v >> 18 & 63] + B64[v >> 12 & 63] + (n > 1 ? B64[v >> 6 & 63] : pad ? "=" : "") + (n > 2 ? B64[v & 63] : pad ? "=" : "");
    }
    return a === "base64url" ? out.replace(/\+/g, "-").replace(/\//g, "_") : out;
  });
  def(U8P, "toHex", function toHex() { var b = u8(this), out = ""; for (var i = 0; i < b.length; i++) out += (b[i] < 16 ? "0" : "") + b[i].toString(16); return out; });
  def(U8P, "setFromBase64", function setFromBase64(s, o) {
    var b = u8(this); str(s); o = opts(o);
    var r = fromBase64(s, alphabet(o), lastChunk(o), b.length);
    b.set(r.bytes);
    if (r.error) throw r.error;
    return { read: r.read, written: r.bytes.length };
  });
  def(U8P, "setFromHex", function setFromHex(s) { var b = u8(this), r = fromHex(str(s), b.length); b.set(r.bytes); if (r.error) throw r.error; return { read: r.read, written: r.bytes.length }; });
  // Date.parse for what V8 reads beyond ISO (BOOT calls it after the engine's parser returned NaN): V8's DateParser
  // (src/date/dateparser-inl.h / .cc / .h) ported, its ES5 pass then its legacy pass, so the same strings parse and the
  // same ones stay Invalid Date ("1:05PM", "24:30", "01/15/2024T13:05", "1/15 +0200": a guess would be a wrong date)
  g.__nnDateParse = function (str) {
    str = String(str);
    var N = 1e9, END = { t: "e" }, WS = /\s/, toks = [], i = 0, n = str.length, c, j;
    var KW = { jan: "M1", feb: "M2", mar: "M3", apr: "M4", may: "M5", jun: "M6", jul: "M7", aug: "M8", sep: "M9", oct: "M10", nov: "M11", dec: "M12",
      am: "A0", pm: "A12", ut: "Z0", utc: "Z0", z: "Z0", gmt: "Z0", cdt: "Z-5", cst: "Z-6", edt: "Z-4", est: "Z-5", mdt: "Z-6", mst: "Z-7", pdt: "Z-7", pst: "Z-8", t: "T0" };
    while (i < n) { // the tokenizer: numbers (value of up to 9 significant digits, length), symbols, words, spaces
      c = str.charCodeAt(i); j = i;
      if (c >= 48 && c <= 57) {
        var v = 0, sig = 0;
        while (j < n && str.charCodeAt(j) === 48) j++;
        while (j < n && (c = str.charCodeAt(j)) >= 48 && c <= 57) { if (sig++ < 9) v = v * 10 + c - 48; j++; }
        toks.push({ t: "n", v: v, len: j - i });
      } else if (":-+.)".indexOf(str[i]) >= 0) { toks.push({ t: "s", v: str[j++] }); }
      else if (c >= 65 && !WS.test(str[i])) {
        var pre = "";
        for (; j < n && str.charCodeAt(j) >= 65 && !WS.test(str[j]); j++) if (j - i < 3) pre += String.fromCharCode(str.charCodeAt(j) | 32);
        var k = Object.prototype.hasOwnProperty.call(KW, pre) && (j - i <= 3 || KW[pre][0] === "M") ? KW[pre] : null;
        toks.push({ t: "k", kt: k && k[0], kv: k && +k.slice(1), len: j - i });
      } else if (WS.test(str[i])) { toks.push({ t: "w" }); j++; }
      else if (c === 40) { var bal = 0; do { c = str.charCodeAt(j); if (c === 41) bal--; else if (c === 40) bal++; j++; } while (bal > 0 && j < n && str.charCodeAt(j)); toks.push({ t: "u" }); }
      else { toks.push({ t: "u" }); j++; }
      i = j;
    }
    var p = 0, peek = function () { return toks[p] || END; }, next = function () { return toks[p++] || END; };
    var sym = function (tk, s) { return tk.t === "s" && tk.v === s; }, sign = function (tk) { return sym(tk, "+") || sym(tk, "-"); };
    var skip = function (s) { return sym(peek(), s) ? (p++, true) : false; }, num = function (tk, len) { return tk.t === "n" && tk.len === len; };
    var isZ = function (tk) { return tk.t === "k" && tk.kt === "Z" && tk.len === 1 && tk.kv === 0; };
    var ms = function (tk) { var v = tk.v, len = Math.min(tk.len, 9); if (len < 3) return v * (len === 1 ? 100 : 10); for (; len > 3; len--) v = Math.floor(v / 10); return v; };
    var day = [], month = N, iso = false, time = [], hourOffset = N, tzSign = N, tzH = N, tzM = N;
    var tzSet = function (h) { tzSign = h < 0 ? -1 : 1; tzH = Math.abs(h); tzM = 0; };
    var expecting = function (v) { return (time.length === 1 || time.length === 2) && v <= 59 || time.length === 3 && v <= 999; };
    var addFinal = function (v) { if (time.length < 4) time.push(v); while (time.length < 4) time.push(0); };
    // the ES5 pass: [+-yy]yyyy[-MM[-DD]][THH:mm[:ss[.sss]][Z|+-hh:mm|+-hhmm]]; null = invalid, else the next token
    var tk = (function () {
      if (sign(peek())) {
        var s = next();
        if (!num(peek(), 6)) return s;
        var y = next().v;
        if (s.v === "-" && y === 0) return s;
        day.push(s.v === "-" ? -y : y);
      } else if (num(peek(), 4)) day.push(next().v);
      else return next();
      if (skip("-")) {
        if (!num(peek(), 2) || peek().v < 1 || peek().v > 12) return next();
        day.push(next().v);
        if (skip("-")) {
          if (!num(peek(), 2) || peek().v < 1 || peek().v > 31) return next();
          day.push(next().v);
        }
      }
      if (!(peek().t === "k" && peek().kt === "T")) { if (peek().t !== "e") return next(); }
      else {
        next();
        if (!num(peek(), 2) || peek().v > 24) return null;
        var h24 = peek().v === 24;
        time.push(next().v);
        if (!skip(":") || !num(peek(), 2) || peek().v > 59 || h24 && peek().v > 0) return null;
        time.push(next().v);
        if (skip(":")) {
          if (!num(peek(), 2) || peek().v > 59 || h24 && peek().v > 0) return null;
          time.push(next().v);
          if (skip(".")) { if (peek().t !== "n" || h24 && peek().v > 0) return null; time.push(ms(next())); }
        }
        if (isZ(peek())) { next(); tzSet(0); }
        else if (sign(peek())) {
          tzSign = next().v === "+" ? 1 : -1;
          if (num(peek(), 4)) { var hm = next().v; tzH = Math.floor(hm / 100); tzM = hm % 100; if (tzH > 23 || tzM > 59) return null; }
          else {
            if (!num(peek(), 2) || peek().v > 23) return null;
            tzH = next().v;
            if (!skip(":") || !num(peek(), 2) || peek().v > 59) return null;
            tzM = next().v;
          }
        }
        if (peek().t !== "e") return null;
      }
      if (tzH === N && !time.length) tzSet(0);
      iso = true;
      return END;
    })();
    if (tk === null) return NaN;
    // the legacy pass
    for (var read = day.length > 0; tk.t !== "e"; tk = next()) {
      if (tk.t === "n") {
        read = true;
        var x = tk.v;
        if (skip(":")) {
          if (skip(":")) { if (time.length) return NaN; time.push(x, 0); }
          else { if (time.length >= 4) return NaN; time.push(x); if (sym(peek(), ".")) next(); }
        } else if (skip(".") && expecting(x)) {
          time.push(x);
          if (peek().t !== "n") return NaN;
          addFinal(ms(next()));
        } else if (tzH !== N && tzM === N && x <= 59) tzM = x;
        else if (expecting(x)) {
          addFinal(x);
          var pk = peek(); // end, white space, Z or a sign right after a time
          if (pk.t !== "e" && pk.t !== "w" && !isZ(pk) && !sign(pk)) return NaN;
        } else { if (day.length >= 3) return NaN; day.push(x); skip("-"); }
      } else if (tk.t === "k") {
        if (tk.kt === "A" && time.length) hourOffset = tk.kv;
        else if (tk.kt === "M") { month = tk.kv; skip("-"); }
        else if (tk.kt === "Z" && read) tzSet(tk.kv);
        else if (read || peek().t === "n") return NaN; // a word after a number, or one glued to the first number
      } else if (sign(tk) && (tzH === 0 && tzM === 0 || time.length)) { // an offset only after UTC or a time
        tzSign = tk.v === "+" ? 1 : -1;
        var on = 0, olen = 0;
        if (peek().t === "n") { var nt = next(); olen = nt.len; on = nt.v; }
        read = true;
        if (sym(peek(), ":")) { tzH = on; tzM = N; }
        else if (olen === 1 || olen === 2) { tzH = on; tzM = 0; }
        else if (olen === 3 || olen === 4) { tzH = Math.floor(on / 100); tzM = on % 100; }
        else return NaN;
      } else if ((sign(tk) || sym(tk, ")")) && read) return NaN;
    }
    if (!day.length) return NaN;
    while (day.length < 3) day.push(1);
    var yr = 0, mo, d, big = !(day[0] >= 1 && day[0] <= 31);
    if (month === N) { if (iso || big) { yr = day[0]; mo = day[1]; d = day[2]; } else { mo = day[0]; d = day[1]; yr = day[2]; } }
    else { mo = month; if (big) { yr = day[0]; d = day[1]; } else { d = day[0]; yr = day[1]; } }
    if (!iso) yr += yr >= 0 && yr <= 49 ? 2000 : yr >= 50 && yr <= 99 ? 1900 : 0;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return NaN;
    while (time.length < 4) time.push(0);
    var h = time[0];
    if (hourOffset !== N) { if (h > 12) return NaN; h = h % 12 + hourOffset; }
    if ((h > 23 || time[1] > 59 || time[2] > 59 || time[3] > 999) && (h !== 24 || time[1] || time[2] || time[3])) return NaN;
    var dt = new Date(0);
    if (tzSign === N) { dt.setFullYear(yr, mo - 1, d); dt.setHours(h, time[1], time[2], time[3]); return dt.getTime(); }
    dt.setUTCFullYear(yr, mo - 1, d); dt.setUTCHours(h, time[1], time[2], time[3]);
    var t = dt.getTime() - tzSign * ((tzH === N ? 0 : tzH) * 3600 + (tzM === N ? 0 : tzM) * 60) * 1000;
    return Math.abs(t) > 864e13 ? NaN : t;
  };
  return added.join(",");
})(globalThis)"""
}

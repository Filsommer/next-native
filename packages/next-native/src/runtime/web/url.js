// URL and URLSearchParams: a port of the WHATWG URL Standard's basic URL parser (state machine, setters with state
// overrides, IPv4/IPv6 hosts, percent-encode sets). Domain-to-ASCII is approximated: lowercasing, NFKC, the
// full-stop variants and Punycode instead of the full UTS #46 tables. Differentially tested against Node's URL (the
// server side of a Next app), whose revision of the spec leaves `^` in paths and spaces in opaque paths unencoded.

const SPECIAL = { ftp: 21, file: null, http: 80, https: 443, ws: 80, wss: 443 };
const FAILURE = Symbol("failure");
const EOF = -1;

const isSpecial = (scheme) => Object.hasOwn(SPECIAL, scheme); // (not `in`: constructor: / __proto__: are no special schemes)
const isAlpha = (c) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const isDigit = (c) => c >= 0x30 && c <= 0x39;
const isHex = (c) => isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

// percent-encode sets as predicates over code points
const C0 = (c) => c < 0x20 || c > 0x7e;
const FRAGMENT = (c) => C0(c) || c === 0x20 || c === 0x22 || c === 0x3c || c === 0x3e || c === 0x60;
// Chrome is the oracle (test-fixtures/web-url-chrome.json): ' in every query, not only a special URL's (the spec's
// special-query set), and | in paths besides the spec's ^ (added in 2025), except in a
// file: URL's path (kept raw there, so "C|" stays a Windows drive letter, as the spec has it)
const QUERY = (c) => C0(c) || c === 0x20 || c === 0x22 || c === 0x23 || c === 0x27 || c === 0x3c || c === 0x3e;
const PATH = (c) => QUERY(c) || c === 0x3f || c === 0x5e || c === 0x60 || c === 0x7b || c === 0x7c || c === 0x7d;
const USERINFO = (c) => PATH(c) || c === 0x2f || c === 0x3a || c === 0x3b || c === 0x3d || c === 0x40 || (c >= 0x5b && c <= 0x5e) || c === 0x7c;

const HEX = "0123456789ABCDEF";
function utf8(cp) {
  if (cp < 0x80) return [cp];
  if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 63)];
  if (cp < 0x10000) return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
  return [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)];
}
const pct = (b) => "%" + HEX[b >> 4] + HEX[b & 15];

function encodeCodePoint(cp, set) {
  if (!set(cp)) return String.fromCodePoint(cp);
  let s = "";
  for (const b of utf8(cp)) s += pct(b);
  return s;
}
function encodeString(str, set) {
  let out = "";
  for (const ch of str) out += encodeCodePoint(ch.codePointAt(0), set);
  return out;
}

/** Percent-decodes `%XX` sequences to bytes and decodes them as UTF-8 (with replacement). */
export function percentDecode(str) {
  if (str.indexOf("%") < 0) return str;
  try {
    return decodeURIComponent(str);
  } catch {
    const bytes = [];
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      bytes.push(...utf8(cp));
    }
    const out = [];
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0x25 && i + 2 < bytes.length && isHex(bytes[i + 1]) && isHex(bytes[i + 2])) {
        out.push(parseInt(String.fromCharCode(bytes[i + 1], bytes[i + 2]), 16));
        i += 2;
      } else out.push(b);
    }
    return new TextDecoder().decode(new Uint8Array(out));
  }
}

// ---- hosts ------------------------------------------------------------------------------------------------------

const FORBIDDEN_HOST = new Set([0, 9, 0xa, 0xd, 0x20, 0x23, 0x2f, 0x3a, 0x3c, 0x3e, 0x3f, 0x40, 0x5b, 0x5c, 0x5d, 0x5e, 0x7c]);
const forbiddenDomain = (c) => FORBIDDEN_HOST.has(c) || c <= 0x1f || c === 0x25 || c === 0x7f;

function parseHost(input, isOpaque) {
  if (input[0] === "[") {
    if (input[input.length - 1] !== "]") return FAILURE;
    const pieces = parseIPv6(input.slice(1, -1));
    return pieces === FAILURE ? FAILURE : "[" + serializeIPv6(pieces) + "]";
  }
  if (isOpaque) {
    for (const ch of input) if (FORBIDDEN_HOST.has(ch.codePointAt(0))) return FAILURE;
    return encodeString(input, C0);
  }
  const ascii = domainToASCII(percentDecode(input));
  if (ascii === FAILURE || ascii === "") return FAILURE;
  for (let i = 0; i < ascii.length; i++) if (forbiddenDomain(ascii.charCodeAt(i))) return FAILURE;
  if (endsInNumber(ascii)) {
    const n = parseIPv4(ascii);
    return n === FAILURE ? FAILURE : [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
  }
  return ascii;
}

// ideographic and fullwidth full stops; an ASCII pattern string, because a literal non-Latin-1 character anywhere in
// islands.js makes JavaScriptCore keep the whole source as UTF-16 (twice the memory)
const FULL_STOPS = new RegExp("[\\u3002\\uFF0E\\uFF61]", "g");

function domainToASCII(domain) {
  if (/^[\x00-\x7f]*$/.test(domain)) return domain.toLowerCase();
  const mapped = domain.normalize("NFKC").toLowerCase().replace(FULL_STOPS, ".");
  return mapped.split(".").map((label) => (/^[\x00-\x7f]*$/.test(label) ? label : "xn--" + punycode(label))).join(".");
}

// RFC 3492 encoder
function punycode(label) {
  const cps = Array.from(label, (c) => c.codePointAt(0));
  let out = cps.filter((c) => c < 0x80).map((c) => String.fromCharCode(c)).join("");
  const basic = out.length;
  let h = basic;
  if (basic) out += "-";
  let n = 128, delta = 0, bias = 72;
  const digit = (d) => String.fromCharCode(d + 22 + 75 * (d < 26));
  const adapt = (d, count, first) => {
    d = first ? Math.floor(d / 700) : d >> 1;
    d += Math.floor(d / count);
    let k = 0;
    for (; d > 455; k += 36) d = Math.floor(d / 35);
    return k + Math.floor((36 * d) / (d + 38));
  };
  while (h < cps.length) {
    let m = 0x110000;
    for (let i = 0; i < cps.length; i++) {
      const c = cps[i];
      if (c >= n && c < m) m = c;
    }
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta++;
      if (c !== n) continue;
      let q = delta;
      for (let k = 36; ; k += 36) {
        const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
        if (q < t) break;
        out += digit(t + ((q - t) % (36 - t)));
        q = Math.floor((q - t) / (36 - t));
      }
      out += digit(q);
      bias = adapt(delta, h + 1, h === basic);
      delta = 0;
      h++;
    }
    delta++;
    n++;
  }
  return out;
}

function endsInNumber(input) {
  const parts = input.split(".");
  if (parts[parts.length - 1] === "") {
    if (parts.length === 1) return false;
    parts.pop();
  }
  const last = parts[parts.length - 1];
  return /^[0-9]+$/.test(last) || parseIPv4Number(last) !== FAILURE;
}

function parseIPv4Number(s) {
  if (s === "") return FAILURE;
  let radix = 10;
  if (/^0[xX]/.test(s)) { s = s.slice(2); radix = 16; } else if (s.length > 1 && s[0] === "0") { s = s.slice(1); radix = 8; }
  if (s === "") return 0;
  const re = radix === 10 ? /^[0-9]+$/ : radix === 16 ? /^[0-9a-fA-F]+$/ : /^[0-7]+$/;
  return re.test(s) ? parseInt(s, radix) : FAILURE;
}

function parseIPv4(input) {
  const parts = input.split(".");
  if (parts[parts.length - 1] === "" && parts.length > 1) parts.pop();
  if (parts.length > 4) return FAILURE;
  const nums = [];
  for (const p of parts) {
    const n = parseIPv4Number(p);
    if (n === FAILURE) return FAILURE;
    nums.push(n);
  }
  const last = nums.pop();
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return FAILURE;
  return nums.reduce((acc, n, i) => acc + n * 256 ** (3 - i), last);
}

function parseIPv6(input) {
  const pieces = [0, 0, 0, 0, 0, 0, 0, 0];
  const s = Array.from(input, (c) => c.codePointAt(0));
  let piece = 0, compress = null, p = 0;
  if (s[0] === 0x3a) {
    if (s[1] !== 0x3a) return FAILURE;
    p += 2;
    compress = ++piece;
  }
  while (p < s.length) {
    if (piece === 8) return FAILURE;
    if (s[p] === 0x3a) {
      if (compress !== null) return FAILURE;
      p++;
      compress = ++piece;
      continue;
    }
    let value = 0, length = 0;
    while (length < 4 && p < s.length && isHex(s[p])) { value = value * 16 + parseInt(String.fromCharCode(s[p]), 16); p++; length++; }
    if (s[p] === 0x2e) {
      if (length === 0) return FAILURE;
      p -= length;
      if (piece > 6) return FAILURE;
      let seen = 0;
      while (p < s.length) {
        let v4 = null;
        if (seen > 0) {
          if (s[p] === 0x2e && seen < 4) p++;
          else return FAILURE;
        }
        if (!isDigit(s[p] ?? EOF)) return FAILURE;
        while (isDigit(s[p] ?? EOF)) {
          const n = s[p] - 0x30;
          if (v4 === null) v4 = n;
          else if (v4 === 0) return FAILURE;
          else v4 = v4 * 10 + n;
          if (v4 > 255) return FAILURE;
          p++;
        }
        pieces[piece] = pieces[piece] * 256 + v4;
        seen++;
        if (seen === 2 || seen === 4) piece++;
      }
      if (seen !== 4) return FAILURE;
      break;
    } else if (s[p] === 0x3a) {
      p++;
      if (p >= s.length) return FAILURE;
    } else if (p < s.length) return FAILURE;
    pieces[piece++] = value;
  }
  if (compress !== null) {
    let swaps = piece - compress;
    piece = 7;
    while (piece !== 0 && swaps > 0) {
      [pieces[piece], pieces[compress + swaps - 1]] = [pieces[compress + swaps - 1], pieces[piece]];
      piece--;
      swaps--;
    }
  } else if (piece !== 8) return FAILURE;
  return pieces;
}

function serializeIPv6(pieces) {
  let best = -1, bestLen = 1;
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && pieces[j] === 0) j++;
    if (j - i > bestLen) { best = i; bestLen = j - i; }
    i = j === i ? i + 1 : j;
  }
  let out = "";
  for (let i = 0; i < 8; i++) {
    if (i === best) { out += i === 0 ? "::" : ":"; i += bestLen - 1; continue; }
    out += pieces[i].toString(16) + (i < 7 ? ":" : "");
  }
  return out;
}

// ---- the basic URL parser ---------------------------------------------------------------------------------------

const S = {
  schemeStart: 1, scheme: 2, noScheme: 3, specialRelativeOrAuthority: 4, pathOrAuthority: 5, relative: 6, relativeSlash: 7,
  specialAuthoritySlashes: 8, specialAuthorityIgnoreSlashes: 9, authority: 10, host: 11, hostname: 12, port: 13, file: 14,
  fileSlash: 15, fileHost: 16, pathStart: 17, path: 18, opaquePath: 19, query: 20, fragment: 21,
};

const isWindowsDriveLetter = (s, normalizedOnly) => s.length === 2 && isAlpha(s.charCodeAt(0)) && (s[1] === ":" || (!normalizedOnly && s[1] === "|"));
const startsWithDriveLetter = (cps, p) =>
  p + 1 < cps.length && isAlpha(cps[p]) && (cps[p + 1] === 0x3a || cps[p + 1] === 0x7c) &&
  (p + 2 === cps.length || [0x2f, 0x5c, 0x3f, 0x23].includes(cps[p + 2]));
const isSingleDot = (s) => s === "." || s.toLowerCase() === "%2e";
const isDoubleDot = (s) => ["..", ".%2e", "%2e.", "%2e%2e"].includes(s.toLowerCase());
const hasOpaquePath = (url) => typeof url.path === "string";
const includesCredentials = (url) => url.username !== "" || url.password !== "";

function shortenPath(url) {
  if (url.scheme === "file" && url.path.length === 1 && isWindowsDriveLetter(url.path[0], true)) return;
  url.path.pop();
}

function newRecord() {
  return { scheme: "", username: "", password: "", host: null, port: null, path: [], query: null, fragment: null };
}

function basicParse(input, base, url, override) {
  if (!url) {
    url = newRecord();
    input = input.replace(/^[\u0000- ]+|[\u0000- ]+$/g, "");
  }
  input = input.replace(/[\t\n\r]/g, "");
  let state = override || S.schemeStart;
  // a long URL with an opaque path that needs no encoding (a data: URL of megabytes): scheme and path at once, as the
  // loop below would set them (it takes ~1 s per MB on Hermes), the loop only for a query or fragment after it
  if (!override && input.length > 1024) {
    const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(input);
    const scheme = m?.[1].toLowerCase();
    if (m && !isSpecial(scheme) && input[m[0].length] !== "/") {
      let end = input.indexOf("?", m[0].length);
      const hash = input.indexOf("#", m[0].length);
      if (end < 0 || (hash >= 0 && hash < end)) end = hash;
      if (end < 0) end = input.length;
      const path = input.slice(m[0].length, end);
      if (!/[^\x20-\x7e]/.test(path)) { url.scheme = scheme; url.path = path; input = input.slice(end); state = S.opaquePath; }
    }
  }
  const cps = Array.from(input, (c) => c.codePointAt(0));
  let buffer = "";
  let atSignSeen = false, insideBrackets = false, passwordTokenSeen = false;

  for (let p = 0; p <= cps.length; p++) {
    const c = p < cps.length ? cps[p] : EOF;
    const ch = c === EOF ? "" : String.fromCodePoint(c);
    const special = isSpecial(url.scheme);
    switch (state) {
      case S.schemeStart:
        if (isAlpha(c)) { buffer += ch.toLowerCase(); state = S.scheme; }
        else if (!override) { state = S.noScheme; p--; }
        else return FAILURE;
        break;

      case S.scheme:
        if (isAlpha(c) || isDigit(c) || c === 0x2b || c === 0x2d || c === 0x2e) buffer += ch.toLowerCase();
        else if (c === 0x3a) {
          if (override) {
            if (isSpecial(url.scheme) !== isSpecial(buffer)) return url;
            if ((includesCredentials(url) || url.port !== null) && buffer === "file") return url;
            if (url.scheme === "file" && url.host === "") return url;
          }
          url.scheme = buffer;
          if (override) {
            if (url.port === SPECIAL[url.scheme]) url.port = null;
            return url;
          }
          buffer = "";
          if (url.scheme === "file") state = S.file;
          else if (isSpecial(url.scheme) && base && base.scheme === url.scheme) state = S.specialRelativeOrAuthority;
          else if (isSpecial(url.scheme)) state = S.specialAuthoritySlashes;
          else if (cps[p + 1] === 0x2f) { state = S.pathOrAuthority; p++; }
          else { url.path = ""; state = S.opaquePath; }
        } else if (!override) { buffer = ""; state = S.noScheme; p = -1; }
        else return FAILURE;
        break;

      case S.noScheme:
        if (!base || (hasOpaquePath(base) && c !== 0x23)) return FAILURE;
        if (hasOpaquePath(base) && c === 0x23) {
          url.scheme = base.scheme; url.path = base.path; url.query = base.query; url.fragment = ""; state = S.fragment;
        } else if (base.scheme !== "file") { state = S.relative; p--; }
        else { state = S.file; p--; }
        break;

      case S.specialRelativeOrAuthority:
        if (c === 0x2f && cps[p + 1] === 0x2f) { state = S.specialAuthorityIgnoreSlashes; p++; }
        else { state = S.relative; p--; }
        break;

      case S.pathOrAuthority:
        if (c === 0x2f) state = S.authority;
        else { state = S.path; p--; }
        break;

      case S.relative:
        url.scheme = base.scheme;
        if (c === 0x2f || (isSpecial(url.scheme) && c === 0x5c)) state = S.relativeSlash;
        else {
          Object.assign(url, { username: base.username, password: base.password, host: base.host, port: base.port, path: [...base.path], query: base.query });
          if (c === 0x3f) { url.query = ""; state = S.query; }
          else if (c === 0x23) { url.fragment = ""; state = S.fragment; }
          else if (c !== EOF) { url.query = null; shortenPath(url); state = S.path; p--; }
        }
        break;

      case S.relativeSlash:
        if (special && (c === 0x2f || c === 0x5c)) state = S.specialAuthorityIgnoreSlashes;
        else if (c === 0x2f) state = S.authority;
        else {
          Object.assign(url, { username: base.username, password: base.password, host: base.host, port: base.port });
          state = S.path; p--;
        }
        break;

      case S.specialAuthoritySlashes:
        if (c === 0x2f && cps[p + 1] === 0x2f) { state = S.specialAuthorityIgnoreSlashes; p++; }
        else { state = S.specialAuthorityIgnoreSlashes; p--; }
        break;

      case S.specialAuthorityIgnoreSlashes:
        if (c !== 0x2f && c !== 0x5c) { state = S.authority; p--; }
        break;

      case S.authority:
        if (c === 0x40) {
          if (atSignSeen) buffer = "%40" + buffer;
          atSignSeen = true;
          for (const bc of buffer) {
            const code = bc.codePointAt(0);
            if (code === 0x3a && !passwordTokenSeen) { passwordTokenSeen = true; continue; }
            const enc = encodeCodePoint(code, USERINFO);
            if (passwordTokenSeen) url.password += enc;
            else url.username += enc;
          }
          buffer = "";
        } else if (c === EOF || c === 0x2f || c === 0x3f || c === 0x23 || (special && c === 0x5c)) {
          if (atSignSeen && buffer === "") return FAILURE;
          p -= Array.from(buffer).length + 1;
          buffer = "";
          state = S.host;
        } else buffer += ch;
        break;

      case S.host:
      case S.hostname:
        if (override && url.scheme === "file") { p--; state = S.fileHost; }
        else if (c === 0x3a && !insideBrackets) {
          if (buffer === "") return FAILURE;
          if (override === S.hostname) return FAILURE;
          const host = parseHost(buffer, !special);
          if (host === FAILURE) return FAILURE;
          url.host = host; buffer = ""; state = S.port;
        } else if (c === EOF || c === 0x2f || c === 0x3f || c === 0x23 || (special && c === 0x5c)) {
          p--;
          if (special && buffer === "") return FAILURE;
          if (override && buffer === "" && (includesCredentials(url) || url.port !== null)) return FAILURE;
          const host = parseHost(buffer, !special);
          if (host === FAILURE) return FAILURE;
          url.host = host; buffer = ""; state = S.pathStart;
          if (override) return url;
        } else {
          if (c === 0x5b) insideBrackets = true;
          if (c === 0x5d) insideBrackets = false;
          buffer += ch;
        }
        break;

      case S.port:
        if (isDigit(c)) buffer += ch;
        else if (c === EOF || c === 0x2f || c === 0x3f || c === 0x23 || (special && c === 0x5c) || override) {
          if (buffer !== "") {
            const port = parseInt(buffer, 10);
            if (port > 65535) return FAILURE;
            url.port = port === SPECIAL[url.scheme] ? null : port;
            buffer = "";
            if (override) return url;
          }
          if (override) return FAILURE;
          state = S.pathStart; p--;
        } else return FAILURE;
        break;

      case S.file:
        url.scheme = "file";
        url.host = "";
        if (c === 0x2f || c === 0x5c) state = S.fileSlash;
        else if (base && base.scheme === "file") {
          Object.assign(url, { host: base.host, path: [...base.path], query: base.query });
          if (c === 0x3f) { url.query = ""; state = S.query; }
          else if (c === 0x23) { url.fragment = ""; state = S.fragment; }
          else if (c !== EOF) {
            url.query = null;
            if (!startsWithDriveLetter(cps, p)) shortenPath(url);
            else url.path = [];
            state = S.path; p--;
          }
        } else { state = S.path; p--; }
        break;

      case S.fileSlash:
        if (c === 0x2f || c === 0x5c) state = S.fileHost;
        else {
          if (base && base.scheme === "file") {
            url.host = base.host;
            if (!startsWithDriveLetter(cps, p) && base.path.length && isWindowsDriveLetter(base.path[0], true)) url.path.push(base.path[0]);
          }
          state = S.path; p--;
        }
        break;

      case S.fileHost:
        if (c === EOF || c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) {
          p--;
          if (!override && isWindowsDriveLetter(buffer, false)) state = S.path;
          else if (buffer === "") {
            url.host = "";
            if (override) return url;
            state = S.pathStart;
          } else {
            let host = parseHost(buffer, !special);
            if (host === FAILURE) return FAILURE;
            if (host === "localhost") host = "";
            url.host = host;
            if (override) return url;
            buffer = "";
            state = S.pathStart;
          }
        } else buffer += ch;
        break;

      case S.pathStart:
        if (special) {
          state = S.path;
          if (c !== 0x2f && c !== 0x5c) p--;
        } else if (!override && c === 0x3f) { url.query = ""; state = S.query; }
        else if (!override && c === 0x23) { url.fragment = ""; state = S.fragment; }
        else if (c !== EOF) {
          state = S.path;
          if (c !== 0x2f) p--;
        } else if (override && url.host === null) url.path.push("");
        break;

      case S.path:
        if (c === EOF || c === 0x2f || (special && c === 0x5c) || (!override && (c === 0x3f || c === 0x23))) {
          const slash = c === 0x2f || (special && c === 0x5c);
          if (isDoubleDot(buffer)) {
            shortenPath(url);
            if (!slash) url.path.push("");
          } else if (isSingleDot(buffer) && !slash) url.path.push("");
          else if (!isSingleDot(buffer)) {
            if (url.scheme === "file" && url.path.length === 0 && isWindowsDriveLetter(buffer, false)) buffer = buffer[0] + ":";
            url.path.push(buffer);
          }
          buffer = "";
          if (c === 0x3f) { url.query = ""; state = S.query; }
          if (c === 0x23) { url.fragment = ""; state = S.fragment; }
        } else buffer += c === 0x7c && url.scheme === "file" ? "|" : encodeCodePoint(c, PATH);
        break;

      case S.opaquePath:
        if (c === 0x3f) { url.query = ""; state = S.query; }
        else if (c === 0x23) { url.fragment = ""; state = S.fragment; }
        else if (c !== EOF) url.path += encodeCodePoint(c, C0);
        break;

      case S.query:
        if ((!override && c === 0x23) || c === EOF) {
          url.query += encodeString(buffer, QUERY);
          buffer = "";
          if (c === 0x23) { url.fragment = ""; state = S.fragment; }
        } else buffer += ch;
        break;

      case S.fragment:
        if (c !== EOF) url.fragment += encodeCodePoint(c, FRAGMENT);
        break;
    }
  }
  return url;
}

function serialize(url, excludeFragment) {
  let out = url.scheme + ":";
  if (url.host !== null) {
    out += "//";
    if (includesCredentials(url)) out += url.username + (url.password ? ":" + url.password : "") + "@";
    out += url.host + (url.port !== null ? ":" + url.port : "");
  }
  if (url.host === null && !hasOpaquePath(url) && url.path.length > 1 && url.path[0] === "") out += "/.";
  out += serializePath(url);
  if (url.query !== null) out += "?" + url.query;
  if (!excludeFragment && url.fragment !== null) out += "#" + url.fragment;
  return out;
}
const serializePath = (url) => (hasOpaquePath(url) ? url.path : url.path.map((s) => "/" + s).join(""));

function origin(url) {
  if (url.scheme === "blob") {
    const inner = basicParse(serializePath(url));
    return inner !== FAILURE && (inner.scheme === "http" || inner.scheme === "https") ? origin(inner) : "null";
  }
  if (!isSpecial(url.scheme) || url.scheme === "file") return "null";
  return url.scheme + "://" + url.host + (url.port !== null ? ":" + url.port : "");
}

function parse(input, base) {
  let baseRecord = null;
  if (base !== undefined) {
    baseRecord = basicParse(String(base).toWellFormed());
    if (baseRecord === FAILURE) return FAILURE;
  }
  return basicParse(String(input).toWellFormed(), baseRecord);
}

// ---- URL ------------------------------------------------------------------------------------------------------

const RECORD = Symbol("record");
const PARAMS = Symbol("params");

export class URL {
  constructor(url, base) {
    if (arguments.length === 0) throw new TypeError("URL: 1 argument required");
    const record = parse(url, base);
    if (record === FAILURE) throw new TypeError(`Invalid URL: ${String(url)}${base !== undefined ? " (base " + String(base) + ")" : ""}`);
    this[RECORD] = record;
    this[PARAMS] = new URLSearchParams(record.query || "");
    this[PARAMS][OWNER] = this;
  }
  static canParse(url, base) { return parse(url, base) !== FAILURE; }
  // object URLs (File API §8): web/file-reader.js
  static createObjectURL(obj) { return require("./file-reader.js").createObjectURL(obj); }
  static revokeObjectURL(url) { require("./file-reader.js").revokeObjectURL(url); }
  static parse(url, base) {
    try { return new URL(url, base); } catch { return null; }
  }

  get href() { return serialize(this[RECORD]); }
  set href(value) {
    const record = parse(value);
    if (record === FAILURE) throw new TypeError("Invalid URL: " + value);
    this[RECORD] = record;
    this[PARAMS][LIST] = parseQuery(record.query || "");
  }
  get origin() { return origin(this[RECORD]); }
  get protocol() { return this[RECORD].scheme + ":"; }
  set protocol(v) { this.#apply(String(v) + ":", S.schemeStart); }
  get username() { return this[RECORD].username; }
  set username(v) { if (this.#canHaveCredentials()) this[RECORD].username = encodeString(String(v).toWellFormed(), USERINFO); }
  get password() { return this[RECORD].password; }
  set password(v) { if (this.#canHaveCredentials()) this[RECORD].password = encodeString(String(v).toWellFormed(), USERINFO); }
  get host() {
    const u = this[RECORD];
    return u.host === null ? "" : u.port === null ? u.host : u.host + ":" + u.port;
  }
  set host(v) { if (!hasOpaquePath(this[RECORD])) this.#apply(String(v), S.host); }
  get hostname() { return this[RECORD].host ?? ""; }
  set hostname(v) { if (!hasOpaquePath(this[RECORD])) this.#apply(String(v), S.hostname); }
  get port() { return this[RECORD].port === null ? "" : String(this[RECORD].port); }
  set port(v) {
    if (!this.#canHaveCredentials()) return;
    v = String(v);
    if (v === "") this[RECORD].port = null;
    else this.#apply(v, S.port);
  }
  get pathname() { return serializePath(this[RECORD]); }
  set pathname(v) {
    if (hasOpaquePath(this[RECORD])) return;
    this[RECORD].path = [];
    this.#apply(String(v), S.pathStart);
  }
  get search() { const q = this[RECORD].query; return q ? "?" + q : ""; }
  set search(v) {
    v = String(v);
    const u = this[RECORD];
    if (v === "") {
      u.query = null;
      this[PARAMS][LIST] = [];
      stripOpaqueTrailingSpaces(u);
      return;
    }
    const input = v[0] === "?" ? v.slice(1) : v;
    u.query = "";
    this.#apply(input, S.query);
    this[PARAMS][LIST] = parseQuery(input);
  }
  get searchParams() { return this[PARAMS]; }
  get hash() { const f = this[RECORD].fragment; return f ? "#" + f : ""; }
  set hash(v) {
    v = String(v);
    const u = this[RECORD];
    if (v === "") {
      u.fragment = null;
      stripOpaqueTrailingSpaces(u);
      return;
    }
    u.fragment = "";
    this.#apply(v[0] === "#" ? v.slice(1) : v, S.fragment);
  }
  toString() { return this.href; }
  toJSON() { return this.href; }
  get [Symbol.toStringTag]() { return "URL"; }

  #canHaveCredentials() {
    const u = this[RECORD];
    return u.host !== null && u.host !== "" && u.scheme !== "file";
  }
  /** Setters parse into the record in place; a failure keeps what was already set, as the spec's setters do. */
  #apply(input, state) {
    basicParse(input.toWellFormed(), null, this[RECORD], state);
  }
}

function stripOpaqueTrailingSpaces(u) {
  if (hasOpaquePath(u) && u.fragment === null && u.query === null) u.path = u.path.replace(/ +$/, "");
}

// ---- URLSearchParams ---------------------------------------------------------------------------------------------

const LIST = Symbol("list");
const OWNER = Symbol("owner");

/** application/x-www-form-urlencoded parsing. */
export function parseQuery(input) {
  const list = [];
  for (const part of input.split("&")) {
    if (part === "") continue;
    const i = part.indexOf("=");
    const name = i < 0 ? part : part.slice(0, i);
    const value = i < 0 ? "" : part.slice(i + 1);
    list.push([percentDecode(name.replace(/\+/g, " ")), percentDecode(value.replace(/\+/g, " "))]);
  }
  return list;
}

const formEncode = (s) =>
  encodeURIComponent(s.toWellFormed()).replace(/[!'()~]|%20/g, (c) => (c === "%20" ? "+" : pct(c.charCodeAt(0))));

export class URLSearchParams {
  constructor(init = "") {
    this[OWNER] = null;
    // next/navigation's ReadonlyURLSearchParams chains to this prototype without a LIST: it takes the iterable branch
    if (init instanceof URLSearchParams && init[LIST]) this[LIST] = init[LIST].map(([k, v]) => [k, v]);
    else if (typeof init === "object" && init !== null && typeof init[Symbol.iterator] === "function") {
      this[LIST] = [];
      for (const pair of init) {
        const p = [...pair];
        if (p.length !== 2) throw new TypeError("URLSearchParams: each pair must have exactly two items");
        this[LIST].push([String(p[0]).toWellFormed(), String(p[1]).toWellFormed()]);
      }
    } else if (typeof init === "object" && init !== null) {
      this[LIST] = Object.keys(init).map((k) => [k.toWellFormed(), String(init[k]).toWellFormed()]);
    } else {
      const s = String(init);
      this[LIST] = parseQuery(s[0] === "?" ? s.slice(1) : s);
    }
  }
  get size() { return this[LIST].length; }
  append(name, value) { this[LIST].push([String(name).toWellFormed(), String(value).toWellFormed()]); this.#update(); }
  delete(name, value) {
    name = String(name);
    this[LIST] = this[LIST].filter(([k, v]) => k !== name || (value !== undefined && v !== String(value)));
    this.#update();
  }
  get(name) { const e = this[LIST].find(([k]) => k === String(name)); return e ? e[1] : null; }
  getAll(name) { return this[LIST].filter(([k]) => k === String(name)).map(([, v]) => v); }
  has(name, value) { return this[LIST].some(([k, v]) => k === String(name) && (value === undefined || v === String(value))); }
  set(name, value) {
    name = String(name).toWellFormed();
    value = String(value).toWellFormed();
    const i = this[LIST].findIndex(([k]) => k === name);
    if (i < 0) this[LIST].push([name, value]);
    else this[LIST] = [...this[LIST].slice(0, i), [name, value], ...this[LIST].slice(i + 1).filter(([k]) => k !== name)];
    this.#update();
  }
  sort() {
    // stable sort by UTF-16 code units
    this[LIST] = this[LIST].map((e, i) => [e, i]).sort(([a, i], [b, j]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : i - j)).map(([e]) => e);
    this.#update();
  }
  forEach(cb, thisArg) { for (let i = 0; i < this[LIST].length; i++) cb.call(thisArg, this[LIST][i][1], this[LIST][i][0], this); }
  *entries() { for (let i = 0; i < this[LIST].length; i++) yield [this[LIST][i][0], this[LIST][i][1]]; }
  *keys() { for (const [k] of this.entries()) yield k; }
  *values() { for (const [, v] of this.entries()) yield v; }
  [Symbol.iterator]() { return this.entries(); }
  toString() { return this[LIST].map(([k, v]) => formEncode(k) + "=" + formEncode(v)).join("&"); }
  get [Symbol.toStringTag]() { return "URLSearchParams"; }

  #update() {
    const url = this[OWNER];
    if (!url) return;
    const s = this.toString();
    url[RECORD].query = s === "" ? null : s;
    if (s === "") stripOpaqueTrailingSpaces(url[RECORD]);
  }
}

// ECMAScript built-ins Hermes (Android) lacks or reads differently:
// android/runtime/kotlin/dev/nextnative/js/NNPolyfills.kt's BOOT + BODY in a fresh V8 context with the built-ins taken
// away, against V8's own answers (V8 = Chrome's engine): Uint8Array base64 / hex and Date.parse's non-ISO forms; and the
// Android islands build's `v`-flag RegExp rewrite (hermesc rejects `/…/v`: query-string failed the whole build).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/hermes-builtins.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { unicodeSetsAsUnicode } from '../islands.ts';

const PKG = fileURLToPath(new URL('../../../', import.meta.url));
const REPO = path.resolve(PKG, '../..');
const kt = fs.readFileSync(path.join(PKG, 'android/runtime/kotlin/dev/nextnative/js/NNPolyfills.kt'), 'utf8');
const raw = (name: string) => new RegExp(`const val ${name} = """([\\s\\S]*?)"""`).exec(kt)![1];
const BOOT = raw('BOOT'), BODY = raw('BODY');

/** A V8 context as Hermes 260318099 sees these built-ins: no Uint8Array base64 / hex, Date.parse ISO only. */
function hermesLike() {
  const ctx = vm.createContext({});
  vm.runInContext(`
    delete Array.fromAsync; // absent on Node 20, present on newer hosts
    delete RegExp.escape; // Node 22 lacks it, Node 24 has it: the same start either way
    for (const n of ["fromBase64", "fromHex"]) delete Uint8Array[n];
    for (const n of ["toBase64", "toHex", "setFromBase64", "setFromHex"]) delete Uint8Array.prototype[n];
    const iso = Date.parse;
    // and two non-ISO strings Hermes 260318099 reads on the emulator where V8 says Invalid Date (Asia/Nicosia answers)
    const lenient = { "2024-01-15 24:30": 1705357800000, "Mon Jan 15 2024 1:05:09PM +0200": 1705273509000 };
    Date.parse = function parse(s) { s = String(s); return /^[+-]?\\d{4,6}-\\d\\d(-\\d\\d)?(T|$)/.test(s) ? iso(s) : lenient[s] ?? NaN; };
    globalThis.__nnWeb = { intl: (op) => op === "polyfills" ? ${JSON.stringify(BODY)} : null };`, ctx);
  const installed = vm.runInContext(BOOT, ctx) as string;
  return { ctx, installed, run: (code: string) => vm.runInContext(code, ctx) };
}

test('BOOT stands in for the missing names (lazily) and reports them', () => {
  const h = hermesLike();
  assert.equal(h.installed, 'fromAsync,escape,Uint8Array.fromBase64,Uint8Array.fromHex,Uint8Array.prototype.toBase64,Uint8Array.prototype.toHex,Uint8Array.prototype.setFromBase64,Uint8Array.prototype.setFromHex,Date.parse');
  assert.equal(h.run('typeof Array.fromAsync'), 'function');
  assert.equal(h.run('typeof Uint8Array.fromBase64'), 'function');
  // nothing missing: nothing replaced
  const ctx = vm.createContext({ __nnWeb: { intl: () => BODY } });
  vm.runInContext('Array.fromAsync = RegExp.escape = Uint8Array.fromBase64 = Uint8Array.fromHex = () => 0; for (const n of ["toBase64", "toHex", "setFromBase64", "setFromHex"]) Uint8Array.prototype[n] = () => 0;', ctx);
  assert.equal(vm.runInContext(BOOT, ctx), '');
});

test('Uint8Array base64 / hex as the spec (ES2026)', () => {
  const h = hermesLike();
  const cases: [string, string][] = [
    ['new Uint8Array([72, 101, 108, 108, 111]).toBase64()', 'SGVsbG8='],
    ['new Uint8Array([251, 255, 191]).toBase64({ alphabet: "base64url" })', '-_-_'],
    ['new Uint8Array([1]).toBase64({ omitPadding: true })', 'AQ'],
    ['new Uint8Array([]).toBase64()', ''],
    ['new Uint8Array([0, 15, 255]).toHex()', '000fff'],
    ['String(Uint8Array.fromBase64("SGVs bG8="))', '72,101,108,108,111'],
    ['String(Uint8Array.fromBase64("-_-_", { alphabet: "base64url" }))', '251,255,191'],
    ['String(Uint8Array.fromBase64("AQ"))', '1'],
    ['String(Uint8Array.fromHex("000fFF"))', '0,15,255'],
    ['(() => { try { Uint8Array.fromBase64("AQ", { lastChunkHandling: "strict" }); } catch (e) { return e.name; } })()', 'SyntaxError'],
    ['(() => { try { Uint8Array.fromBase64("AR==", { lastChunkHandling: "strict" }); } catch (e) { return e.name; } })()', 'SyntaxError'],
    ['String(Uint8Array.fromBase64("AR=="))', '1'],
    ['String(Uint8Array.fromBase64("SGVsbA", { lastChunkHandling: "stop-before-partial" }))', '72,101,108'],
    ['(() => { try { Uint8Array.fromBase64("a+b/", { alphabet: "base64url" }); } catch (e) { return e.name; } })()', 'SyntaxError'],
    ['(() => { try { Uint8Array.fromHex("abc"); } catch (e) { return e.name; } })()', 'SyntaxError'],
    ['(() => { try { Uint8Array.fromHex("zz"); } catch (e) { return e.name; } })()', 'SyntaxError'],
    ['(() => { try { Uint8Array.fromBase64(1); } catch (e) { return e.name; } })()', 'TypeError'],
    ['(() => { try { Uint8Array.prototype.toBase64.call([1]); } catch (e) { return e.name; } })()', 'TypeError'],
    ['(() => { const a = new Uint8Array(4); const r = a.setFromBase64("SGVsbG8="); return JSON.stringify(r) + String(a); })()', '{"read":4,"written":3}72,101,108,0'],
    ['(() => { const a = new Uint8Array(2); const r = a.setFromHex("0a0b0c"); return JSON.stringify(r) + String(a); })()', '{"read":4,"written":2}10,11'],
  ];
  for (const [code, want] of cases) assert.equal(String(h.run(code)), want, code);
  // round trip of every byte value, both alphabets, against Node's Buffer
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  assert.equal(h.run(`new Uint8Array([${[...all]}]).toBase64()`), all.toString('base64'));
  assert.equal(h.run(`new Uint8Array([${[...all]}]).toBase64({ alphabet: "base64url", omitPadding: true })`), all.toString('base64url'));
  assert.equal(h.run(`Uint8Array.fromBase64(${JSON.stringify(all.toString('base64'))}).join()`), [...all].join());
});

// strings Hermes's Date.parse returns NaN for that V8 (Chrome) reads, and some it should keep rejecting: the skeptic's
// five classes V8 rejects that the first fallback read as dates
const DATES = ['2024/01/15', '2024/1/5', '2024/01/15 13:05', '2024/01/15 13:05:09', '01/15/2024', '1/15/2024 1:05 PM', '1/15/2024 12:30 am',
  '12/31/99', '6/7/24', 'Jan 15, 2024', 'January 15, 2024 13:05:09', 'jan 15 2024', '15 Jan 2024', '15 Jan 2024 13:05', '15-Jan-2024',
  'Mon Jan 15 2024', 'Monday, January 15, 2024', 'Mon Jan 15 2024 13:05:09 GMT+0200 (Eastern European Standard Time)',
  'Jan 15 2024 13:05:09 GMT-0500', '2024/01/15 13:05:09 UTC', '2024/01/15 13:05:09 +05:30', 'January 15, 2024 1:05:09.250 PM',
  'Dec 25, 1999 23:59:59 PST', 'Jan 15', '1/15', 'Thu, 01 Jan 1970 00:00:00 GMT', '2024/02/30',
  'not a date', '', '2024/13/01', '13/45/2024', '1/15/2024 25:00', 'Jan Feb 2024', '1/2/3/4',
  '1/15/2024 1:05PM', '2024/01/15 24:30', '01/15/2024T13:05', '1/15 +0200', '2024/01/15 (comment)T13:05', '2024/01/15 24:00',
  '((a) b) 2024/01/15', 'x2024', '2024-01-15 13:05', '2024-01-15T13:05+0530', '1/1/2024 10:00 GMT-08:30',
  '2024-01-15 24:30', 'Mon Jan 15 2024 1:05:09PM +0200'];
// a generated corpus: date forms x time forms x zones (7392 strings)
const CORPUS = (() => {
  const dates = ['2024/01/15', '01/15/2024', '1/15/2024', '1/15', '15 Jan 2024', 'Jan 15, 2024', 'January 15 2024', '2024-01-15', '15-Jan-2024',
    'Mon Jan 15 2024', '12/31/99', '2024/1/5', 'Jan 2024', '15.01.2024', 'Monday, January 15, 2024', '+002024-01-15', '2024-01', '2024/02/30', '1/2/3/4', '13/45/2024'];
  const times = ['', ' 13:05', ' 1:05 PM', ' 1:05PM', ' 1:05:09PM', ' 24:00', ' 24:30', ' 24:00:01', ' 12:00 am', ' 13:05:09.250', ' 13:05:09.2', ' 1:5',
    ' 13::', 'T13:05', 'T13:05:09Z', ' 13:05:09.1234567', ' 1 PM', ' 13:05 pm', ' 00:00', ' (comment)T13:05', ' 13:05 (c)', ' 25:00', ' 13:05:09.250PM'];
  const zones = ['', ' Z', ' UTC', ' GMT', ' GMT+0200', ' +0200', ' +02:00', ' -5', ' EST', ' PDT', ' UTC-0530', 'Z', ' (EET)', ' GMT+12345', ' +02:30 (X)', ')'];
  return dates.flatMap((d) => times.flatMap((t) => zones.map((z) => d + t + z)));
})();

test('Date.parse fallback = V8 (its DateParser ported): the forms V8 reads and the ones it rejects', () => {
  const h = hermesLike();
  h.run('void Uint8Array.fromBase64'); // BODY loads on first use of a name BOOT stood in for
  const all = [...DATES, ...CORPUS];
  // the parser itself, and Date.parse as an app sees it (Hermes's ISO parser first)
  const direct = JSON.parse(h.run(`JSON.stringify((${JSON.stringify(all)}).map((s) => String(__nnDateParse(s))))`) as string) as string[];
  const parsed = JSON.parse(h.run(`JSON.stringify((${JSON.stringify(all)}).map((s) => String(Date.parse(s))))`) as string) as string[];
  const wrong = all.filter((s, i) => direct[i] !== String(Date.parse(s)) || parsed[i] !== String(Date.parse(s)));
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} of ${all.length} differ from V8`);
});

test('Date wrapper: Date.parse / new Date(string) use the fallback; the rest is the engine\'s Date', () => {
  const h = hermesLike();
  const r = JSON.parse(h.run(`JSON.stringify([
    Date.parse("Jan 15, 2024") === new Date(2024, 0, 15).getTime(),
    new Date("2024/01/15").getDate(), new Date("2024-01-15T00:00:00Z").getTime(), String(new Date("garbage").getTime()),
    new Date(0).getTime(), new Date(2024, 0, 15, 13).getHours(), typeof Date(), typeof Date.now(), Date.UTC(2024, 0, 1),
    new Date("2024/01/15") instanceof Date, new Date(5).constructor === Date, Object.prototype.toString.call(new Date()),
    (class X extends Date { y() { return this.getFullYear(); } }).prototype.constructor.name,
    new (class X extends Date { y() { return this.getFullYear(); } })("Jan 15, 2024").y(), Date.length, Date.name,
    new Date(new Date(7)).getTime(),
  ])`) as string);
  assert.deepEqual(r, [true, 15, Date.UTC(2024, 0, 15), 'NaN', 0, 13, 'string', 'number', Date.UTC(2024, 0, 1), true, true, '[object Date]', 'X', 2024, 7, 'Date', 7]);
});

test('`v`-flag patterns as `u` ones (or null for v-only syntax)', () => {
  assert.equal(unicodeSetsAsUnicode("[!'\\(\\)*]"), "[!'\\(\\)*]");
  assert.equal(unicodeSetsAsUnicode('\\[(?<index>\\d*)\\]$'), '\\[(?<index>\\d*)\\]$');
  assert.equal(unicodeSetsAsUnicode('\\p{Surrogate}'), '\\p{Surrogate}');
  assert.equal(unicodeSetsAsUnicode('[\\&\\!\\#a-z\\-]'), '[&!#a-z\\-]'); // reserved double punctuators: no escape in u mode
  assert.equal(unicodeSetsAsUnicode('\\&[^\\,]'), '\\&[^,]'); // outside a class an escape stays (both modes: an error / the same)
  for (const p of ['[\\p{L}--[a-z]]', '[\\p{L}&&\\p{ASCII}]', '[[a-z]]', '[\\q{abc}]']) assert.equal(unicodeSetsAsUnicode(p), null, p);
  // each result means the same in u mode (V8): the same matches over a sample
  const sample = "a!b'(c)*d[12]e&f,g-h\u{1F600}";
  for (const [p, f] of [["[!'\\(\\)*]", 'g'], ['[\\&\\,\\-]', 'g'], ['\\[(?<i>\\d*)\\]', '']] as const)
    assert.deepEqual(sample.match(new RegExp(unicodeSetsAsUnicode(p)!, f + 'u')), sample.match(new RegExp(p, f + 'v')), p);
});

test('an Android islands build has no `v`-flag RegExp left (hermesc compiles it); iOS keeps them', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-whb-'));
  try {
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'));
    fs.mkdirSync(path.join(tmp, 'app'));
    // query-string 9.3's patterns (base.js), a literal constructor call, and one v-only class left alone
    fs.writeFileSync(path.join(tmp, 'app/qs.ts'), [
      "export const encode = (s: string) => encodeURIComponent(s).replaceAll(/[!'\\(\\)*]/gv, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`);",
      'export const index = (k: string) => /\\[(?<index>\\d*)\\]$/v.exec(k)?.groups?.index;',
      'export const surrogate = (s: string) => /\\p{Surrogate}/v.test(s);',
      'export const made = () => new RegExp("[\\\\&\\\\,]", "gv");',
      'export const setOp = () => typeof RegExp === "function" ? null : /[\\p{L}--[a-z]]/v;',
    ].join('\n'));
    fs.writeFileSync(path.join(tmp, 'app/x.tsx'), '"use client";\nimport { encode, index, surrogate, made, setOp } from "./qs";\nexport default function X() { return <p>{encode("a!b") + index("a[3]") + surrogate("x") + String(made()) + String(setOp())}</p>; }\n');
    const out = (p: 'ios' | 'android') => path.join(tmp, p, 'islands.js');
    for (const platform of ['ios', 'android'] as const) {
      const r = await buildIslands({ projectDir: tmp, outFile: out(platform), mode: 'release', platform });
      assert.ok(r.ok, r.error);
    }
    // the entry and its chunks
    const all = (p: string) => fs.readdirSync(path.join(tmp, p), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js'))
      .map((f) => fs.readFileSync(path.join(tmp, p, f), 'utf8')).join('\n');
    const android = all('android'), ios = all('ios');
    const has = (code: string, re: RegExp) => re.test(code);
    // the es2022 lowering may turn literals into RegExp(`…`, `flags`) calls: either form counts
    const flags = (f: string) => new RegExp(`/${f}\\b|[\`"']${f}[\`"']`);
    assert.ok(has(ios, flags('gv')) && has(ios, flags('v')), 'iOS keeps the v flag');
    assert.ok(!has(android, flags('gv')), 'no gv left on Android');
    assert.ok(!/Surrogate\}(\/v|[`"'],\s*[`"']v)/.test(android) && !/\]\$(\/v|[`"'],\s*[`"']v)/.test(android), 'no v flag left on the u-compatible patterns');
    assert.ok(has(android, flags('gu')) && has(android, /\[&,\]/), 'rewritten literal and new RegExp arguments');
    assert.ok(has(android, /p\{L\}--\[a-z\]\](\/v|[`"'],\s*[`"']v)/), 'v-only syntax: left as written');
    // hermesc (the Android build's compiler) compiles the Android output
    const hermesc = path.join(os.homedir(), '.next-native/cache/android/hermes-260318099.0.4/hermesc/package/hermesc/osx-bin/hermesc');
    if (fs.existsSync(hermesc)) {
      const src = path.join(tmp, 'hermes.js');
      fs.writeFileSync(src, android.replace(/\/\[\\p\{L\}--\[a-z\]\]\/v/g, 'null')); // left as written: hermesc would reject it
      const r = spawnSync(hermesc, ['-emit-binary', '-O', '-Xes6-block-scoping', '-Xasync-generators', '-out', path.join(tmp, 'h.hbc'), src], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

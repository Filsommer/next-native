// The islands' URL / URLSearchParams (src/runtime/web/url.js) against Chrome's on a corpus of parser edge cases
// (web-url-corpus.ts): parse results, every component, origins, setters, URLSearchParams. Chrome is the oracle, not the
// Node that runs the tests (Node 24's ada follows WHATWG changes Chrome has not shipped: `^` in paths, an opaque path's
// trailing space): its results are recorded in test-fixtures/web-url-chrome.json by web-url-chrome.ts.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/web-url.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { URL as NNURL, URLSearchParams as NNParams } from '../../runtime/web/url.js';
import * as corpus from './web-url-corpus.ts';
import type { Results } from './web-url-corpus.ts';

const chrome: Results & { chrome: string } = JSON.parse(fs.readFileSync(new URL('../test-fixtures/web-url-chrome.json', import.meta.url), 'utf8'));
const nn = corpus.evaluate(NNURL, NNParams, corpus);
const REGENERATE = 'the corpus changed since Chrome\'s results were recorded: run node --experimental-strip-types --no-warnings src/compiler/test/web-url-chrome.ts (headless Chrome)';
const key = (r: { input: string; base?: string }) => `${JSON.stringify(r.input)} @ ${r.base}`;

// Where Chrome departs from the WHATWG URL spec and the shim keeps the spec (as WebKit and Node's ada do), case by case:
// every other parse must equal Chrome's. The shim's result is Chrome's with `want`'s components replaced (or `want`
// whole when Chrome fails). None of it occurs in an http(s) page's links, paths or queries, where the shim follows
// Chrome (`^` and `|` in paths, `'` in every query); file: URLs keep the spec (an opaque origin, no localhost host,
// Windows drive letters), Chrome on macOS has none of these. A listed case that stops differing fails the test.
type Result = Results['parses'][number]['result'];
const EVERY_BASE = corpus.BASES;
const FILE_BASE = ['file:///C:/dir/file'];
const fileUrl = (pathname: string) => ({ href: `file://${pathname}`, origin: 'null', protocol: 'file:', username: '', password: '', host: '', hostname: '', port: '', pathname, search: '', hash: '' });
const DEPARTURES: { why: string; want: Result | Partial<Record<string, string>>; cases: (readonly [input: string, bases: readonly (string | undefined)[]])[] }[] = [
  { why: 'a host with a forbidden code point: Chrome escapes it, the spec fails', want: 'failure', cases: [['http://exa mple.com', EVERY_BASE], ['http://exa%20mple.com', EVERY_BASE]] },
  { why: 'a host with *: Chrome escapes it, the spec keeps it', want: { href: 'http://*.example/', origin: 'http://*.example', host: '*.example', hostname: '*.example' }, cases: [['http://*.example', EVERY_BASE]] },
  { why: 'IPv4 in IPv6 with a leading zero: Chrome accepts it, the spec fails', want: 'failure', cases: [['http://[::01.2.3.4]', EVERY_BASE]] },
  { why: 'a file: URL\'s origin: opaque in the spec, "file://" in Chrome', want: { origin: 'null' }, cases: [
    ...['file:///etc/passwd', 'file://host/share', 'file:..', 'file:', 'file:?q', 'file:#f', 'file:///./x'].map((input) => [input, EVERY_BASE] as const),
    ...['file:C:/x', 'file:c:\\foo\\bar'].map((input) => [input, EVERY_BASE.filter((b) => b !== FILE_BASE[0])] as const),
    ...['//host/path', 'rel/path', '../up', './here', '.', '..', '', '?only=query', '#only-frag', 'a/./b/../c', '/C:/x', '1http://h', 'a_b:x'].map((input) => [input, FILE_BASE] as const),
  ] },
  { why: 'file://localhost: the spec drops the host, Chrome keeps it', want: fileUrl('/etc'), cases: [['file://localhost/etc', EVERY_BASE]] },
  { why: 'file://localhost, as above', want: fileUrl('/x'), cases: [['file://LOCALHOST/x', EVERY_BASE]] },
  // Windows drive letters: the spec turns C| into C:, keeps it as a path's root against .. and a base's path, and
  // takes file://C:/x's C: as one; Chrome on macOS knows none of it
  { why: 'a Windows drive letter', want: fileUrl('/C:/x'), cases: [['file:/C|/x', EVERY_BASE], ['file://C:/x', EVERY_BASE], ['file:C:/x', FILE_BASE], ['C|/x', FILE_BASE]] },
  { why: 'a Windows drive letter', want: fileUrl('/C:/'), cases: [['file:///C|/a/../..', EVERY_BASE], ['/foo/..', FILE_BASE]] },
  { why: 'a Windows drive letter', want: fileUrl('/C:/abs/path'), cases: [['/abs/path', FILE_BASE]] },
  { why: 'a Windows drive letter', want: fileUrl('/C:/too/far'), cases: [['../../../../too/far', FILE_BASE]] },
  { why: 'a Windows drive letter', want: fileUrl('/C:/a/c'), cases: [['/a/%2e/b/%2E%2e/c', FILE_BASE]] },
  { why: 'a Windows drive letter', want: fileUrl('/C:/b'), cases: [['/a/.%2e/b', FILE_BASE]] },
  { why: 'a Windows drive letter', want: fileUrl('/C:/foo/'), cases: [['/foo/.', FILE_BASE]] },
  { why: 'a Windows drive letter', want: fileUrl('/c:/foo/bar'), cases: [['file:c:\\foo\\bar', FILE_BASE]] },
];
const departure = new Map(DEPARTURES.flatMap(({ why, want, cases }) => cases.flatMap(([input, bases]) => bases.map((base) => [key({ input, base }), { why, want }] as const))));
// setters: the shim's result where it keeps the spec
const CHROME_ONLY_SETTERS: [string, string, string][] = [
  ['sc://h/p .protocol = "http"', 'sc://h/p', 'a non-special URL made special: the spec refuses'],
  ['file://h/x .host = "localhost"', 'file:///x', 'file://localhost, as above'],
  ['sc:op ?q .search = ""', 'sc:op', 'an opaque path ending in a space without a query: the spec drops the space, Chrome keeps it'],
  ['sc:op #f .hash = ""', 'sc:op', 'the same without a fragment'],
];

test(`URL parsing matches Chrome ${chrome.chrome} on the corpus`, () => {
  assert.deepEqual(chrome.parses.map(key), nn.parses.map(key), REGENERATE);
  const keys = new Set(nn.parses.map(key));
  assert.deepEqual([...departure.keys()].filter((k) => !keys.has(k)), [], 'listed departures not in the corpus');
  const diffs = nn.parses.flatMap((got, i) => {
    const chromes = chrome.parses[i].result;
    const listed = departure.get(key(got));
    const want = !listed ? chromes : typeof listed.want === 'object' && typeof chromes === 'object' ? { ...chromes, ...listed.want } : listed.want;
    const problems = [];
    if (JSON.stringify(want) !== JSON.stringify(got.result)) problems.push(`${key(got)}${listed ? ` (listed: ${listed.why})` : ''}\n  want   ${JSON.stringify(want)}\n  nn     ${JSON.stringify(got.result)}${listed ? `\n  chrome ${JSON.stringify(chromes)}` : ''}`);
    else if (listed && JSON.stringify(want) === JSON.stringify(chromes)) problems.push(`${key(got)}: listed (${listed.why}) but the shim now matches Chrome: unlist it`);
    return problems;
  });
  console.log(`URL corpus: ${nn.parses.length} parses: ${nn.parses.length - departure.size} as Chrome ${chrome.chrome}, ${departure.size} listed departures; ${diffs.length} problems`);
  assert.deepEqual(diffs, []);
});

test(`URL setters match Chrome ${chrome.chrome}`, () => {
  const what = (s: { href: string; key: string; value: string }) => `${s.href} .${s.key} = ${JSON.stringify(s.value)}`;
  assert.deepEqual(chrome.setters.map(what), nn.setters.map(what), REGENERATE);
  const listed = new Map(CHROME_ONLY_SETTERS.map(([k, want, why]) => [k, { want, why }]));
  assert.deepEqual([...listed.keys()].filter((k) => !nn.setters.some((s) => what(s) === k)), [], 'listed setters not in the corpus');
  const diffs = nn.setters.flatMap((s, i) => {
    const l = listed.get(what(s));
    if (l && l.want === chrome.setters[i].result) return [`${what(s)}: listed (${l.why}) but the shim now matches Chrome: unlist it`];
    const want = l ? l.want : chrome.setters[i].result;
    return s.result === want ? [] : [`${what(s)}: want ${want} nn ${s.result} (chrome ${chrome.setters[i].result})`];
  });
  assert.deepEqual(diffs, []);
});

test(`URLSearchParams matches Chrome ${chrome.chrome}`, () => {
  assert.deepEqual(chrome.params.map((p) => p.init), nn.params.map((p) => p.init), REGENERATE);
  assert.deepEqual(nn.params, chrome.params);
});

test('URLSearchParams: mutations, serialization, the URL it belongs to', () => {
  const p = new NNParams('b=2&a=1&c=3&a=0');
  p.sort();
  assert.equal(p.toString(), 'a=1&a=0&b=2&c=3');
  p.set('a', 'z');
  assert.equal(p.toString(), 'a=z&b=2&c=3');
  p.delete('b');
  p.append('é', 'ü &');
  assert.equal(p.toString(), 'a=z&c=3&%C3%A9=%C3%BC+%26');
  assert.ok(p.has('c', '3') && !p.has('c', '4'));
  assert.deepEqual(p.getAll('a'), ['z']);
  assert.equal(Object.prototype.toString.call(p), '[object URLSearchParams]');

  const u = new NNURL('http://h/p?x=1#f');
  u.searchParams.append('y', 'a b');
  assert.equal(u.href, 'http://h/p?x=1&y=a+b#f');
  u.search = '?z=9';
  assert.equal(u.searchParams.get('z'), '9');
  u.searchParams.delete('z');
  assert.equal(u.href, 'http://h/p#f');
  assert.equal(JSON.stringify({ u }), '{"u":"http://h/p#f"}');
  assert.ok(NNURL.canParse('/x', 'http://h') && !NNURL.canParse('/x'));
  assert.equal(NNURL.parse('nope'), null);
});

test('a long opaque-path URL (a megabyte data: URL) takes the fast path with the loop\'s result', () => {
  const big = 'QUJD'.repeat(300);
  const parts = (u: InstanceType<typeof NNURL>) => [u.href, u.protocol, u.pathname, u.search, u.hash, u.origin];
  for (const [head, tail] of [['data:image/png;base64,', ''], ['data:text/plain,a b ', '?q=1 2#f g'], ['DATA:x,', '#frag?no'], ['javascript:', 'void(0)'],
    ['mailto:', '?subject=hi'], ['sc:', '#x'], ['data:,é', ''], ['data:,\u0001', '']]) {
    const long = new NNURL(head + big + tail), short = new NNURL(head + 'QUJD' + tail);
    assert.deepEqual(parts(long).map((s) => s.replace(big, 'QUJD')), parts(short), head + tail);
  }
  assert.equal(new NNURL('http:' + big).href, 'http://' + big.toLowerCase() + '/'); // special schemes never take it
  assert.throws(() => new NNURL('/' + big, 'data:text/plain,x')); // a relative URL against an opaque base fails as before
});

// contrarian-review-merge sec (track 6): a host label of 150 000 non-ASCII code points went through
// Math.min(...codePoints) in the punycode encoder: RangeError (Maximum call stack size exceeded) on MAIN.
// Node 26.13 rejects this length. Pin the full Punycode result from Node 20–24:
// the first é encodes as 9ca and each repetition adds a zero delta (a).
test('a 150 000 code point IDN label encodes without a stack overflow', () => {
  const href = `http://${'é'.repeat(150_000)}.example/`;
  assert.equal(new NNURL(href).host, `xn--9c${'a'.repeat(150_000)}.example`);
});

// antigravity-security M15: a scheme named like an Object.prototype member is no special scheme (MAIN: `scheme in
// SPECIAL` took constructor: / toString: / __proto__: as special: a backslash became a slash, an empty host failed)
test('URL: schemes named like Object.prototype members parse as Node\'s (not special)', () => {
  for (const input of ['constructor://h/a\\b', 'toString:/x\\y', '__proto__://h/p', 'hasOwnProperty:///x', 'valueOf:']) {
    let want: string, got: string;
    try { want = new URL(input).href; } catch { want = 'failure'; }
    try { got = new NNURL(input).href; } catch { got = 'failure'; }
    assert.equal(got, want, input);
  }
});

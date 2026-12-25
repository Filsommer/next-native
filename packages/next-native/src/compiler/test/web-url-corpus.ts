// The URL corpus of web-url.test.ts (parser edge cases: inputs × bases, setters, URLSearchParams inits), shared with
// web-url-chrome.ts, which records Chrome's results for it in test-fixtures/web-url-chrome.json (the oracle).
export const BASES = [undefined, 'http://example.org/foo/bar?q#h', 'https://user:pw@h.com:8443/a/b/c', 'file:///C:/dir/file', 'sc://host/path', 'about:blank', 'data:text/plain,x'];
export const INPUTS = [
  'http://example.com', 'HTTP://EXAMPLE.COM/A?B#C', 'https://example.com:443/', 'http://example.com:80/', 'http://example.com:0080/',
  'ws://h:80/x', 'wss://h:443', 'ftp://h:21/', 'http://h:65535', 'http://h:65536', 'http://h:-1', 'http://h:1a',
  'http://user:pass@host/', 'http://user@host', 'http://:pass@host', 'http://@host', 'http://a:b@c:d@e/', 'http://us%er:p@ss@h/',
  'http://user name:pä ss@h/', 'http:\\\\host\\path\\to', 'http:/host/x', 'http:host/x', 'http:///host', 'https:////host//a//b',
  '//host/path', '/abs/path', 'rel/path', '../up', '../../../../too/far', './here', '.', '..', '', '?only=query', '#only-frag',
  'a/./b/../c', '/a/%2e/b/%2E%2e/c', '/a/.%2e/b', '/foo/..', '/foo/.', 'http://h/a/b/../../..', 'http://h/%7Efoo',
  'http://h/sp ace/"quote"<>`{}^|', 'http://h/?q=a b"c<d>e\'f`g{h}', 'sc://h/?q=a b\'c', 'http://h/#frag ment"<>`',
  'http://h/ünïcödé', 'http://h/?ünï=cödé', 'http://h/#ünï', 'http://h/\u{1F600}', 'http://h/%zz%2', 'http://h/%C3%A9',
  'http://ExAmPle.CoM', 'http://xn--nxasmq6b.com', 'http://bücher.de', 'http://ÉXAMPLE.com', 'http://例え.テスト', 'http://faß.de',
  'http://ｅｘａｍｐｌｅ.com', 'http://a。b．c｡d', 'http://exa mple.com', 'http://exa%20mple.com', 'http://exa<mple.com', 'http://%41.com',
  'http://%zz.com', 'http://a..b', 'http://.', 'http://..', 'http://a.b.', 'http://h_o_s_t', 'http://*.example',
  'http://127.0.0.1', 'http://127.1', 'http://0x7f.0.0.1', 'http://0177.0.0.1', 'http://2130706433', 'http://4294967295',
  'http://4294967296', 'http://256.0.0.1', 'http://1.2.3.4.5', 'http://1.2.3.4.', 'http://0x', 'http://08', 'http://09.1',
  'http://1.2.3.08', 'http://foo.1', 'http://foo.0x1', 'http://1.foo', 'http://[::1]', 'http://[::]', 'http://[1:2:3:4:5:6:7:8]',
  'http://[1:0:0:0:0:0:0:1]', 'http://[1:0:0:2:0:0:0:3]', 'http://[0:0:1:0:0:1:0:0]', 'http://[::ffff:192.168.0.1]', 'http://[::127.0.0.1]',
  'http://[1::2::3]', 'http://[1:2:3:4:5:6:7:8:9]', 'http://[::1.2.3]', 'http://[::1.2.3.4.5]', 'http://[::256.0.0.1]',
  'http://[::01.2.3.4]', 'http://[ABCD::EF]', 'http://[1:2:3]', 'http://[1::', 'http://[:1]', 'http://[1:]', 'http://[::1]:8080/x',
  'file:///etc/passwd', 'file://localhost/etc', 'file://LOCALHOST/x', 'file://host/share', 'file:C:/x', 'file:/C|/x', 'file:///C|/a/../..',
  'file:c:\\foo\\bar', 'file://C:/x', 'file:..', 'file:', 'file:?q', 'file:#f', '/C:/x', 'C|/x', 'C:', 'file:///./x',
  'mailto:user@example.com', 'javascript:alert(1)', 'data:text/html,<b>hi</b>', 'urn:isbn:0451450523', 'about:blank#x',
  'sc:opaque path ', 'sc:opaque path ?q', 'sc:opaque path #f', 'sc:\u0001x', 'sc://ho%st/p', 'sc://h st/', 'sc://[::1]/x',
  'sc://h:99999', 'sc://h:22/', 'sc://@/', 'sc:///x', 'sc://', 'sc:/', 'sc:', 'non-spec://h/../../x', 'non-spec:/.//x',
  'blob:https://example.com/uuid', 'blob:null/x', 'blob:sc://h/x', 'HTTPS://H/ü?ü#ü', '  http://trim.me/  ', '\t\nhttp://h\t/a\nb',
  'http://h/\u0000x', 'http:', 'https:', 'http://', 'http:///', 'ws:', '1http://h', 'a+b-c.d:x', 'a_b:x', 'http://h/a?b?c#d#e',
  'http://h?', 'http://h#', 'http://h/?#', 'http://h:/', 'http://h:/x', 'http://[::1]:', 'http://ex\u0000ample.com', 'http://h/\uD800x',
];

export const SETTERS: [string, keyof URL, string][] = [
  ['http://h/p', 'protocol', 'https'], ['http://h/p', 'protocol', 'ftp:'], ['http://h/p', 'protocol', 'sc'], ['sc://h/p', 'protocol', 'http'],
  ['http://h:8080/', 'protocol', 'https'], ['https://h:80/', 'protocol', 'http'], ['http://u@h/', 'protocol', 'file'], ['file:///x', 'protocol', 'http'],
  ['http://h/', 'protocol', '1x'], ['http://h/', 'protocol', 'ht tp'], ['http://h/', 'username', 'a b@c'], ['http://h/', 'password', 'p:w/d'],
  ['file:///x', 'username', 'u'], ['http://h/', 'host', 'other.com:8080'], ['http://h:1/', 'host', 'b.com:'], ['http://h/', 'host', ''],
  ['sc://h/', 'host', ''], ['http://h/', 'host', 'a/b'], ['http://h/', 'host', '[::1]:9'], ['http://h:5/', 'hostname', 'x.com:9'],
  ['http://h/', 'hostname', 'EXAMPLE.org'], ['file://h/x', 'host', 'localhost'], ['mailto:x', 'host', 'h'], ['http://h/', 'port', '8080'],
  ['http://h:9/', 'port', ''], ['http://h/', 'port', '80'], ['http://h/', 'port', '12ab'], ['http://h/', 'port', 'ab'], ['http://h/', 'port', '99999'],
  ['file:///x', 'port', '1'], ['http://h/a', 'pathname', 'b/c d'], ['http://h/a', 'pathname', '/../x/./y'], ['sc:op', 'pathname', '/x'],
  ['sc://h', 'pathname', 'x'], ['sc:/x', 'pathname', ''], ['http://h/a', 'pathname', '\\x\\y'], ['http://h/', 'search', 'a=b c'],
  ['http://h/', 'search', '?x'], ['http://h/?x', 'search', ''], ['sc:op ?q', 'search', ''], ['http://h/', 'hash', 'f g'], ['http://h/#x', 'hash', ''],
  ['sc:op #f', 'hash', ''], ['http://h/', 'href', 'https://other/x'],
];

export const PARAM_INITS: (string | string[][] | Record<string, string>)[] = ['', '?a=1&b=2&a=3', 'a=b=c&&d&=e&f=', 'q=%zz&r=%C3%A9&s=a+b%2Bc', 'x=%F0%9F%98%80&y=\u00e9', [['a', '1'], ['b', 'x y']], { k: 'v', 'sp ace': '!\'()~*' }];

export const COMPONENTS = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const;

export type Results = {
  parses: { input: string; base?: string; result: 'failure' | Record<string, string> }[];
  setters: { href: string; key: string; value: string; result: string }[];
  params: { init: unknown; string: string; entries: [string, string][]; size: number }[];
};

/** The corpus's results under a URL / URLSearchParams pair. Self-contained (no imports, no closure): web-url-chrome.ts
 *  runs its source in Chrome. */
export function evaluate(Url: any, Params: any, corpus: { BASES: (string | undefined)[]; INPUTS: string[]; SETTERS: [string, string, string][]; PARAM_INITS: unknown[]; COMPONENTS: readonly string[] }): Results {
  const out: Results = { parses: [], setters: [], params: [] };
  for (const base of corpus.BASES) for (const input of corpus.INPUTS) {
    let result: 'failure' | Record<string, string>;
    try {
      const u = base === undefined ? new Url(input) : new Url(input, base);
      result = Object.fromEntries(corpus.COMPONENTS.map((k) => [k, u[k]]));
    } catch {
      result = 'failure';
    }
    out.parses.push(base === undefined ? { input, result } : { input, base, result });
  }
  for (const [href, key, value] of corpus.SETTERS) {
    const u = new Url(href);
    u[key] = value;
    out.setters.push({ href, key, value, result: u.href });
  }
  for (const init of corpus.PARAM_INITS) {
    const p = new Params(init);
    out.params.push({ init, string: p.toString(), entries: [...p], size: p.size });
  }
  return out;
}

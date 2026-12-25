// A sheet of another site imported by the app's CSS (`@import url("https://fonts.googleapis.com/css2?family=Poppins…")`
// in globals.css; Bunny, Fontshare, Adobe Fonts alike). Next leaves the @import at the top of the chunk for the browser
// to load; a native build fetches the sheet on the Mac and converts it in the importer's place, as its own input right
// before the importing sheet (CSS Cascade 5 §6.4: an imported sheet's rules come first). The fetch sends Chrome's user
// agent: the font services answer per browser (Google: WOFF2 with unicode-range subsets for Chrome, one whole TTF per
// weight for an unknown agent), so the faces are the ones Chrome gets. The font files the sheet's @font-face rules name
// are fetched like it: release embeds them (bundle.ts bundleStyles), dev serves them through the companion
// (`/__nn/fonts/r-<hash>.woff2`). Sheets and files are cached by URL under the project's node_modules/.cache (font
// services version their file URLs; a sheet URL names its families and weights): one fetch per machine, builds work
// offline afterwards.
import { createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { CssInput } from './styles/types.ts';

export const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';

const REMOTE = /^https?:\/\//i;
/** an @import at the sheet's start (only those apply: CSS Cascade 5 §6.1) of an absolute http(s) URL, with its
 *  layer / supports() / media conditions */
const IMPORT = /^@import\s+(?:url\(\s*(["']?)([^"')\s]+)\1\s*\)|(["'])((?:(?!\3).)+)\3)\s*([^;]*);/is;

export const isRemote = (url: string) => REMOTE.test(url);

/** The file name a remote font is kept under (`fonts/<name>` in the style table): the URL's hash, its extension
 *  (`.woff2` for a URL without one: the dev clients ask TTF of those on Android; the bytes decide the conversion). */
export function remoteFontName(url: string): string {
  const ext = /\.(woff2?|[ot]tf)$/i.exec(new URL(url).pathname)?.[0].toLowerCase() ?? '.woff2';
  return `r-${createHash('sha256').update(url).digest('hex').slice(0, 16)}${ext}`;
}

/** The cache folder of a project: node_modules/.cache/next-native/remote of the nearest node_modules (a workspace app's
 *  may be the root's), else the user's ~/.next-native/cache/remote (never the shared temp dir: review-2 #12). */
export function remoteCacheDir(projectDir: string): string {
  for (let d = path.resolve(projectDir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'node_modules'))) return path.join(d, 'node_modules', '.cache', 'next-native', 'remote');
    if (path.dirname(d) === d) return path.join(os.homedir(), '.next-native', 'cache', 'remote');
  }
}

/** What a build never fetches from (review-2 #12): this Mac, its networks, link-local (cloud metadata), multicast; IPv4
 *  inside IPv6 (`::ffff:127.0.0.1`) too. NN_REMOTE_ALLOW_PRIVATE=1: the tests' own servers (plain http too). */
const PRIVATE = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(a, n, 'ipv6');
const refused = (address: string) => !process.env.NN_REMOTE_ALLOW_PRIVATE && PRIVATE.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');
const MAX_BYTES = 32 << 20;

/** GET with Chrome's user agent: http(s) only, never to a private address (checked on the address connected to: a DNS
 *  name's too), redirects (5) checked again, at most MAX_BYTES, 20 s in all. */
function get(url: string, deadline = Date.now() + 20_000, hops = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!/^https?:$/.test(u.protocol)) return reject(new Error(`${u.protocol} is not allowed`));
    // a sheet or font over plain http could be changed on the way, then cached and embedded (a redirect to it too);
    // browsers block it on an https page as well. NN_REMOTE_ALLOW_PRIVATE=1: the tests' local servers
    if (u.protocol === 'http:' && !process.env.NN_REMOTE_ALLOW_PRIVATE) return reject(new Error('plain http is not allowed: use its https URL'));
    if (net.isIP(host) && refused(host)) return reject(new Error(`${host} is a private or loopback address: not allowed`));
    const lookup = ((name: string, opts: dns.LookupOptions, cb: (e: Error | null, a: unknown, f?: number) => void) => dns.lookup(name, opts, (e, a, f) => {
      const bad = e ? null : (Array.isArray(a) ? a : [{ address: a }]).find((x) => refused(x.address));
      cb(bad ? new Error(`${name} is ${bad.address}, a private or loopback address: not allowed`) : e, a, f);
    })) as never;
    const timer = setTimeout(() => req.destroy(new Error('timed out after 20 s')), Math.max(0, deadline - Date.now()));
    const fail = (e: Error) => { clearTimeout(timer); reject(e); };
    const req = (u.protocol === 'https:' ? https : http).get(u, { headers: { 'user-agent': CHROME_UA, accept: 'text/css,*/*;q=0.1' }, lookup }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        clearTimeout(timer);
        return hops >= 5 ? reject(new Error('too many redirects')) : get(new URL(res.headers.location, u).href, deadline, hops + 1).then(resolve, reject);
      }
      if (status < 200 || status >= 300) { res.resume(); return fail(new Error(`HTTP ${status}`)); }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { if ((size += c.length) > MAX_BYTES) req.destroy(new Error(`too large (over ${MAX_BYTES} bytes)`)); else chunks.push(c); });
      res.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
      res.on('error', fail);
    });
    req.on('error', fail);
  });
}

const inflight = new Map<string, Promise<Buffer>>();

/** A remote file's bytes: from the cache, else fetched (`get`) and cached. Throws when it cannot. */
export function fetchRemote(url: string, cacheDir: string): Promise<Buffer> {
  const file = path.join(cacheDir, createHash('sha256').update(url).digest('hex').slice(0, 32));
  if (fs.existsSync(file)) return Promise.resolve(fs.readFileSync(file));
  let p = inflight.get(file);
  if (!p) {
    p = (async () => {
      const data = await get(url);
      fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`; // (its own name: another build may write the same entry)
      fs.writeFileSync(tmp, data, { flag: 'wx' });
      fs.renameSync(tmp, file);
      return data;
    })().finally(() => inflight.delete(file));
    inflight.set(file, p);
  }
  return p;
}

/** The sheet's leading remote @imports: each with its source span and the sheet text wrapped in its conditions. */
function leadingImports(css: string): { url: string; at: number; end: number; wrap: (sheet: string) => string }[] {
  const out: { url: string; at: number; end: number; wrap: (sheet: string) => string }[] = [];
  let i = 0;
  for (;;) {
    const ws = /^(?:\s|\/\*[^]*?\*\/)*/.exec(css.slice(i))![0].length;
    i += ws;
    const rest = css.slice(i);
    if (/^@charset\s+"[^"]*"\s*;/i.test(rest)) { i += /^@charset\s+"[^"]*"\s*;/i.exec(rest)![0].length; continue; }
    const m = IMPORT.exec(rest);
    if (!m) return out;
    const url = m[2] ?? m[4], cond = m[5].trim();
    if (isRemote(url)) {
      // `layer` / `layer(name)`, then `supports(…)`, then a media query list (CSS Cascade 5 §6.1)
      const layer = /^layer(?:\(\s*([^)]*?)\s*\))?(?=\s|$)/i.exec(cond);
      const afterLayer = layer ? cond.slice(layer[0].length).trim() : cond;
      const supports = /^supports\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/i.exec(afterLayer);
      const media = (supports ? afterLayer.slice(supports[0].length) : afterLayer).trim();
      out.push({
        url, at: i, end: i + m[0].length,
        wrap: (sheet) => {
          let s = sheet;
          if (media) s = `@media ${media}{${s}}`;
          if (supports) s = `@supports ${/^\s*\(/.test(supports[1]) ? supports[1] : `(${supports[1]})`}{${s}}`;
          if (layer) s = `@layer${layer[1] ? ` ${layer[1]}` : ''} {${s}}`;
          return s;
        },
      });
    }
    i += m[0].length;
  }
}

/**
 * The inputs with every remote @import fetched (also the imported sheets' own, three deep) and put in as its own input
 * right before its importer (scope and chunks of the importer), the @import blanked out of the importer (same length:
 * warnings keep their columns). A sheet that cannot be fetched keeps its @import, and the converter warns about it.
 */
export async function resolveRemoteImports(inputs: CssInput[], cacheDir: string): Promise<{ inputs: CssInput[]; sheets: string[]; warnings: string[] }> {
  const sheets: string[] = [], warnings: string[] = [];
  const expand = async (input: CssInput, depth: number, seen: Set<string>): Promise<CssInput[]> => {
    const imports = leadingImports(input.css);
    if (!imports.length) return [input];
    const before: CssInput[] = [];
    let css = input.css;
    for (const imp of imports) {
      const url = new URL(imp.url).href;
      if (seen.has(url) || depth >= 3) continue;
      let text: string;
      try {
        text = (await fetchRemote(url, cacheDir)).toString('utf8');
      } catch (e) {
        warnings.push(`@import url(${url}): not fetched (${(e as Error).message}): its fonts and rules are left out (Chrome loads it at run time)`);
        continue;
      }
      if (!sheets.includes(url)) sheets.push(url);
      const { href: _h, css: _c, ...rest } = input;
      before.push(...await expand({ ...rest, href: url, css: imp.wrap(text) }, depth + 1, new Set([...seen, url])));
      css = css.slice(0, imp.at) + ' '.repeat(imp.end - imp.at) + css.slice(imp.end);
    }
    return [...before, { ...input, css }];
  };
  const out: CssInput[] = [];
  for (const input of inputs) out.push(...await expand(input, 0, new Set()));
  return { inputs: out, sheets, warnings };
}

/** One line for the build output: what the remote sheets brought in (fonts embedded, their size). */
export function remoteFontsNote(sheets: string[], fonts: { families: Set<string>; files: number; bytes: number }): string | null {
  if (!sheets.length) return null;
  const hosts = [...new Set(sheets.map((s) => new URL(s).host))].join(', ');
  return fonts.files
    ? `remote CSS (${hosts}): ${[...fonts.families].sort().join(', ')}: ${fonts.files} font files, ${(fonts.bytes / 1024).toFixed(0)} KB embedded`
    : `remote CSS (${hosts}): converted, no font files`;
}

/** WOFF2 / WOFF by their bytes (the URL of a font service's file need not say). */
export const fontFormat = (data: Buffer): 'woff2' | 'woff' | 'sfnt' =>
  data.subarray(0, 4).toString('latin1') === 'wOF2' ? 'woff2' : data.subarray(0, 4).toString('latin1') === 'wOFF' ? 'woff' : 'sfnt';

/** An @font-face file the app serves from public/ (`url(/fonts/GeistPixel-Square.woff2)`): its file name (bundle.ts
 *  copies it into a release bundle, dev's companion fetches it from next dev: styles.ts rewriteFontUrl). */
export const PUBLIC_FONT_URL = /^\/(?!_next\/)(?:[^/?#]+\/)*([^/?#]+\.(?:woff2?|[ot]tf))(?:\?[^#]*)?$/i;

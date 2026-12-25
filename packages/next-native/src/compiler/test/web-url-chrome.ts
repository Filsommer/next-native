// Records Chrome's results for the URL corpus (web-url-corpus.ts) in test-fixtures/web-url-chrome.json, the oracle
// web-url.test.ts holds the islands' URL shim (src/runtime/web/url.js) to: Chrome, not the Node that runs the tests
// (Node 24's ada follows spec changes Chrome has not shipped).
//   node --experimental-strip-types --no-warnings src/compiler/test/web-url-chrome.ts
// Headless Chrome (/Applications/Google Chrome.app, CHROME overrides) loads a file:// page that runs `evaluate` on its
// own URL; --dump-dom prints the results. On this project's Mac take the headless Chrome lock first.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as corpus from './web-url-corpus.ts';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = fileURLToPath(new URL('../test-fixtures/web-url-chrome.json', import.meta.url));
/** JSON in ASCII without <, > and &: safe in a <script> and in --dump-dom's serialized text */
const ascii = (v: unknown) => JSON.stringify(v).replace(/[^\x20-\x7e]|[<>&]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const { BASES, INPUTS, SETTERS, PARAM_INITS, COMPONENTS } = corpus;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-web-url-chrome-'));
try {
  fs.writeFileSync(path.join(dir, 'page.html'), `<!doctype html><meta charset="utf-8"><pre id="out"></pre><script>
const corpus = JSON.parse(${JSON.stringify(ascii({ BASES: BASES.map((b) => b ?? null), INPUTS, SETTERS, PARAM_INITS, COMPONENTS }))});
corpus.BASES = corpus.BASES.map((b) => b ?? undefined);
const evaluate = ${corpus.evaluate.toString()};
const ascii = ${ascii.toString()};
document.getElementById('out').textContent = ascii({ chrome: navigator.userAgent.match(/Chrome\\/([\\d.]+)/)[1], ...evaluate(URL, URLSearchParams, corpus) });
</script>`);
  const html = execFileSync(CHROME, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${path.join(dir, 'profile')}`,
    '--dump-dom', `file://${path.join(dir, 'page.html')}`], { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  const text = html.match(/<pre id="out">([^<]*)<\/pre>/)?.[1];
  if (!text) throw new Error(`no results in Chrome's DOM:\n${html.slice(0, 2000)}`);
  const results = JSON.parse(text);
  fs.writeFileSync(OUT, `${JSON.stringify(results, null, 1)}\n`);
  console.log(`Chrome ${results.chrome}: ${results.parses.length} parses, ${results.setters.length} setters, ${results.params.length} URLSearchParams inits -> ${path.relative(process.cwd(), OUT)}`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// The Chrome oracle of mutation-observer-lab.tsx.fixture (or `--lab unmount`: mutation-observer-unmount-lab.tsx.fixture,
// written as mutation-observer-unmount-chrome.json): the lab with React DOM (the repo's react-dom) in headless Chrome,
// its steps run as the JSC scenario runs them (test/jsc/mutation-observer.js), the log written beside this file as
// mutation-observer-chrome.json. Hold the shared headless-Chrome lock around it (one Chrome at a time on this Mac).
// Run: node packages/next-native/src/compiler/test/jsc/mutation-observer-chrome.mjs [--lab unmount] [chrome binary]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const lab = args[0] === '--lab' ? args.splice(0, 2)[1] : null;
const NAME = lab ? `mutation-observer-${lab}` : 'mutation-observer';
const CHROME = args[0] || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const STEPS = 8; // (both labs)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-mo-chrome-'));
fs.copyFileSync(path.join(HERE, `${NAME}-lab.tsx.fixture`), path.join(dir, 'lab.tsx'));
fs.writeFileSync(path.join(dir, 'entry.tsx'), `import { createRoot } from "react-dom/client";
import Lab from "./lab.tsx";
createRoot(document.getElementById("root")).render(<Lab />);
const wait = () => new Promise((r) => setTimeout(r, 50));
(async () => {
  await wait();
  for (let i = 0; i < ${STEPS}; i++) { globalThis.__moStep(i); await wait(); }
  const out = document.createElement("pre");
  out.id = "out";
  out.textContent = JSON.stringify(globalThis.__moLog);
  document.body.append(out);
})();
`);
const bundle = await rolldown({ input: path.join(dir, 'entry.tsx'), cwd: HERE, resolve: { modules: [path.resolve(HERE, '../../../../node_modules'), path.resolve(HERE, '../../../../../../node_modules')] },
  transform: { jsx: { runtime: 'automatic' }, define: { 'process.env.NODE_ENV': '"production"' } } });
await bundle.write({ file: path.join(dir, 'app.js'), format: 'iife' });
fs.writeFileSync(path.join(dir, 'index.html'), '<!DOCTYPE html><meta charset="utf-8"><div id="root"></div><script src="app.js"></script>');
const html = execFileSync(CHROME, ['--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(dir, 'profile')}`,
  '--virtual-time-budget=10000', '--dump-dom', 'file://' + path.join(dir, 'index.html')], { encoding: 'utf8', timeout: 60000 });
const m = /<pre id="out">([\s\S]*?)<\/pre>/.exec(html);
if (!m) throw new Error('no log in the page:\n' + html.slice(0, 2000));
const log = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
const version = execFileSync(CHROME, ['--version'], { encoding: 'utf8' }).trim();
const react = JSON.parse(fs.readFileSync(path.resolve(HERE, '../../../../../../node_modules/react-dom/package.json'), 'utf8')).version;
fs.writeFileSync(path.join(HERE, `${NAME}-chrome.json`), JSON.stringify({ chrome: version, reactDom: react, log }, null, 1) + '\n');
fs.rmSync(dir, { recursive: true, force: true });
console.log(version, log.length, 'lines');

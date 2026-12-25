#!/usr/bin/env node
// Chrome's pictures of the SVG cases, as `<img src="x.svg">` shows them (headless Chrome over CDP, no dependencies):
// each file in an <img> at its natural size, captured at `scale` device pixels per px with a transparent background.
//   node chrome.mjs <cases dir> <out dir> [scale] [port]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [casesDir, outDir, scaleArg = '2', portArg = '4061'] = process.argv.slice(2);
const scale = Number(scaleArg), port = Number(portArg);
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'svg-ref-'));
const chrome = spawn(process.env.NN_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'],
  { stdio: 'ignore' });
try {
  let targets = [];
  for (let i = 0; i < 50 && !targets.length; i++) {
    try { targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'); } catch { /* starting */ }
    if (!targets.length) await sleep(200);
  }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method) for (const l of listeners) l(m);
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const once = (method) => new Promise((r) => { const l = (m) => { if (m.method === method) { listeners.delete(l); r(m.params); } }; listeners.add(l); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: scale, mobile: false });
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  for (const name of fs.readdirSync(casesDir).filter((f) => f.endsWith('.svg')).sort()) {
    const html = path.join(outDir, '.page.html');
    fs.writeFileSync(html, `<!doctype html><html><body style="margin:0;background:transparent"><img id="i" src="${path.resolve(casesDir, name)}"></body></html>`);
    const loaded = once('Page.loadEventFired');
    await send('Page.navigate', { url: `file://${html}` });
    await loaded;
    await sleep(100);
    const r = await evaluate(`(() => { const b = document.getElementById('i').getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; })()`);
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: r[0], y: r[1], width: r[2], height: r[3], scale: 1 } });
    fs.writeFileSync(path.join(outDir, name.replace(/\.svg$/, '.png')), Buffer.from(shot.result.data, 'base64'));
  }
  ws.close();
} finally {
  chrome.kill('SIGTERM');
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true });
}

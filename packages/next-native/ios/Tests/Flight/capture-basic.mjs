// Captures the Flight payloads of capture-app/ (no cacheComponents) into a capture set laid out like captures/next-16.4:
//   build/  <page>.rsc and <page>.segments/ of `next build` (index, about, go, missing, post = posts/hello, spike) and
//           every page's client reference manifest (build/manifests)
//   start/  `next start` responses (RSC: 1, the `_rsc` hash a browser sends): every page, `nav_live_from_about` (a
//           navigation to /live with /about's router state) and `live_truncated` (/live read until its streamed
//           Suspense content is due, cut at the last row end); `h_<name>.txt` the status and response headers
//   dev/    the same pages from `next dev`, and `notfound_dev` (a route that does not exist)
// Usage: node capture-basic.mjs <capture-app dir> <start origin> <dev origin> <out dir>
// (the 16.4.3 sets, and the same app captured with 16.4.0 for the wire-format diff)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [projectArg, startOrigin, devOrigin, outArg] = process.argv.slice(2);
if (!outArg) throw new Error('usage: capture-basic.mjs <capture-app dir> <start origin> <dev origin> <out dir>');
const projectDir = path.resolve(projectArg);
const out = path.resolve(outArg);
const require = createRequire(path.join(projectDir, 'package.json'));
const { computeCacheBustingSearchParam } = require('next/dist/shared/lib/router/utils/cache-busting-search-param.js');
fs.rmSync(out, { recursive: true, force: true });

// ---- build output ----------------------------------------------------------------------------------------------
const app = path.join(projectDir, '.next/server/app');
const pages = { index: 'index', about: 'about', go: 'go', missing: 'missing', post: 'posts/hello', spike: 'spike' };
for (const [name, rel] of Object.entries(pages)) {
  for (const [from, to] of [[`${rel}.rsc`, `${name}.rsc`], [`${rel}.segments`, `${name}.segments`]]) {
    const src = path.join(app, from);
    if (!fs.existsSync(src)) { console.log(`build: no ${from}`); continue; }
    fs.cpSync(src, path.join(out, 'build', to), { recursive: true });
  }
}
const manifests = path.join(out, 'build/manifests');
fs.mkdirSync(manifests, { recursive: true });
for (const f of fs.readdirSync(app, { recursive: true })) {
  if (!String(f).endsWith('page_client-reference-manifest.js')) continue;
  fs.copyFileSync(path.join(app, f), path.join(manifests, String(f).replace(/\//g, '__').replace(/[[\]]/g, '_')));
}

// ---- live requests ---------------------------------------------------------------------------------------------
const routes = { index: '/', about: '/about', go: '/go', missing: '/missing', live: '/live', post: '/posts/hello', boom: '/boom',
  spike: '/spike' };
/** /about's FlightRouterState (Next 16.4's shape, server/app-render/types.js), as the router sends it leaving /about. */
const ABOUT_TREE = JSON.stringify(['', { children: ['about', { children: ['__PAGE__', {}] }] }]);

async function request(origin, set, name, route, extra = {}, { cutAfterMs } = {}) {
  const headers = { rsc: '1', ...extra };
  if (headers['next-router-state-tree']) headers['next-router-state-tree'] = encodeURIComponent(headers['next-router-state-tree']);
  const hash = await computeCacheBustingSearchParam(headers['next-router-prefetch'], headers['next-router-segment-prefetch'],
    headers['next-router-state-tree'], headers['next-url']);
  const url = new URL(route, origin);
  url.searchParams.set('_rsc', hash);
  const controller = new AbortController();
  const res = await fetch(url, { headers, redirect: 'manual', signal: controller.signal });
  let body;
  if (cutAfterMs === undefined) {
    body = Buffer.from(await res.arrayBuffer());
  } else {
    // read until the deadline, then drop the connection: what a client has when the stream breaks mid-way
    const parts = [];
    const reader = res.body.getReader();
    const deadline = setTimeout(() => controller.abort(), cutAfterMs);
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); }
    } catch { /* aborted */ }
    clearTimeout(deadline);
    body = Buffer.concat(parts);
    body = body.subarray(0, body.lastIndexOf(10) + 1);
  }
  fs.mkdirSync(path.join(out, set), { recursive: true });
  fs.writeFileSync(path.join(out, set, `${name}.rsc`), body);
  const lines = [`HTTP ${res.status}`, ...[...res.headers].filter(([k]) => k !== 'set-cookie').map(([k, v]) => `${k}: ${v}`).sort()];
  fs.writeFileSync(path.join(out, set, `h_${name}.txt`), lines.join('\n') + '\n');
  console.log(`${set}/${name}: ${res.status} ${body.length} B`);
}

for (const [name, route] of Object.entries(routes)) await request(startOrigin, 'start', name, route);
await request(startOrigin, 'start', 'nav_live_from_about', '/live', { 'next-router-state-tree': ABOUT_TREE, 'next-url': '/about' });
await request(startOrigin, 'start', 'live_truncated', '/live', {}, { cutAfterMs: 400 });
if (devOrigin && devOrigin !== '-') {
  for (const [name, route] of Object.entries(routes)) await request(devOrigin, 'dev', name, route);
  await request(devOrigin, 'dev', 'notfound_dev', '/no-such-page');
}

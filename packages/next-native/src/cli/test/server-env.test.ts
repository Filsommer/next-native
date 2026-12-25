// nda-host-leftovers: `next-native build` names the NEXT_PUBLIC_* values the binary embeds otherwise than the server's
// latest deployment (both manifests carry their hashes: compiler/ota.ts publicEnvHashes). MAIN: no hashes, no warning.
// hosting-matrix: the check's /_tree request carries Next's _rsc hash (a bare `?_rsc` 307-looped on a real server).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { publicEnvHashes } from '../../compiler/ota.ts';
import { serverEnvWarning } from '../server-env.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-server-env-'));
fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the embedded NEXT_PUBLIC_* values against the server\'s deployment manifest: differing names, or nothing', async () => {
  const embedded = publicEnvHashes({ 'process.env.NEXT_PUBLIC_API': '"http://localhost:4000"', 'process.env.NEXT_PUBLIC_SAME': '"x"',
    'process.env.NEXT_PUBLIC_LOCAL': '"1"', 'process.env.__NEXT_ROUTER_BASEPATH': '""', 'process.env.NEXT_DEPLOYMENT_ID': 'false' });
  assert.deepEqual(Object.keys(embedded), ['NEXT_PUBLIC_API', 'NEXT_PUBLIC_LOCAL', 'NEXT_PUBLIC_SAME'], 'Next\'s own defines are not the app\'s');
  let published: Record<string, unknown> = { publicEnv: publicEnvHashes({ 'process.env.NEXT_PUBLIC_API': '"https://api.example.com"', 'process.env.NEXT_PUBLIC_SAME': '"x"', 'process.env.NEXT_PUBLIC_SERVER': '"2"' }) };
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.headers.rsc ?? ''} ${req.url}`);
    if (req.url === '/_next/static/nn/dpl_2/ios.json') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(published));
    // Next 16.4.3's _rsc check: a hash other than its headers' gets a 307 to the right one (to itself when the URL already
    // had one: MAIN's bare `?_rsc` looped 20 times on a real server, hosting-matrix); _i_aeImnuN6u1u1r is what
    // `next start` answered for this /_tree prefetch
    const rsc = new URL(req.url!, 'http://x').searchParams.get('_rsc');
    if (req.headers.rsc === '1' && req.headers['next-router-segment-prefetch'] === '/_tree' && rsc !== '_i_aeImnuN6u1u1r') {
      return void res.writeHead(307, { location: '/?_rsc&_rsc=_i_aeImnuN6u1u1r' }).end();
    }
    if (req.headers.rsc === '1') return void res.writeHead(200, { 'content-type': 'text/x-component', 'x-nextjs-deployment-id': 'dpl_2' }).end('0:{"b":"build","f":[]}\n');
    res.writeHead(404).end();
  });
  // (ports the kernel picks: fixed ones collide with other trees' test runs on the shared Mac)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;
  const closed = http.createServer();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  const closedPort = (closed.address() as import('node:net').AddressInfo).port;
  await new Promise((r) => closed.close(r));
  try {
    const o = { projectDir: dir, serverUrl: `http://127.0.0.1:${port}`, initialRoute: '/', platform: 'ios' as const, embedded };
    const w = await serverEnvWarning(o);
    assert.ok(w, 'a warning');
    assert.match(w, /deployment dpl_2 for NEXT_PUBLIC_API, NEXT_PUBLIC_LOCAL \(only here\), NEXT_PUBLIC_SERVER \(only on the server\):/);
    assert.ok(!w.includes('NEXT_PUBLIC_SAME'));
    assert.deepEqual(asked.slice(0, 2), ['1 /?_rsc=_i_aeImnuN6u1u1r', ' /_next/static/nn/dpl_2/ios.json']);
    published = { publicEnv: embedded };
    assert.equal(await serverEnvWarning(o), null, 'the same values: nothing');
    published = {};
    assert.equal(await serverEnvWarning(o), null, 'a deployment published before the hashes: nothing');
    assert.equal(await serverEnvWarning({ ...o, serverUrl: `http://127.0.0.1:${closedPort}` }), null, 'no server: nothing');
  } finally {
    server.close();
  }
});

// device-run-friction: the user's phone app came from a newer build than the `next start` the phone kit had reused
// (it keeps serving the build it started with): the app showed "could not adopt". The build names both ids.
test('a server running another deployment than the binary: named with both ids; the same one or no server: nothing', async () => {
  let running = 'JRIyxx';
  const server = http.createServer((req, res) => {
    if (req.headers.rsc === '1') return void res.writeHead(200, { 'content-type': 'text/x-component' }).end(`0:{"b":"${running}","f":[]}\n`);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;
  try {
    const o = { projectDir: dir, serverUrl: `http://127.0.0.1:${port}`, initialRoute: '/', platform: 'ios' as const, embedded: undefined, deployment: 'Q7bnew' };
    const w = await serverEnvWarning(o);
    assert.ok(w?.startsWith(`the server at http://127.0.0.1:${port} runs deployment JRIyxx, this build Q7bnew: a next start keeps serving the build it started with, so restart it after next build`), w ?? 'null');
    assert.equal(await serverEnvWarning({ ...o, embedded: {} }), w, 'with env hashes and an unpublished deployment: the same warning');
    running = 'development';
    assert.match((await serverEnvWarning(o)) ?? '', /runs next dev: a release build renders only a production deployment/);
    running = 'Q7bnew';
    assert.equal(await serverEnvWarning(o), null, 'the same deployment: nothing');
  } finally {
    server.close();
  }
});

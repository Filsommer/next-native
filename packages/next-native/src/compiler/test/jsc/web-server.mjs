// HTTP server for the fetch scenarios (web.js, web-demo.js), run as a child process: the JSC harness blocks the test
// process while it runs. Prints `PORT <n>` once listening on 127.0.0.1 (an OS-assigned port).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { handleUpgrade } from './realtime-server.mjs';

const pageHits = {}; // /page-hit's requests by `k`
const bigSent = {}; // /big's bytes handed to the socket so far, by `id`
const routes = {
  '/echo': (req, res, body) => json(res, { method: req.method, url: req.url, headers: req.headers, body: body.toString('utf8'), bytes: body.length }),
  '/slow-upload': (req, res, body) => json(res, { bytes: body.length }),
  '/json': (req, res) => json(res, { a: 1, s: 'é' }),
  // The local fixture holds the initial request with a 403 and echoes the lab cookie and header on replay.
  '/dd-login': (req, res) => {
    const cookie = /(?:^|;\s*)datadome=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? null, header = req.headers['x-datadome-clientid'] ?? null;
    if (!(cookie ?? '').startsWith('solved') && !(header ?? '').startsWith('solved')) {
      return send(res, 403, { 'content-type': 'application/json', 'x-dd-b': '1' }, JSON.stringify({ url: 'https://geo.captcha-delivery.com/captcha/?initialCid=lab&cid=lab&t=fe&s=1' }));
    }
    json(res, { ok: true, cookie, header });
  },
  // edge-datadome-native-fetch: a session header refreshed on the response, as DataDome's x-set-cookie
  '/session-echo': (req, res) => send(res, 200, { 'content-type': 'application/json', 'x-set-session': 'renewed' }, JSON.stringify({ method: req.method, url: req.url, headers: req.headers })),
  // edge-datadome-native-fetch fix (page-fetch-rewrite.js): requests per `k` (`/page-hits?k=` reads them); with `flaky`
  // the first one is answered 401 (a wrapper's retry)
  '/page-hit': (req, res, body, url) => {
    const k = url.searchParams.get('k');
    pageHits[k] = (pageHits[k] ?? 0) + 1;
    send(res, url.searchParams.has('flaky') && pageHits[k] === 1 ? 401 : 200, { 'content-type': 'application/json', 'x-set-session': 'renewed' },
      JSON.stringify({ method: req.method, url: req.url, headers: req.headers, bytes: body.length }));
  },
  '/page-hits': (req, res, body, url) => json(res, { n: pageHits[url.searchParams.get('k')] ?? 0 }),
  '/text': (req, res) => send(res, 200, { 'content-type': 'text/plain; charset=utf-8' }, 'héllo wörld'),
  '/bytes': (req, res) => send(res, 200, { 'content-type': 'application/octet-stream' }, Buffer.from(Array.from({ length: 256 }, (_, i) => i))),
  '/stream': async (req, res) => {
    // without nosniff, CFNetwork holds text/plain bodies back (up to 512 bytes) to sniff their type
    res.writeHead(200, { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' });
    for (const chunk of ['chunk1', 'chunk2', 'chunk3']) {
      res.write(chunk);
      await new Promise((r) => setTimeout(r, 60));
    }
    res.end();
  },
  // '/stream' without nosniff: CFNetwork held such a text/plain body back to sniff it (web-host-edges.js)
  '/stream-plain': async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    for (const chunk of ['token1 ', 'token2 ', 'token3 ', 'token4']) {
      res.write(chunk);
      await new Promise((r) => setTimeout(r, 150));
    }
    res.end();
  },
  '/slow': async (req, res, body, url) => {
    await new Promise((r) => setTimeout(r, Number(url.searchParams.get('ms') ?? 500)));
    json(res, { slow: true });
  },
  '/redirect': (req, res) => send(res, 302, { location: '/json' }, ''),
  // a redirect to `to` (another origin: http://localhost:<port>, the same server under another host; redirect-credentials.js)
  '/redirect-to': (req, res, body, url) => send(res, 302, { location: url.searchParams.get('to') }, ''),
  '/set-cookie-x': (req, res, body, url) => send(res, 200, { 'set-cookie': `${url.searchParams.get('name') ?? 'nn-x'}=1; Path=/` }, 'ok'),
  '/set-cookie': (req, res) => send(res, 200, { 'set-cookie': ['nn-a=1; Path=/', 'nn-b=2; Path=/'] }, 'ok'),
  '/cookie': (req, res) => json(res, { cookie: req.headers.cookie ?? null }),
  // a nameless cookie (RFC 6265 §5.2: no '=' -> name "", value "nn-bare"; Chrome reads it as "nn-bare") and a Secure one
  // (kept from http://127.0.0.1 as Chrome keeps a potentially trustworthy origin's): web-host-edges.js
  '/set-nameless': (req, res) => send(res, 200, { 'set-cookie': 'nn-bare; Path=/' }, 'ok'),
  '/set-secure': (req, res) => send(res, 200, { 'set-cookie': ['nn-sec=1; Path=/; Secure', 'nn-plain=1; Path=/'] }, 'ok'),
  '/status/404': (req, res) => send(res, 404, { 'content-type': 'text/plain' }, 'missing'),
  // a 3 × 2 PNG (window.Image)
  '/image.png': (req, res) => send(res, 200, { 'content-type': 'image/png' }, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AAQQxwFgBB0gX7h/C5SAAAAABJRU5ErkJggg==', 'base64')),
  // what app/api/time/route.ts answers
  '/api/time': async (req, res, body, url) => {
    await new Promise((r) => setTimeout(r, Number(url.searchParams.get('delay') ?? 0)));
    const visits = Number(/nn-visits=(\d+)/.exec(req.headers.cookie ?? '')?.[1] ?? 0) + 1;
    const now = new Date();
    send(res, 200, { 'content-type': 'application/json', 'set-cookie': `nn-visits=${visits}; Path=/; SameSite=Lax` },
      JSON.stringify({ now: now.toISOString(), epoch: now.getTime(), visits, runtime: 'test' }));
  },
};

// Server-sent events (realtime.js): /sse?k=<key> counts its connections per key. The first sends a BOM, retry 100, a
// comment, events with ids over LF, CRLF and CR line ends, a named event and an incomplete event, then ends; the second
// (Last-Event-ID 3) one event without an id, then ends; the third gets 204 (no reconnect).
const sseConnections = new Map();
const sse = (res, extra = {}) => res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', ...extra });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
Object.assign(routes, {
  // a JSC scenario in a browser: each step 1.2 s after the last
  '/scenario.html': (req, res, body, url) => send(res, 200, { 'content-type': 'text/html; charset=utf-8' }, `<!doctype html><script>
var results = { pass: [], fail: [] }, nn = { check: function (ok, what) { (ok ? results.pass : results.fail).push(what); } };
</script><script src="/scenario-file?f=${encodeURIComponent(url.searchParams.get('f'))}"></script><script>
(async function () { for (const step of __scenario) { results.step = step.name; try { step.run(); } catch (e) { results.fail.push(step.name + ' threw ' + e); } await new Promise((r) => setTimeout(r, 1200)); } results.done = true; })();
</script>`),
  '/scenario-file': (req, res, body, url) => send(res, 200, { 'content-type': 'text/javascript; charset=utf-8' }, fs.readFileSync(new URL('./' + path.basename(url.searchParams.get('f')), import.meta.url))),
  '/sse': async (req, res, body, url) => {
    const k = url.searchParams.get('k') ?? '';
    const n = (sseConnections.get(k) ?? 0) + 1;
    sseConnections.set(k, n);
    if (n === 1) {
      sse(res);
      res.write(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('retry: 100\n\n: a comment\ndata: one\nid: 1\n\n')]));
      await wait(30);
      res.write('event: tick\r\ndata: two\r\ndata:lines\r\nid: 2\r\n\r\n');
      await wait(30);
      res.write('data: three\rid: 3\r\rdata\n\ndata: incomplete');
      res.end();
    } else if (n === 2) {
      sse(res);
      res.write(`data: resumed after ${req.headers['last-event-id']}\n\n`);
      res.end();
    } else send(res, 204, {}, '');
  },
  // chunk boundaries inside a CRLF and inside a UTF-8 sequence; a quiet gap longer than nothing (realtime.js waits)
  '/sse-split': async (req, res) => {
    sse(res);
    const parts = [Buffer.from('data: a\r'), Buffer.from('\ndata: \xc3', 'latin1'), Buffer.from('\xa9\n', 'latin1'), Buffer.from('\nevent: x\ndata: b\n\n')];
    for (const p of parts) { res.write(p); await wait(40); }
    res.end();
  },
  // `mb` MiB of bytes (i % 251), written as the socket takes them (a client that stops reading stops it); /big-sent?id=
  // tells how far it got (fetch-backpressure.js)
  '/big': async (req, res, body, url) => {
    const total = Number(url.searchParams.get('mb') ?? 1) * 1048576, id = url.searchParams.get('id');
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(total) });
    for (let at = 0; at < total;) {
      const b = Buffer.allocUnsafe(Math.min(65536, total - at));
      for (let i = 0; i < b.length; i++) b[i] = (at + i) % 251;
      at += b.length;
      if (id) bigSent[id] = at;
      if (!res.write(b)) await new Promise((r) => res.once('drain', r));
    }
    res.end();
  },
  '/big-sent': (req, res, body, url) => json(res, { sent: bigSent[url.searchParams.get('id')] ?? 0 }),
  '/sse-type': (req, res) => send(res, 200, { 'content-type': 'text/plain' }, 'data: x\n\n'),
  '/sse-404': (req, res) => send(res, 404, { 'content-type': 'text/event-stream' }, 'data: x\n\n'),
  '/sse-headers': (req, res) => { sse(res); res.end(`data: ${JSON.stringify({ accept: req.headers.accept, cookie: req.headers.cookie ?? null, lastEventId: req.headers['last-event-id'] ?? null })}\n\n`); },
  // an idle gap longer than URLSession's and HttpURLConnection's default idle timeout would be (NN_SSE_IDLE ms)
  '/sse-idle': async (req, res, body, url) => { sse(res); res.write(': open\n\n'); await wait(Number(url.searchParams.get('ms') ?? 0)); res.end('data: late\n\n'); },
  // a chunked event stream whose connection drops mid-body (ai-sdk-chat-video: a streamed AI reply cut off): one event,
  // then the socket closes without the terminating chunk
  '/sse-cut': async (req, res, body, url) => {
    sse(res); res.write('data: one\n\n'); await wait(200);
    if (url.searchParams.has('reset')) res.socket.resetAndDestroy(); else res.socket.destroy();
  },
});

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}
const json = (res, value) => send(res, 200, { 'content-type': 'application/json' }, JSON.stringify(value));

const server = http.createServer((req, res) => {
  const chunks = [];
  // /slow-upload reads the body as a slow uplink sends it: 20 ms per chunk (the client's upload progress spreads out)
  const slow = req.url.startsWith('/slow-upload');
  req.on('data', (c) => { chunks.push(c); if (slow) { req.pause(); setTimeout(() => req.resume(), 20); } });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const route = routes[url.pathname];
    if (route) route(req, res, Buffer.concat(chunks), url);
    else send(res, 404, {}, 'no route');
  });
});
server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head));
server.listen(0, '127.0.0.1', () => console.log(`PORT ${server.address().port}`));

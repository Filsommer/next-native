// A WebSocket test server (RFC 6455, no dependency) for the WebSocket scenarios (realtime.js in the JSC harness, the
// demo's /realtime page on devices and in Chrome:). Imported by web-server.mjs, or run
// alone: `node realtime-server.mjs <port> [log dir]` (the page's final log arrives as a "log:<json>" message and is
// written to <log dir>/<run>.json).
//
// Paths: /reject answers 404; /bad-accept a wrong Sec-WebSocket-Accept; anything else upgrades, choosing the first
// offered subprotocol. Text messages are commands, else echoed: cookie, origin, ping (the server pings, then answers
// "pong:<payload>"), close:<code>:<reason> (a server-initiated close), close-nocode, drop (the TCP connection is
// destroyed), invalid-utf8, fragmented (a text message in three frames with a ping between), binary:<n> (n bytes
// 0, 1, 2…), bad-frame (a frame with a reserved bit), big:<n> (a text message of n "x"), log:<json>, last-then-close /
// last-then-drop (a "last" message, then at once a close frame 1000 / the TCP connection destroyed), close-bad-reason (a
// close frame whose reason is not UTF-8). Binary messages are echoed. A client's close frame is echoed (its code and
// reason), then the server ends the connection.
//
// Held connections (alone only: the Android reload check): a WebSocket to /hold?id=<x>
// and an EventSource on GET /sse-hold?id=<x> (any origin) stay open; "<time> ws|sse <x> open|closed" lines go to
// <log dir>/hold.log.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function handleUpgrade(req, socket, head, { logDir } = {}) {
  const url = new URL(req.url, 'http://localhost');
  const key = req.headers['sec-websocket-key'];
  socket.on('error', () => {});
  if (!key || url.pathname.endsWith('/reject')) {
    socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    return;
  }
  const accept = url.pathname.endsWith('/bad-accept') ? 'bm90IHRoZSBrZXk=' : crypto.createHash('sha1').update(key + GUID).digest('base64');
  const protocol = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)[0];
  let response = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n`;
  if (protocol) response += `Sec-WebSocket-Protocol: ${protocol}\r\n`;
  if (url.searchParams.has('set-cookie')) response += `Set-Cookie: nn-ws=${url.searchParams.get('set-cookie')}; Path=/\r\n`;
  socket.write(response + '\r\n');
  if (url.pathname === '/hold') held(logDir, 'ws', url, socket);
  const conn = new Connection(socket, req, logDir);
  if (head?.length) conn.feed(head);
}

class Connection {
  buffer = Buffer.alloc(0);
  fragments = [];
  fragmentOp = 0;
  closeSent = false;
  pinged = false;

  constructor(socket, req, logDir) {
    this.socket = socket;
    this.req = req;
    this.logDir = logDir;
    socket.setNoDelay(true);
    socket.on('data', (d) => this.feed(d));
  }

  feed(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    while (this.frame());
  }

  frame() {
    const b = this.buffer;
    if (b.length < 2) return false;
    const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
    let length = b[1] & 0x7f, at = 2;
    if (length === 126) { if (b.length < 4) return false; length = b.readUInt16BE(2); at = 4; }
    else if (length === 127) { if (b.length < 10) return false; length = Number(b.readBigUInt64BE(2)); at = 10; }
    const maskAt = at;
    if (masked) at += 4;
    if (b.length < at + length) return false;
    const payload = Buffer.from(b.subarray(at, at + length));
    if (masked) for (let i = 0; i < length; i++) payload[i] ^= b[maskAt + (i & 3)];
    this.buffer = b.subarray(at + length);
    if (!masked) { this.close(1002, 'unmasked'); return false; }
    this.onFrame(fin, op, payload);
    return true;
  }

  send(op, payload, fin = true, rsv = 0) {
    payload = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    const n = payload.length;
    const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
    head[0] = (fin ? 0x80 : 0) | rsv | op;
    if (n < 126) head[1] = n;
    else if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); }
    else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    if (!this.socket.destroyed) this.socket.write(Buffer.concat([head, payload]));
  }

  close(code, reason = '') {
    if (this.closeSent) return;
    this.closeSent = true;
    const r = Buffer.from(reason);
    const p = Buffer.alloc(2 + r.length);
    p.writeUInt16BE(code, 0);
    r.copy(p, 2);
    this.send(8, p);
  }

  onFrame(fin, op, payload) {
    if (process.env.NN_WS_DEBUG) console.error('frame', fin, op, payload.length < 40 ? payload : payload.length);
    if (op === 8) { // close: echo it, then end the TCP connection (the server closes first, RFC 6455 §7.1.1)
      if (!this.closeSent) { this.closeSent = true; this.send(8, payload); }
      this.socket.end();
      return;
    }
    if (op === 9) return this.send(10, payload);
    if (op === 10) {
      // The ping between fragments has its own pong, which can arrive after the explicit ping request.
      if (this.pinged && payload.toString() === 'p1') { this.pinged = false; this.send(1, 'pong:' + payload.toString()); }
      return;
    }
    if (op === 0) {
      this.fragments.push(payload);
      if (!fin) return;
      payload = Buffer.concat(this.fragments);
      op = this.fragmentOp;
      this.fragments = [];
    } else if (!fin) { this.fragmentOp = op; this.fragments = [payload]; return; }
    this.message(op, payload);
  }

  message(op, payload) {
    if (op === 2) return this.send(2, payload);
    const text = payload.toString('utf8');
    let m;
    if (text === 'cookie') this.send(1, 'cookie:' + (this.req.headers.cookie ?? ''));
    else if (text === 'origin') this.send(1, 'origin:' + (this.req.headers.origin ?? ''));
    else if (text === 'ping') { this.pinged = true; this.send(9, 'p1'); }
    else if ((m = /^close:(\d+):(.*)$/s.exec(text))) this.close(Number(m[1]), m[2]);
    else if (text === 'close-nocode') { this.closeSent = true; this.send(8, Buffer.alloc(0)); }
    else if (text === 'drop') this.socket.destroy();
    else if (text === 'invalid-utf8') this.send(1, Buffer.from([0x68, 0xff, 0x69]));
    else if (text === 'fragmented') { this.send(1, 'frag', false); this.send(9, 'x'); this.send(0, 'men', false); this.send(0, 'ted', true); }
    else if ((m = /^binary:(\d+)$/.exec(text))) this.send(2, Buffer.from(Array.from({ length: Number(m[1]) }, (_, i) => i & 255)));
    else if (text === 'bad-frame') this.send(1, 'rsv', true, 0x40);
    else if (text === 'last-then-close') { this.send(1, 'last'); this.close(1000); }
    else if (text === 'last-then-drop') { this.send(1, 'last'); this.socket.destroy(); }
    else if (text === 'close-bad-reason') { this.closeSent = true; this.send(8, Buffer.from([0x03, 0xe8, 0xff])); }
    else if ((m = /^big:(\d+)$/.exec(text))) this.send(1, 'x'.repeat(Number(m[1])));
    else if (text.startsWith('log:') && this.logDir) {
      const log = JSON.parse(text.slice(4));
      fs.mkdirSync(this.logDir, { recursive: true });
      fs.writeFileSync(path.join(this.logDir, `${String(log.run).replace(/[^\w.-]/g, '_')}.json`), JSON.stringify(log, null, 1));
      this.send(1, 'logged');
    } else this.send(1, payload);
  }
}

/** A held connection's open and close, logged to <log dir>/hold.log. */
function held(logDir, kind, url, stream) {
  const line = (what) => logDir && fs.appendFileSync(path.join(logDir, 'hold.log'), `${new Date().toISOString()} ${kind} ${url.searchParams.get('id')} ${what}\n`);
  line('open');
  let closed = false; // an upgraded socket stays half-open after the client's FIN (the http server's allowHalfOpen)
  for (const e of ['end', 'close']) stream.on(e, () => { if (!closed) { closed = true; line('closed'); } });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 0), logDir = process.argv[3];
  if (logDir) fs.mkdirSync(logDir, { recursive: true });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/sse-hold') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' });
      res.write('data: held\n\n');
      return held(logDir, 'sse', url, res);
    }
    res.writeHead(426, { 'content-type': 'text/plain' }); res.end('WebSocket only');
  });
  server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head, { logDir }));
  server.listen(port, () => console.log(`PORT ${server.address().port}`));
}

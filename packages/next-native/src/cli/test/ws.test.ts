import assert from 'node:assert/strict';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { acceptUpgrade, frame, parseFrame, type WebSocketConnection } from '../dev/ws.ts';

function masked(opcode: number, payload: Buffer, fin = true): Buffer {
  const f = frame(opcode, Buffer.from(payload));
  const headerLen = f.length - payload.length;
  const header = Buffer.from(f.subarray(0, headerLen));
  header[0] = (fin ? 0x80 : 0) | opcode;
  header[1] |= 0x80;
  const mask = Buffer.from([1, 2, 3, 4]);
  const body = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]));
  return Buffer.concat([header, mask, body]);
}

test('frame/parseFrame round-trip for all three length encodings', () => {
  for (const size of [0, 125, 126, 65535, 65536, 200_000]) {
    const payload = Buffer.alloc(size, 7);
    const f = parseFrame(frame(0x1, payload))!;
    assert.equal(f.size, frame(0x1, payload).length);
    assert.equal(f.opcode, 1);
    assert.ok(f.fin);
    assert.deepEqual(f.payload, payload);
    assert.deepEqual(parseFrame(masked(0x2, payload))!.payload, payload, `masked ${size}`);
  }
});

test('parseFrame waits for complete frames', () => {
  const f = masked(0x1, Buffer.from('hello world'));
  for (let i = 0; i < f.length; i++) assert.equal(parseFrame(f.subarray(0, i)), null);
  assert.equal(parseFrame(f)!.payload.toString(), 'hello world');
});

test('handshake and echo with a real client (Node WebSocket)', async () => {
  const server = http.createServer();
  const received: string[] = [];
  let conn: WebSocketConnection | null = null;
  server.on('upgrade', (req, socket, head) => {
    conn = acceptUpgrade(req, socket, head);
    conn!.on('message', (m) => {
      received.push(m);
      conn!.send({ echo: m });
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as AddressInfo).port;

  const ws = new WebSocket(`ws://localhost:${port}/__nn/ws`);
  const replies: string[] = [];
  ws.onmessage = (e) => replies.push(e.data as string);
  await new Promise((r) => (ws.onopen = r));
  const big = 'x'.repeat(100_000);
  ws.send('hi');
  ws.send(big);
  while (replies.length < 2) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(received, ['hi', big]);
  assert.equal(JSON.parse(replies[1]).echo.length, big.length);

  const closed = new Promise((r) => conn!.once('close', () => r(undefined)));
  ws.close();
  await closed;
  assert.equal(conn!.open, false);
  server.close();
});

test('fragmented message, ping and FIN over a raw socket', async () => {
  const server = http.createServer();
  const messages: string[] = [];
  let conn: WebSocketConnection | null = null;
  server.on('upgrade', (req, socket, head) => (conn = acceptUpgrade(req, socket, head)!).on('message', (m) => messages.push(m)));
  await new Promise<void>((r) => server.listen(0, r));
  const socket = net.connect((server.address() as AddressInfo).port);
  const chunks: Buffer[] = [];
  socket.on('data', (d) => chunks.push(d));
  socket.write('GET /__nn/ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  while (!Buffer.concat(chunks).includes('\r\n\r\n')) await new Promise((r) => setTimeout(r, 5));
  // RFC 6455 §1.3 sample key → accept value
  assert.match(Buffer.concat(chunks).toString(), /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
  chunks.length = 0;
  socket.write(Buffer.concat([masked(0x1, Buffer.from('ab'), false), masked(0x0, Buffer.from('cd'))]));
  socket.write(masked(0x9, Buffer.from('p')));
  while (!chunks.length || messages.length < 1) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(messages, ['abcd']);
  const pong = parseFrame(Buffer.concat(chunks))!;
  assert.equal(pong.opcode, 0xa);
  assert.equal(pong.payload.toString(), 'p');
  // A peer that just goes away (FIN, no close frame) must still count as disconnected.
  const closed = new Promise((r) => conn!.once('close', () => r(undefined)));
  socket.end();
  await closed;
  server.close();
});

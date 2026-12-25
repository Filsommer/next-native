import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { download } from '../../../android/scripts/download.mjs';

/** A server that answers with `answers` in turn (0: drops the connection). */
async function serve(answers: number[]): Promise<{ url: string; hits: () => number; close: () => void }> {
  let hits = 0;
  const server = http.createServer((req, res) => {
    const status = answers[Math.min(hits++, answers.length - 1)]!;
    if (status === 0) { req.socket.destroy(); return; }
    res.writeHead(status).end(status === 200 ? 'ok' : 'no');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/a`, hits: () => hits, close: () => server.close() };
}

test('download: a 503, a 429 and a dropped connection are tried again', async () => {
  for (const first of [503, 429, 0]) {
    const s = await serve([first, 200]);
    try {
      assert.equal(String(await download(s.url, { waitMs: 1 })), 'ok');
      assert.equal(s.hits(), 2);
    } finally { s.close(); }
  }
});

test('download: a 404 fails at once, a lasting 503 after three tries', async () => {
  for (const [status, tries] of [[404, 1], [503, 3]] as const) {
    const s = await serve([status]);
    try {
      await assert.rejects(download(s.url, { waitMs: 1 }), new RegExp(`HTTP ${status}`));
      assert.equal(s.hits(), tries);
    } finally { s.close(); }
  }
});

// A local HTTP/2 (h2c) stand-in for APNs: POST /3/device/<token>, answers as Apple documents ("Handling notification
// responses from APNs"), checks the provider token's ES256 signature with the key's public half, records every request
// and counts connections. Per-token behaviour: `script[token]` = a list of answers used in turn (the last one repeats).
import http2 from 'node:http2';
import { verifyProviderToken } from '../src/server/jwt.js';

export async function startMockApns({ key, teamId, keyId, script = {}, delayMs = {} } = {}) {
  const requests = [];
  const tokensSeen = new Set();
  let connections = 0;
  const server = http2.createServer();
  const sessions = new Set();
  server.on('session', (s) => { connections++; sessions.add(s); s.on('close', () => sessions.delete(s)); });
  server.on('stream', (stream, headers) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', async () => {
      const path = headers[':path'];
      const token = path.split('/').pop();
      const body = Buffer.concat(chunks).toString('utf8');
      const auth = String(headers.authorization ?? '').replace(/^bearer /, '');
      const entry = { path, token, headers, body, auth, at: Date.now() };
      requests.push(entry);
      const answer = (status, reason, extra = {}) => {
        if (stream.destroyed) return;
        stream.respond({ ':status': status, 'apns-id': `id-${requests.length}` });
        stream.end(status === 200 ? '' : JSON.stringify({ reason, ...extra }));
      };
      if (delayMs[token]) await new Promise((r) => setTimeout(r, delayMs[token]));
      try {
        const { header, claims } = verifyProviderToken(auth, key);
        if (header.kid !== keyId || claims.iss !== teamId) return answer(403, 'InvalidProviderToken');
        entry.iat = claims.iat;
        tokensSeen.add(auth);
      } catch {
        return answer(403, 'InvalidProviderToken');
      }
      if (!headers['apns-topic']) return answer(400, 'MissingTopic');
      const list = script[token];
      const next = list ? (list.length > 1 ? list.shift() : list[0]) : [200];
      if (next === 'hang') return; // never answers
      const [status, reason, extra] = next;
      answer(status, reason, extra);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin, requests, tokensSeen,
    get connections() { return connections; },
    /** Drops every open connection (a restarted / paused-away server). */
    dropAll() { for (const s of sessions) s.destroy(); },
    close: () => new Promise((r) => { for (const s of sessions) s.destroy(); server.close(r); }),
  };
}

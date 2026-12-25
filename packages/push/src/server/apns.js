// APNs over node:http2 (Apple: "Sending notification requests to APNs"): one session per environment, reused across
// sends ("Reuse a connection as long as possible"), a PING before reusing a session that sat idle (a paused serverless
// instance's socket may be dead: undici #6073 keeps writing to such a session), a timeout per request.
import http2 from 'node:http2';

export const APNS_ORIGINS = { sandbox: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' };

export class ApnsSession {
  /** @param {{ origin: string, timeoutMs?: number, pingIdleMs?: number, now?: () => number }} options */
  constructor({ origin, timeoutMs = 10_000, pingIdleMs = 60_000, now = Date.now }) {
    this.origin = origin;
    this.timeoutMs = timeoutMs;
    this.pingIdleMs = pingIdleMs;
    this.now = now;
    this.session = null;
    this.lastUsed = 0;
    this.connects = 0;
  }

  open() {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    const session = http2.connect(this.origin);
    this.connects++;
    const drop = () => { if (this.session === session) this.session = null; };
    session.on('error', drop);
    session.on('goaway', drop); // APNs closes a connection with GOAWAY (e.g. too many errors): the next send reconnects
    session.on('close', drop);
    session.unref(); // an idle session does not keep a script / serverless instance alive
    this.session = session;
    this.lastUsed = this.now();
    return session;
  }

  /** A live session: an idle one answers a PING first, else it is replaced. */
  async ready() {
    const fresh = !this.session;
    const session = this.open();
    if (fresh || this.now() - this.lastUsed < this.pingIdleMs) return session;
    const alive = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), Math.min(this.timeoutMs, 3000));
      try {
        session.ping((err) => { clearTimeout(timer); resolve(!err); });
      } catch { clearTimeout(timer); resolve(false); }
    });
    if (alive) return session;
    session.destroy();
    this.session = null;
    return this.open();
  }

  /** POST `path`; resolves { status, headers, body } or rejects (network, a lost connection: `code` ECONNRESET,
   *  timeout: `code` ETIMEDOUT). */
  async request(path, headers, body) {
    const session = await this.ready();
    // the request's timer keeps the process alive while it runs (the session itself is unref'd)
    return new Promise((resolve, reject) => {
        const stream = session.request({ ':method': 'POST', ':path': path, 'content-type': 'application/json', ...headers });
        const chunks = [];
        let response = {};
        const timer = setTimeout(() => {
          const e = new Error(`push: APNs did not answer within ${this.timeoutMs} ms`);
          e.code = 'ETIMEDOUT';
          stream.close(http2.constants.NGHTTP2_CANCEL);
          // a session that does not answer is not reused (the dead-socket case)
          session.destroy();
          reject(e);
        }, this.timeoutMs);
        stream.on('response', (h) => { response = h; });
        stream.on('data', (c) => chunks.push(c));
        // a stream that ends or closes without response headers (the connection dropped, a GOAWAY past it, another
        // request's timeout destroyed the session) is a network error: rejected, so the send retries on a new connection
        const lost = () => {
          clearTimeout(timer);
          const e = new Error('push: the connection to APNs went away before an answer');
          e.code = 'ECONNRESET';
          reject(e);
        };
        stream.on('end', () => {
          if (response[':status'] == null) return lost();
          clearTimeout(timer);
          this.lastUsed = this.now();
          resolve({ status: Number(response[':status']), headers: response, body: Buffer.concat(chunks).toString('utf8') });
        });
        stream.on('close', () => { if (response[':status'] == null) lost(); });
        stream.on('error', (e) => { clearTimeout(timer); reject(e); });
        stream.end(body);
    });
  }

  close() {
    this.session?.close();
    this.session = null;
  }
}

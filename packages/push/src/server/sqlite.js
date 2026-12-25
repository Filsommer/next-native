// sqliteStore(path): a PushStore in a SQLite file through Node's built-in node:sqlite (no dependency), for a server whose
// disk stays: `next start` on your machine, a VPS, a container with a volume. node:sqlite is loaded only when it is
// called, and the file (with its table) is opened at the first read or write.
import fs from 'node:fs';
import path from 'node:path';

// hosts whose functions keep no file (per-instance /tmp, an in-memory fs): a file there loses subscriptions silently.
// Checked at build too (route modules are evaluated there). Sources, 2026-11-20:
const EPHEMERAL = [
  ['Vercel functions', (e) => e.VERCEL && e.VERCEL_ENV !== 'development'], // build + runtime; `vercel dev`: development
  ['Netlify Functions', (e) => (e.NETLIFY || (e.SITE_ID && e.AWS_LAMBDA_FUNCTION_NAME)) && !e.NETLIFY_DEV], // NETLIFY: build only
  ['AWS Lambda', (e) => e.AWS_LAMBDA_FUNCTION_NAME],
  ['Cloudflare Workers', () => globalThis.navigator?.userAgent === 'Cloudflare-Workers'], // its node:sqlite is a stub
];

/** @param {string} file @param {{ allowEphemeral?: boolean }} [options] */
export function sqliteStore(file, options = {}) {
  if (typeof file !== 'string' || !file.trim()) {
    throw new TypeError("push: sqliteStore requires a path on persistent storage outside .next and .next-native, e.g. sqliteStore('/var/lib/my-app/push.db')");
  }
  const host = EPHEMERAL.find(([, on]) => on(globalThis.process?.env ?? {}))?.[0];
  if (host && !options.allowEphemeral) {
    throw new Error(`push: sqliteStore keeps rows in a local file; on ${host} the filesystem is not persistent: use your database (docs/guides/push.md §5) or memoryStore() to try (sqliteStore(path, { allowEphemeral: true }) if losing them is fine)`);
  }
  const sqlite = process.getBuiltinModule?.('node:sqlite'); // Node ≥ 22.13 / 23.4 without a flag
  if (!sqlite) {
    throw new Error(`push: sqliteStore needs node:sqlite, built into Node 22.13+ / 23.4+ (this is Node ${process.versions.node}): upgrade Node, keep subscriptions in your database (docs/guides/push.md §5), or use memoryStore() to try`);
  }
  // `next build` empties .next: a file there goes at the next build, without an error. A relative path lands there under
  // output: 'standalone' (its server.js chdirs to .next/standalone/<app>)
  // (no path.resolve: Turbopack traces the whole project for path calls on a dynamic path, a build warning)
  const inNext = (p) => p.split(/[\\/]/).includes('.next');
  const abs = file === ':memory:' || path.isAbsolute(file) ? file : `${process.cwd()}${path.sep}${file}`;
  if (inNext(abs)) {
    throw new Error(`push: sqliteStore's file ${abs} is inside .next, which the next \`next build\` deletes (with output: 'standalone' a relative path resolves there): give an absolute path outside .next, e.g. sqliteStore(process.env.PUSH_DB ?? '/var/lib/<app>/push.db') (docs/guides/push.md §2)`);
  }
  let q;
  const open = () => {
    if (q) return q;
    // device tokens and user ids: the server's user only (SQLite gives its -wal / -shm files the file's mode)
    if (file !== ':memory:') { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.closeSync(fs.openSync(file, 'a', 0o600)); }
    const db = new sqlite.DatabaseSync(file);
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS push_subscriptions (kind TEXT NOT NULL, token TEXT NOT NULL, user_id TEXT NOT NULL,
        platform TEXT NOT NULL, topic TEXT NOT NULL, environment TEXT NOT NULL, created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL, PRIMARY KEY (kind, token));
      CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_id);`);
    return (q = {
      db,
      upsert: db.prepare(`INSERT INTO push_subscriptions VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (kind, token) DO UPDATE SET
        user_id = excluded.user_id, platform = excluded.platform, topic = excluded.topic, environment = excluded.environment,
        last_seen_at = MAX(last_seen_at + 1, excluded.last_seen_at)`),
      list: db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at, rowid'),
      // a token registered again after APNs saw it unregistered stays (Apple: 410's timestamp)
      invalidate: db.prepare('DELETE FROM push_subscriptions WHERE kind = ? AND token = ? AND last_seen_at <= ? AND (? IS NULL OR user_id = ?)'),
      // plain ? only: node:sqlite on 22.13 / 22.14 / 23.4 rejects a numbered ?3 ('column index out of range'), the id goes twice
      remove: db.prepare('DELETE FROM push_subscriptions WHERE kind = ? AND token = ? AND (? IS NULL OR user_id = ?)'),
    });
  };
  const ms = (d) => new Date(d ?? Date.now()).getTime();
  return {
    async upsert(s) {
      open().upsert.run(s.kind, s.token, String(s.userId), s.platform, s.topic, s.environment, ms(s.createdAt), ms(s.lastSeenAt));
    },
    async list({ userId }) {
      return open().list.all(String(userId)).map((r) => ({
        userId: r.user_id, platform: r.platform, kind: r.kind, token: r.token, topic: r.topic, environment: r.environment,
        createdAt: new Date(r.created_at), lastSeenAt: new Date(r.last_seen_at),
      }));
    },
    async invalidate(kind, token, at, userId) { const id = userId == null ? null : String(userId); open().invalidate.run(kind, token, ms(at), id, id); },
    async remove(kind, token, userId) { const id = userId == null ? null : String(userId); open().remove.run(kind, token, id, id); },
    close() { q?.db.close(); q = undefined; },
  };
}

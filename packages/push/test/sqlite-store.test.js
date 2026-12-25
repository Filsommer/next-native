// sqliteStore(): memoryStore's semantics in a SQLite file (node:sqlite), WAL, a lazy node:sqlite, the serverless guard
// and the old-Node error. The file's store tests run on Node 22.13+ / 23.4+; on an older Node they check the error.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPush, memoryStore, sqliteStore } from '../src/server/index.js';

const hasSqlite = !!process.getBuiltinModule?.('node:sqlite');
const server = fileURLToPath(new URL('../src/server/index.js', import.meta.url));
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-push-sqlite-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const row = (n, over = {}) => ({ userId: 'u1', platform: 'ios', kind: 'apns', token: `tok${n}`, topic: 'dev.example.app', environment: 'sandbox', createdAt: new Date(1000 + n), lastSeenAt: new Date(2000 + n), ...over });

function withEnv(t, vars) {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v == null ? delete process.env[k] : (process.env[k] = v);
  t.after(() => { for (const [k, v] of Object.entries(old)) v == null ? delete process.env[k] : (process.env[k] = v); });
}

test('sqliteStore requires an explicit path, even with allowEphemeral', () => {
  for (const value of [undefined, '', '  ', null, { allowEphemeral: true }]) {
    assert.throws(() => sqliteStore(value), /sqliteStore requires a path.*push.db/);
  }
});

// the same calls on memoryStore and sqliteStore: the same rows after each step
async function scenario(store) {
  const seen = [];
  const snap = async () => seen.push([...(await store.list({ userId: 'u1' })), ...(await store.list({ userId: 'u2' }))]
    .map((r) => ({ ...r, createdAt: +r.createdAt, lastSeenAt: +r.lastSeenAt })));
  await store.upsert(row(1)); await store.upsert(row(2, { kind: 'fcm', platform: 'android', environment: 'production' }));
  await store.upsert(row(3, { userId: 'u2' })); await snap();
  // again: createdAt kept, the rest (owner, environment, lastSeenAt) updated
  await store.upsert(row(1, { userId: 'u2', environment: 'production', createdAt: new Date(9999), lastSeenAt: new Date(5000) })); await snap();
  await store.invalidate('apns', 'tok1', new Date(4999)); await snap();   // seen after `at`: stays
  await store.invalidate('apns', 'tok1', new Date(5000)); await snap();   // not after `at`: removed
  await store.invalidate('apns', 'tok2', new Date(9e12)); await snap();   // another kind: stays
  await store.remove('fcm', 'tok2', 'u2'); await snap();                  // another user's: stays
  await store.remove('fcm', 'tok2', 'u1'); await store.remove('apns', 'tok3'); await snap();
  return seen;
}

test('the same rows as memoryStore through upsert / list / invalidate / remove', { skip: !hasSqlite && 'no node:sqlite' }, async (t) => {
  const store = sqliteStore(path.join(tmp(t), 'push.db'));
  t.after(() => store.close());
  const mem = await scenario(memoryStore());
  assert.deepEqual(await scenario(store), mem);
  assert.equal(mem[0].length, 3);
  assert.equal(mem.at(-1).length, 0);
});

test('the file and its table appear at first use, in WAL mode; rows survive a reopen', { skip: !hasSqlite && 'no node:sqlite' }, async (t) => {
  const file = path.join(tmp(t), 'nested', 'dir', 'push.db');
  const store = sqliteStore(file);
  assert.equal(fs.existsSync(path.dirname(file)), false);   // nothing at sqliteStore(): createPush() at a build stays clean
  await store.upsert(row(1));
  assert.ok(fs.existsSync(`${file}-wal`));
  // device tokens and user ids: the server's user only (antigravity-security L8); the WAL file takes the file's mode
  for (const f of [file, `${file}-wal`]) assert.equal(fs.statSync(f).mode & 0o777, 0o600, f);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  store.close();
  const again = sqliteStore(file);
  t.after(() => again.close());
  const [r] = await again.list({ userId: 'u1' });
  assert.deepEqual(r, row(1));
  const db = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file);
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  db.close();
});

test('createPush routes store into it, send() reads it back, DELETE removes it', { skip: !hasSqlite && 'no node:sqlite' }, async (t) => {
  const store = sqliteStore(path.join(tmp(t), 'push.db'));
  process.env.NEXT_NATIVE_IOS_BUNDLE_ID = 'dev.example.app'; // (withNextNative's)
  const push = createPush({ store, identify: () => 'me' });
  t.after(() => { push.close(); store.close(); });
  const token = 'ab'.repeat(32);
  const body = JSON.stringify({ endpoint: `apns://${token}?topic=dev.example.app&env=sandbox` });
  const res = await push.routes().POST(new Request('http://x/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
  assert.equal(res.status, 200);
  assert.deepEqual((await store.list({ userId: 'me' })).map((r) => [r.kind, r.token, r.environment]), [['apns', token, 'sandbox']]);
  const [r] = await push.send({ userId: 'me' }, { title: 'x' });
  assert.equal(r.reason, 'NoKeyForEnvironment');
  // Node 22.13 / 22.14 / 23.4's node:sqlite took no numbered ?3 here: 400 'column index out of range', the row stayed
  const del = await push.routes().DELETE(new Request('http://x/api/push', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body }));
  assert.equal(del.status, 200, await del.clone().text());
  assert.deepEqual(await store.list({ userId: 'me' }), []);
});

// output: 'standalone': server.js chdirs to .next/standalone/<app>, so the default path landed in .next and the next
// `next build` deleted it without an error
test('a file inside .next throws at createPush time (standalone + a relative path); an absolute path outside works', { skip: !hasSqlite && 'no node:sqlite' }, (t) => {
  const dir = tmp(t);
  const app = path.join(dir, '.next', 'standalone', 'app');
  fs.mkdirSync(app, { recursive: true });
  const script = `const { createPush, sqliteStore } = await import(${JSON.stringify(server)});
    try { createPush({ store: sqliteStore('push.db') }); console.log('no error'); } catch (e) { console.log(e.message); }
    sqliteStore(process.argv[1]).close(); console.log('absolute ok');`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script, path.join(dir, 'data', 'push.db')], { cwd: app, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(out.stdout, `push: sqliteStore's file ${path.join(fs.realpathSync(app), 'push.db')} is inside .next, which the next \`next build\` deletes (with output: 'standalone' a relative path resolves there): give an absolute path outside .next, e.g. sqliteStore(process.env.PUSH_DB ?? '/var/lib/<app>/push.db') (docs/guides/push.md §2)\nabsolute ok\n`, out.stderr);
  assert.throws(() => sqliteStore(path.join(dir, '.next', 'push.db')), /is inside \.next/);
  assert.equal(fs.existsSync(path.join(app, 'push.db')), false);
});

test('importing the server entry does not load node:sqlite; calling sqliteStore() does', { skip: !hasSqlite && 'no node:sqlite' }, () => {
  const script = `const has = () => process.moduleLoadList.some((m) => m === 'NativeModule sqlite');
    const m = await import(${JSON.stringify(server)}); const before = has(); m.sqliteStore(':memory:'); console.log(before, has());`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(out.stdout.trim(), 'false true', out.stderr);
});

test('serverless hosts: an error at createPush time unless allowEphemeral', async (t) => {
  const clear = { VERCEL: null, VERCEL_ENV: null, NETLIFY: null, NETLIFY_DEV: null, SITE_ID: null, AWS_LAMBDA_FUNCTION_NAME: null };
  const throwsOn = (host) => assert.throws(() => createPush({ store: sqliteStore('push.db') }), (e) =>
    e.message.includes(`sqliteStore keeps rows in a local file; on ${host} the filesystem is not persistent: use your database`) && /memoryStore\(\)/.test(e.message));
  await t.test('Vercel (also at its build); not under vercel dev / env pull (VERCEL_ENV=development)', (t) => {
    withEnv(t, { ...clear, VERCEL: '1', VERCEL_ENV: 'production' });
    throwsOn('Vercel functions');
    process.env.VERCEL_ENV = 'development';
    if (hasSqlite) sqliteStore(':memory:').close();
  });
  await t.test('Netlify (not under netlify dev)', (t) => {
    withEnv(t, { ...clear, NETLIFY: 'true' });
    throwsOn('Netlify Functions');
    process.env.NETLIFY_DEV = 'true';
    if (hasSqlite) sqliteStore(':memory:').close();
  });
  await t.test('Netlify at runtime (no NETLIFY there: SITE_ID + Lambda)', (t) => {
    withEnv(t, { ...clear, SITE_ID: 'abc', AWS_LAMBDA_FUNCTION_NAME: 'fn' });
    throwsOn('Netlify Functions');
  });
  await t.test('AWS Lambda', (t) => { withEnv(t, { ...clear, AWS_LAMBDA_FUNCTION_NAME: 'fn' }); throwsOn('AWS Lambda'); });
  await t.test('Cloudflare Workers', (t) => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Cloudflare-Workers' }, configurable: true });
    t.after(() => (desc ? Object.defineProperty(globalThis, 'navigator', desc) : delete globalThis.navigator));
    withEnv(t, clear);
    throwsOn('Cloudflare Workers');
  });
  await t.test('allowEphemeral: true opts in', { skip: !hasSqlite && 'no node:sqlite' }, (t) => {
    withEnv(t, { ...clear, VERCEL: '1', VERCEL_ENV: 'preview' });
    sqliteStore(':memory:', { allowEphemeral: true }).close();
    sqliteStore('push.db', { allowEphemeral: true }).close();
  });
});

// Node 20.9-22.12 (without --experimental-sqlite): one error naming the version and the alternatives
const oldNodes = [process.env.NN_OLD_NODE, ...['v20.10.0', 'v22.9.0'].map((v) => path.join(os.homedir(), '.nvm/versions/node', v, 'bin/node'))]
  .filter((p) => p && fs.existsSync(p));
const oldNodeError = /^push: sqliteStore needs node:sqlite, built into Node 22\.13\+ \/ 23\.4\+ \(this is Node \d+\.\d+\.\d+\): upgrade Node, keep subscriptions in your database \(docs\/guides\/push\.md §5\), or use memoryStore\(\) to try$/;

test('an older Node: a clear error at createPush time', { skip: hasSqlite && !oldNodes.length && 'no older Node here' }, () => {
  if (!hasSqlite) assert.throws(() => createPush({ store: sqliteStore('push.db') }), { message: oldNodeError });
  for (const node of oldNodes) {
    const script = `const { sqliteStore } = await import(${JSON.stringify(server)}); try { sqliteStore('push.db'); } catch (e) { console.log(e.message); }`;
    const out = spawnSync(node, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.match(out.stdout.trim(), oldNodeError, `${node}: ${out.stderr}`);
    assert.match(out.stdout, new RegExp(`this is Node ${spawnSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8' }).stdout.trim().replace(/\./g, '\\.')}`));
  }
});

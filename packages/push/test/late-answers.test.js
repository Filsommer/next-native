// A device that registers again while an older answer about its token is on the way keeps its subscription: a push
// service's "unregistered / bad token" answer to a send started before the registration, and another registration's
// trim of the user's oldest device (maxSubscriptionsPerUser). On every shipped store, and on a store of the app's own
// written to the documented PushStore interface.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { createPush, memoryStore, sqliteStore } from '../src/server/index.js';
import { startMockApns } from './mock-apns.js';
import { startMockFcm } from './mock-fcm.js';

const teamId = 'ABCDE12345';
const keyId = 'KEY1234567';
const app = 'dev.example.app';
const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const clientEmail = 'push@nn-push-test.iam.gserviceaccount.com';
const projectId = 'nn-push-test';
const hex = (n) => n.toString(16).padStart(2, '0').repeat(32);
const apns = (n) => ({ endpoint: `apns://${hex(n)}?topic=${app}&env=production` });
const fcmToken = `fT1x_Zq:APA91b${'Ab-_9'.repeat(30)}`;
const fcm = { endpoint: `fcm://${projectId}/${fcmToken}?app=${app}` };
const note = { title: 'Hello' };

/** An app's own store on the documented interface only: every call takes a turn, dates are kept as ISO text. */
function customStore() {
  const rows = [];
  const turn = () => new Promise((r) => setImmediate(r));
  const find = (kind, token) => rows.findIndex((r) => r.kind === kind && r.token === token);
  return {
    async upsert(sub) {
      await turn();
      const i = find(sub.kind, sub.token);
      if (i >= 0) rows.splice(i, 1);
      rows.push({ ...sub, createdAt: new Date(sub.createdAt).toISOString(), lastSeenAt: new Date(sub.lastSeenAt).toISOString() });
    },
    async list({ userId }) { await turn(); return rows.filter((r) => r.userId === userId).map((r) => ({ ...r, createdAt: new Date(r.createdAt), lastSeenAt: new Date(r.lastSeenAt) })); },
    async invalidate(kind, token, at) { await turn(); const i = find(kind, token); if (i >= 0 && !(new Date(rows[i].lastSeenAt) > at)) rows.splice(i, 1); },
    async remove(kind, token, userId) { await turn(); const i = find(kind, token); if (i >= 0 && (userId == null || rows[i].userId === userId)) rows.splice(i, 1); },
  };
}
const hasSqlite = !!process.getBuiltinModule?.('node:sqlite');
const stores = { memoryStore, ...(hasSqlite ? { sqliteStore: () => sqliteStore(':memory:') } : {}), 'a custom store': customStore };

/** `wrap(store)`: runs `during()` once, right after the store answered its next list(). */
const afterNextList = (store, during) => {
  const list = store.list.bind(store);
  store.list = async (target) => { const rows = await list(target); store.list = list; await during(); return rows; };
};
const tokens = async (store, userId) => (await store.list({ userId })).map((r) => r.token).sort();
const until = async (ok) => { while (!ok()) await new Promise((r) => setTimeout(r, 2)); };

for (const [name, make] of Object.entries(stores)) {
  const setup = (t, options) => {
    let clock = 1_700_000_000_000;
    const store = make();
    const push = createPush({ store, now: () => (clock += 1000), retry: { retries: 0 }, ...options });
    t.after(() => { push.close(); store.close?.(); });
    return { store, push };
  };

  test(`${name}: a late BadDeviceToken / UNREGISTERED does not delete a token registered while the send was in flight`, async (t) => {
    const a = await startMockApns({ key, teamId, keyId, script: { [hex(1)]: [[400, 'BadDeviceToken']] }, delayMs: { [hex(1)]: 60 } });
    let answerFcm;
    const f = await startMockFcm({ publicKey: rsa.publicKey, clientEmail, projectId, script: { [fcmToken]: [[404, 'UNREGISTERED'], [404, 'UNREGISTERED']] } });
    t.after(() => Promise.all([a.close(), f.close()]));
    const { store, push } = setup(t, {
      apns: { teamId, keyId, key, topic: app, origins: { production: a.origin } },
      fcm: { applicationId: app, origin: f.origin, serviceAccount: { type: 'service_account', project_id: projectId, private_key_id: 'k', client_email: clientEmail, private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: f.tokenUri } },
    });
    // iOS: the same user again, then a second user who signed in on the phone
    for (const next of ['u1', 'u2']) {
      await push.subscribe('u1', apns(1));
      const seen = a.requests.length;
      const sending = push.send({ userId: 'u1' }, note);
      await until(() => a.requests.length > seen);
      await push.subscribe(next, apns(1));
      const [r] = await sending;
      assert.equal(r.reason, 'BadDeviceToken');
      assert.deepEqual(await tokens(store, next), [hex(1)], `${next}'s new registration is kept`);
    }
    // the next send, started after the registration, removes a token that is still refused
    await push.send({ userId: 'u2' }, note);
    assert.deepEqual(await tokens(store, 'u2'), []);

    // Android: FCM's answer held back until the phone registered again
    await push.subscribe('u1', fcm);
    const fetched = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const res = await fetched(url, init);
      if (String(url).includes('messages:send') && !answerFcm) await new Promise((r) => (answerFcm = r));
      return res;
    };
    t.after(() => { globalThis.fetch = fetched; });
    const sending = push.send({ userId: 'u1' }, note);
    await until(() => answerFcm);
    await push.subscribe('u1', fcm);
    answerFcm();
    assert.equal((await sending)[0].reason, 'UNREGISTERED');
    assert.deepEqual(await tokens(store, 'u1'), [fcmToken]);
    await push.send({ userId: 'u1' }, note);
    assert.deepEqual(await tokens(store, 'u1'), []);
  });

  test(`${name}: the trim past maxSubscriptionsPerUser keeps a device that registered again meanwhile`, async (t) => {
    const { store, push } = setup(t, { apns: { teamId, keyId, key, topic: app }, maxSubscriptionsPerUser: 2 });
    await push.subscribe('u1', apns(1));
    await push.subscribe('u1', apns(2));
    // device 3 registers and reads the list (1 is the oldest); 1 registers again before 3's trim
    afterNextList(store, () => push.subscribe('u1', apns(1)));
    await push.subscribe('u1', apns(3));
    assert.deepEqual(await tokens(store, 'u1'), [hex(1), hex(3)], 'the two seen last');
    // … and a device handed to another user meanwhile is not the first user's to remove
    afterNextList(store, () => push.subscribe('u2', apns(3)));
    await push.subscribe('u1', apns(4));
    assert.deepEqual(await tokens(store, 'u2'), [hex(3)]);
  });
}

test('a custom store whose rows have no lastSeenAt is still trimmed', async (t) => {
  const store = customStore();
  const list = store.list;
  store.list = async (target) => (await list(target)).map(({ lastSeenAt, ...r }) => r);
  let clock = 1_700_000_000_000;
  const push = createPush({ store, now: () => (clock += 1000), apns: { teamId, keyId, key, topic: app }, maxSubscriptionsPerUser: 1 });
  t.after(() => push.close());
  await push.subscribe('u1', apns(1));
  await push.subscribe('u1', apns(1)); // seen again: lastSeenAt is past createdAt in the store
  await push.subscribe('u1', apns(2));
  assert.equal((await tokens(store, 'u1')).length, 1);
});

for (const [name, make] of Object.entries(stores)) {
  if (make === customStore) continue;
  const options = { apns: { teamId, keyId, key, topic: app }, maxSubscriptionsPerUser: 2, now: () => 10_000 };
  for (const owner of ['u1', 'u2']) {
    test(`${name}: trim keeps a same-ms refresh or a transfer to a slower clock (${owner})`, async (t) => {
      const store = make();
      const push = createPush({ ...options, store });
      const second = createPush({ ...options, store, now: () => owner === 'u1' ? 10_000 : 9_990 });
      t.after(() => { push.close(); second.close(); store.close?.(); });
      await push.subscribe('u1', apns(1));
      await push.subscribe('u1', apns(2));
      afterNextList(store, () => second.subscribe(owner, apns(1)));
      await push.subscribe('u1', apns(3));
      assert.ok((await tokens(store, owner)).includes(hex(1)));
      assert.ok((await tokens(store, 'u1')).length <= 2);
    });
  }

  test(`${name}: a registration in the send's millisecond survives a refusal`, async (t) => {
    const a = await startMockApns({ key, teamId, keyId, script: { [hex(1)]: [[400, 'BadDeviceToken']] }, delayMs: { [hex(1)]: 60 } });
    const store = make();
    let clock = 9000;
    const push = createPush({ store, now: () => clock, apns: { ...options.apns, origins: { production: a.origin } } });
    t.after(async () => { push.close(); store.close?.(); await a.close(); });
    await push.subscribe('u1', apns(1));
    clock = 10_000;
    const sending = push.send({ userId: 'u1' }, note);
    await until(() => a.requests.length > 0);
    await push.subscribe('u1', apns(1));
    assert.equal((await sending)[0].reason, 'BadDeviceToken');
    assert.deepEqual(await tokens(store, 'u1'), [hex(1)]);
  });
}

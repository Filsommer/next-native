// A web island's Server Action that redirects (island-auth-links): native follows the redirect (actions.js
// redirectError, `handled`: another page, or the auth sheet for a sign-in flow, Auth.js's signIn() in a form) and the
// island's call (web-proxy.js `call`, webview/island.js __nnWebAction) settles. On MAIN it was answered as an error, the
// island's form action threw NEXT_REDIRECT and its page emptied (no boundary there): the island vanished from the screen.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../runtime/web-proxy.js', import.meta.url), 'utf8');
const start = source.indexOf('function call(props, e)');

function harness(action: () => Promise<unknown>) {
  const replies: [boolean, string][] = [];
  const g = { __nn: { webReply: (_id: number, _call: number, ok: boolean, json: string) => replies.push([ok, json]) }, __nnServerReference: () => action };
  const call = new Function('g', 'revive', `${source.slice(start, source.indexOf('\n}\n', start) + 2)}; return call;`)(g, (a: unknown) => a);
  return { replies, call };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test('web island: a Server Action redirect native followed settles the island call; other errors still reject', async () => {
  assert.ok(start >= 0, 'web-proxy.js has call(props, e)');
  const redirect = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;push;http://127.0.0.1:5961/auth?redirect_uri=x;303;', handled: true });
  const a = harness(() => Promise.reject(redirect));
  a.call({}, { target: { nnId: 1 }, callId: 7, fn: '$nnAction', args: ['key', []] });
  await settle();
  assert.deepEqual(a.replies, [[true, 'null']], 'answered as done (MAIN: [false, "NEXT_REDIRECT"])');

  const b = harness(() => Promise.reject(new Error('boom')));
  b.call({}, { target: { nnId: 1 }, callId: 8, fn: '$nnAction', args: ['key', []] });
  await settle();
  assert.deepEqual(b.replies, [[false, '{"name":"Error","message":"boom"}']]);

  // a redirect error native did not follow (no `handled`): still an error
  const c = harness(() => Promise.reject(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;push;/x;303;' })));
  c.call({}, { target: { nnId: 1 }, callId: 9, fn: '$nnAction', args: ['key', []] });
  await settle();
  assert.equal(c.replies[0][0], false);

  // a function prop that calls the action (a native callback) settles the same way
  const d = harness(() => Promise.resolve());
  d.call({ onSubmit: () => Promise.reject(redirect) }, { target: { nnId: 1 }, callId: 10, fn: 'onSubmit', args: [] });
  await settle();
  assert.deepEqual(d.replies, [[true, 'null']]);
});

// action-network-errors-finish: a failed request's TypeError reached a "use web" island as a plain Error (the reply
// carried the message only); Chrome's island code reads TypeError "Failed to fetch". The class crosses by name.
const page = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
const at = page.indexOf('  function rejection(v) {');
const rejection = new Function(`${page.slice(at, page.indexOf('\n  }\n', at) + 4)}; return rejection;`)() as (v: unknown) => Error;

test('web island: a rejected native call keeps its error class (TypeError Failed to fetch, UnrecognizedActionError)', async () => {
  assert.ok(at >= 0, 'webview/island.js has rejection(v)');
  const unrecognized = Object.assign(new Error('Server Action "x" was not found on the server.'), { name: 'UnrecognizedActionError' });
  for (const [thrown, cls, name] of [[new TypeError('Failed to fetch'), TypeError, 'TypeError'], [unrecognized, Error, 'UnrecognizedActionError'], [new Error('boom'), Error, 'Error']] as const) {
    const h = harness(() => Promise.reject(thrown));
    h.call({}, { target: { nnId: 1 }, callId: 11, fn: '$nnAction', args: ['key', []] });
    await settle();
    const e = rejection(JSON.parse(h.replies[0][1]));
    assert.equal(e.constructor.name, cls.name, `${name}: its class`);
    assert.equal(e.name, name);
    assert.equal(e.message, thrown.message);
  }
  assert.equal(rejection('plain text').message, 'plain text', 'a message alone (older pages, the call path\'s own throws)');
});

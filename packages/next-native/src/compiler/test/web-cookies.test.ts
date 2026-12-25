// document.cookie in a web island's page (src/runtime/webview/cookies.js, island-cookies): the app's store through a
// copy native keeps current; a write applies to it at once, goes to native, and native's answer to the page's latest
// write is the copy then. Fake Document whose own jar is a separate string (an iframe's / another document's).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/web-cookies.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

class Document { jar = ''; declare cookie: string; }
Object.defineProperty(Document.prototype, 'cookie', {
  configurable: true,
  get(this: Document) { return this.jar; },
  set(this: Document, v: string) { this.jar = v; },
});
const g = globalThis as any;
const doc = new Document();
Object.assign(g, { Document, document: doc });
const posted: any[] = [];
const { watchCookies } = await import('../../runtime/webview/cookies.js');
const receive = watchCookies((m: any) => posted.push(m));

test('reads the copy native sends; writes apply at once and go to native in order', () => {
  receive('nat=1; auth=abc', 0); // ready: the seed
  assert.equal(doc.cookie, 'nat=1; auth=abc');
  doc.cookie = 'web=1; path=/';
  assert.equal(doc.cookie, 'nat=1; auth=abc; web=1');
  doc.cookie = 'auth=xyz; expires=Fri, 31 Dec 9999 23:59:59 GMT; SameSite=Lax; Secure';
  assert.equal(doc.cookie, 'nat=1; auth=xyz; web=1', 'a replaced value keeps its place');
  assert.deepEqual(posted.splice(0), [
    { type: 'cookie', value: 'web=1; path=/', seq: 1 },
    { type: 'cookie', value: 'auth=xyz; expires=Fri, 31 Dec 9999 23:59:59 GMT; SameSite=Lax; Secure', seq: 2 },
  ]);
});

test('removals: Max-Age <= 0, a past Expires (Max-Age wins over Expires)', () => {
  doc.cookie = 'web=; Max-Age=0';
  assert.equal(doc.cookie, 'nat=1; auth=xyz');
  doc.cookie = 'auth=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  assert.equal(doc.cookie, 'nat=1');
  doc.cookie = 'kept=1; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=60';
  assert.equal(doc.cookie, 'nat=1; kept=1');
  posted.splice(0);
});

test('HttpOnly and another path never show locally (native refuses or scopes them); they still go to native', () => {
  doc.cookie = 'h=1; HttpOnly';
  doc.cookie = 'p=1; Path=/admin';
  assert.equal(doc.cookie, 'nat=1; kept=1');
  assert.equal(posted.splice(0).length, 2);
});

test('only the answer to the latest write replaces the copy; a change while a write waits does not undo it', () => {
  const last = 7; // writes so far: 2 + 3 + 2
  doc.cookie = 'a=1';
  doc.cookie = 'a=2';
  receive('nat=1; a=1', last + 1); // the answer to a=1 comes after a=2 applied locally: ignored
  assert.equal(doc.cookie, 'nat=1; kept=1; a=2');
  receive('nat=1; server=9', 0); // a store change while a=2 waits: ignored too (the answer will have it)
  assert.equal(doc.cookie, 'nat=1; kept=1; a=2');
  receive('nat=1; a=2; server=9', last + 2);
  assert.equal(doc.cookie, 'nat=1; a=2; server=9');
  receive('nat=1; a=2', 0); // no write waits: a change is the copy
  assert.equal(doc.cookie, 'nat=1; a=2');
  posted.splice(0);
});

test('another document (an iframe\'s realm has its own prototype; a created document here) keeps its own jar', () => {
  const other = new Document();
  other.cookie = 'mine=1';
  assert.equal(other.cookie, 'mine=1');
  assert.equal(other.jar, 'mine=1');
  assert.equal(doc.jar, '', 'the page\'s own jar is never written');
  assert.equal(posted.length, 0);
});

test('a nameless cookie and spaces around the name and value', () => {
  doc.cookie = '  sp  =  v w  ; path=/';
  assert.equal(doc.cookie, 'nat=1; a=2; sp=v w');
  doc.cookie = 'bare';
  assert.equal(doc.cookie, 'nat=1; a=2; sp=v w; bare');
  doc.cookie = 'bare2';
  assert.equal(doc.cookie, 'nat=1; a=2; sp=v w; bare2', 'a nameless one replaces the nameless one (empty name)');
});

test('Android: the page\'s GET right after a write native has not answered waits for it (bodies.js); answered, iOS, another origin: no wait', async () => {
  const requests: Request[] = [];
  g.location = new URL('https://appassets.androidplatform.net/__nn/web/index.html');
  g.fetch = async (r: Request) => { requests.push(r); return new Response('ok'); };
  const { connectBodies } = await import('../../runtime/webview/bodies.js');
  connectBodies((m: any) => posted.push(m));
  posted.splice(0);
  const echo = 'https://appassets.androidplatform.net/echo';
  doc.cookie = 'race=1; path=/';
  await fetch(echo);
  const [write, body] = posted.splice(0);
  assert.equal(write.type, 'cookie');
  assert.deepEqual([body.type, body.body], ['body', ''], 'an empty body after the write, on the same bridge');
  assert.equal(requests[0].headers.get('x-nn-body'), body.key, 'the request names it: the shell waits for it');
  receive('race=1', write.seq);
  await fetch(echo);
  assert.equal(requests[1].headers.get('x-nn-body'), null, 'answered: no wait');
  doc.cookie = 'race=2; path=/';
  posted.splice(0);
  await fetch('https://other.example/x');
  assert.equal(requests[2].headers.get('x-nn-body'), null, 'another origin: untouched');
  g.location = new URL('nn-web://app/__nn/web/index.html');
  await fetch('nn-web://app/echo');
  assert.equal(requests[3].headers.get('x-nn-body'), null, 'iOS (nn-web://app): no wait');
  assert.equal(posted.length, 0);
});

test('an app without a server (serverUrl null: native\'s copy is null) gives the page its own jar back: a write stays', async () => {
  receive(null, 0);
  doc.cookie = 'consent=1; Max-Age=3600; path=/';
  assert.equal(doc.jar, 'consent=1; Max-Age=3600; path=/', 'the browser\'s own setter took it');
  assert.equal(doc.cookie, doc.jar, 'reads are the browser\'s own');
  assert.equal(posted.length, 0, 'nothing goes to native');
  const { cookiesPending } = await import('../../runtime/webview/cookies.js');
  assert.equal(cookiesPending(), false, 'no GET waits for an answer that will not come');
});

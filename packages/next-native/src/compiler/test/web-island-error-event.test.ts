// A web island page's "error" event without a thrown value ("ResizeObserver loop completed with undelivered
// notifications.") is no error of the app: Next's dev overlay leaves it out (use-error-handler.js), ours showed it
// (vela-eap-scroll-keyboard). A thrown value and an unhandled rejection still reach the overlay.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const page = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
const listeners = page.split('\n').filter((l) => /^    addEventListener\("(error|unhandledrejection)", \(e\) => .*fail\("/.test(l));

test('web island: an error event without a thrown value is not reported, a thrown one and a rejection are', () => {
  assert.equal(listeners.length, 2, 'webview/island.js: the dev listeners');
  const on: Record<string, (e: object) => void> = {}, seen: unknown[][] = [];
  new Function('addEventListener', 'fail', listeners.join('\n'))((n: string, f: (e: object) => void) => { on[n] = f; }, (...a: unknown[]) => seen.push(a));
  on.error({ message: 'ResizeObserver loop completed with undelivered notifications.', error: null });
  assert.deepEqual(seen, []);
  const e = new Error('boom');
  on.error({ message: 'boom', error: e });
  on.unhandledrejection({ reason: e });
  assert.deepEqual(seen, [['uncaught', e], ['rejection', e]]);
});

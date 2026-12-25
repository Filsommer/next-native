// A web island takes the touch from the scroll views around it (native holdScrolling) when the page prevents it: at a
// touchstart (or where touch-action rules out panning), and since reorder-followups at the first prevented move of a
// touch, as a press-and-hold drag does once it lifts: dnd-kit prevents pointermove (PointerSensor) or touchmove
// (TouchSensor) after its delay. A page with a non-passive touch listener is answered first (`pending` at the
// touchstart, then a claim or a release at the first touchmove), as Chrome waits for such a listener before it
// scrolls. On MAIN only the touchstart claimed, so the page scrolled under dnd-kit's dragged row. A prevented
// pointermove claims only on a page with a non-passive touch listener (dnd-kit's TouchSensor.setup beside its
// PointerSensor): alone, Safari scrolls under it (reorder-followups-skeptic: /sk/touch/pm held the page, 0 px vs 286).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const page = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
const start = page.indexOf('function claimTouches() {');
const src = page.slice(start, page.indexOf('\n}\n', start) + 2);

type Msg = { claimed: boolean; pending?: boolean };
function island() {
  const on: Record<string, ((e: object) => void)[]> = {}, posts: Msg[] = [];
  class Target { addEventListener(n: string, f: (e: object) => void, _opts?: object) { (on[n] ??= []).push(f); } }
  const window = new Target(), document = Object.assign(new Target(), { body: new Target() }), element = new Target();
  new Function('EventTarget', 'window', 'document', 'post', 'pansY', `${src}\nclaimTouches();`)(
    Target, window, document, ({ claimed, pending }: Msg & { type: string }) => posts.push(pending ? { claimed, pending } : { claimed }),
    () => true, // the rows pan vertically (no touch-action)
  );
  const fire = (type: string, e: object = {}) => on[type]?.forEach((f) => f({ type, touches: [], ...e }));
  return { fire, posts, window, element };
}

test('web island: a prevented touch move claims the touch once, the end releases it', () => {
  for (const move of [{ type: 'pointermove', e: { pointerType: 'touch' } }, { type: 'touchmove', e: {} }]) {
    const { fire, posts, window } = island();
    if (move.type === 'pointermove') window.addEventListener('touchmove', () => {}, { passive: false }); // TouchSensor.setup
    fire('touchstart', { touches: [{}] });
    posts.length = 0; // (the `pending` answer: the next test)
    fire(move.type, { ...move.e, defaultPrevented: false }); // the hold: the page still scrolls
    assert.deepEqual(posts, [], `${move.type}: not prevented`);
    fire(move.type, { ...move.e, defaultPrevented: true });
    fire(move.type, { ...move.e, defaultPrevented: true });
    assert.deepEqual(posts, [{ claimed: true }], `${move.type}: claimed once`);
    fire('touchend', { touches: [] });
    assert.deepEqual(posts, [{ claimed: true }, { claimed: false }], `${move.type}: released`);
  }
});

test('web island: a prevented touch pointermove alone does not hold the page, as in Safari', () => {
  const { fire, posts, element } = island();
  element.addEventListener('pointermove', () => {}); // a crosshair handler that prevents every move
  element.addEventListener('touchmove', () => {}, { passive: true });
  fire('touchstart', { touches: [{}] });
  for (let i = 0; i < 5; i++) fire('pointermove', { pointerType: 'touch', defaultPrevented: true });
  fire('touchend', { touches: [] });
  assert.deepEqual(posts, [], 'no claim: the page scrolls (MAIN: claimed, 0 px)');
});

test('web island: a mouse or pen pointermove never claims', () => {
  const { fire, posts } = island();
  fire('pointermove', { pointerType: 'mouse', defaultPrevented: true });
  fire('pointermove', { pointerType: 'pen', defaultPrevented: true });
  assert.deepEqual(posts, []);
});

test('web island: a non-passive touch listener is answered first, its first touchmove claims or releases', () => {
  const { fire, posts, window, element } = island();
  window.addEventListener('touchmove', () => {}, { passive: true }); // passive: not answered first
  fire('touchstart', { touches: [{}] });
  assert.deepEqual(posts, []);
  window.addEventListener('touchmove', () => {}, { passive: false }); // dnd-kit's TouchSensor.setup
  fire('touchstart', { touches: [{}] });
  fire('touchmove', { defaultPrevented: false }); // a swipe: released, the page scrolls
  fire('touchmove', { defaultPrevented: false });
  fire('touchend', { touches: [] });
  assert.deepEqual(posts, [{ claimed: false, pending: true }, { claimed: false }]);
  posts.length = 0;
  fire('touchstart', { touches: [{}] });
  fire('pointermove', { pointerType: 'touch', defaultPrevented: true }); // a lifted drag (PointerSensor)
  fire('touchmove', { defaultPrevented: false });
  fire('touchend', { touches: [] });
  assert.deepEqual(posts, [{ claimed: false, pending: true }, { claimed: true }, { claimed: false }]);
  const other = island(); // an element's listener without `passive` blocks; window's / document's default does not
  other.window.addEventListener('touchstart', () => {});
  other.fire('touchstart', { touches: [{}] });
  assert.deepEqual(other.posts, []);
  other.element.addEventListener('touchmove', () => {});
  other.fire('touchstart', { touches: [{}] });
  assert.deepEqual(other.posts, [{ claimed: false, pending: true }]);
});

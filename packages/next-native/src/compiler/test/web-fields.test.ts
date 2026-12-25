// A web island's form fields (src/runtime/webview/fields.js, SPEC §12) on a stub DOM: a field the island controls with
// state of a native island above it (chatbot's composer: `value={input}` / `onChange={(e) => setInput(e.target.value)}`
// with `input`, `setInput` props of the native chat shell) keeps what was typed while the native calls run. On MAIN React
// put the old value back after every input event and each late props update an older keystroke: an emulator's fast
// `input text` kept one letter in four (chat-stick-to-bottom). The focused field's rect goes to native (iOS shows it
// above the keyboard).
import assert from 'node:assert/strict';
import test from 'node:test';

type Listener = { type: string; fn: (e: unknown) => void; capture: boolean };
const listeners: Listener[] = [];
const frames: (() => void)[] = [];
class FakeElement { getBoundingClientRect() { return { x: 8, y: 600, width: 386, height: 80 }; } }
class FakeHTMLElement extends FakeElement { isContentEditable = false; }
class FakeInput extends FakeHTMLElement { type = 'text'; }
class FakeTextArea extends FakeHTMLElement {}
for (const C of [FakeInput, FakeTextArea]) {
  Object.defineProperty(C.prototype, 'value', {
    configurable: true, enumerable: true,
    get(this: { _v?: string }) { return this._v ?? ''; },
    set(this: { _v?: string }, v: string) { this._v = String(v); },
  });
}
const g = globalThis as Record<string, unknown>;
Object.assign(g, {
  HTMLElement: FakeHTMLElement, HTMLInputElement: FakeInput, HTMLTextAreaElement: FakeTextArea,
  document: { activeElement: null },
  addEventListener: (type: string, fn: (e: unknown) => void, capture?: boolean) => listeners.push({ type, fn, capture: !!capture }),
  requestAnimationFrame: (fn: () => void) => frames.push(fn),
});
// the browser's own edit (not the page's): the prototype's setter as it was before fields.js wrapped it
const edit = Object.getOwnPropertyDescriptor(FakeTextArea.prototype, 'value')!.set!;
const { watchFields } = await import('../../runtime/webview/fields.js');
const posted: Record<string, unknown>[] = [];
const calling = watchFields((m: Record<string, unknown>) => posted.push(m));

/** An input event as Chrome dispatches it: window capture, React's root listener (the handler, then React putting the
 *  controlled value back), window bubble. `handler` is the island's onChange; `prop` the value React puts back. */
function type(field: FakeTextArea, value: string, prop: string, handler: () => void) {
  edit.call(field, value);
  const e = { target: field };
  for (const l of listeners.filter((l) => l.type === 'input' && l.capture)) l.fn(e);
  handler();
  (field as unknown as { value: string }).value = prop; // React's restoreControlledState
  for (const l of listeners.filter((l) => l.type === 'input' && !l.capture)) l.fn(e);
}
const settle = async () => { while (frames.length) frames.shift()!(); await new Promise((r) => setTimeout(r, 80)); };

test('web island fields: typed text survives the native round trip of a controlled field', async () => {
  const field = new FakeTextArea() as FakeTextArea & { value: string };
  const replies: (() => void)[] = [];
  let native = ''; // the native shell's `input` state
  const setInput = (v: string) => { replies.push(calling()); native = v; };
  type(field, 'h', native, () => setInput('h'));
  assert.equal(field.value, 'h', 'React putting back the old prop ("") after the event: not set');
  type(field, 'he', 'h', () => setInput('he'));
  type(field, 'hel', 'h', () => setInput('hel'));
  assert.equal(field.value, 'hel');
  field.value = 'h'; // a late props update (the first call's state): an older keystroke, not set
  assert.equal(field.value, 'hel');
  replies.splice(0).forEach((done) => done());
  field.value = 'hel'; // the last call's props: the same text
  await settle();
  field.value = ''; // native clears the field (the message was sent): set
  assert.equal(field.value, '');
  // a field whose own state is the island's (no native call in its handler) is the browser's as before
  const local = new FakeTextArea() as FakeTextArea & { value: string };
  type(local, 'x', '', () => {});
  assert.equal(local.value, '', 'without a native call React\'s put-back is set (a rejected edit)');
});

test('web island fields: the focused field\'s rect goes to native, none after it lost focus', async () => {
  const field = new FakeTextArea();
  (g.document as { activeElement: unknown }).activeElement = field;
  for (const l of listeners.filter((l) => l.type === 'focusin')) l.fn({ target: field });
  assert.deepEqual(posted.at(-1), { type: 'field', rect: [8, 600, 386, 80] });
  (g.document as { activeElement: unknown }).activeElement = null;
  for (const l of listeners.filter((l) => l.type === 'focusout')) l.fn({ target: field });
  await settle();
  assert.deepEqual(posted.at(-1), { type: 'field', rect: null });
});

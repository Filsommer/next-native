import assert from 'node:assert/strict';
import test from 'node:test';
import { domGap } from '../../runtime/dom-errors.js';
import { gapReason, registerDOMReceiver, seen } from '../../runtime/safety-net.js';
import { markRequiredCalls } from '../required-calls.ts';

function run(code: string, receiver: unknown, argument = () => {}) {
  const result = markRequiredCalls(code, 'app/client.tsx');
  return new Function('el', 'arg', result?.code.toString() ?? code)(receiver, argument);
}

function native(tag: string) {
  const el = {};
  registerDOMReceiver(el, tag);
  return el;
}

test('membership, feature detection, optional calls and caught errors cannot influence a later failure', () => {
  const doc = native('#document');
  for (const expression of ['"createRange" in el', 'el.createRange', 'typeof el.createRange', 'el.createRange?.()',
    'try { el.createRange() } catch {}']) {
    assert.throws(() => run(expression + '; throw TypeError("invalid input")', doc), e => {
      seen(e);
      return e instanceof TypeError && e.message === 'invalid input' && gapReason(e) === null;
    });
  }
  for (const e of [new TypeError('read `document.createRange`'), new Error('wrong price'), new RangeError('wrong quantity'),
    new ReferenceError('missing variable'), 'failed', null, { name: 'TypeError', message: 'invalid' }]) {
    seen(e);
    assert.equal(gapReason(e), null);
  }
  assert.equal(gapReason(domGap('next-native: unsupported operation')), 'unsupported operation');
  assert.equal(gapReason(Object.assign(domGap('not found'), { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' })), null);
});

test('missing method calls use the actual type of the receiver', () => {
  const div = native('div'), doc = native('#document');
  for (const [el, code, name] of [[div, 'el.animate([])', 'element.animate'],
    [div, 'el?.computedStyleMap()', 'element.computedStyleMap'], [doc, 'el["createRange"]()', 'document.createRange'],
    [native('table'), 'el.createCaption()', 'element.createCaption']] as const) {
    assert.throws(() => run(code, el), e => e instanceof TypeError && !!gapReason(e)?.includes(name));
  }
  for (const [el, code] of [[{}, 'el.animate()'], [div, 'el.createCaption()'], [div, 'el.createRange()'], [doc, 'el.animate()'],
    [Object.assign(native('div'), { animate: undefined }), 'el.animate()']] as const) {
    assert.throws(() => run(code, el), e => e instanceof TypeError && gapReason(e) === null);
  }
});

test('an argument or getter can throw before a call and keeps its error identity', () => {
  const bad = new TypeError('from app');
  const fail = () => { throw bad; };
  const div = native('div');
  assert.throws(() => run('el.animate(arg())', div, fail), e => e === bad);
  Object.defineProperty(div, 'animate', { get: fail });
  assert.throws(() => run('el.animate(arg())', div, fail), e => e === bad);
  assert.equal(gapReason(bad), null);
});

test('successful calls keep evaluation order, receiver, argument spreads and result', () => {
  const log: string[] = [];
  const obj = new Proxy({
    get animate() {
      log.push('read');
      return function (this: unknown, ...values: number[]) {
        assert.equal(this, obj);
        log.push('call');
        return values;
      };
    },
  }, {
    has() { throw new Error('unexpected membership check'); },
    getPrototypeOf() { throw new Error('unexpected prototype check'); },
  });
  const result = run('return el().animate(...arg())', () => { log.push('receiver'); return obj; },
    () => { log.push('args'); return [1, 2]; });
  assert.deepEqual(result, [1, 2]);
  assert.deepEqual(log, ['receiver', 'read', 'args', 'call']);
  const div = Object.assign(native('div'), { animate() { return this; } });
  assert.equal(run('return ("🚀", el).animate().animate()', div), div);
});

test('keep optional chains, shadowed names, super and unrelated calls intact', () => {
  const fail = () => { throw new Error('argument evaluated'); };
  for (const code of ['el?.animate(arg())', 'el?.child.animate(arg())', 'el?.get().animate(arg())',
    'el?.animate().remove()', 'el?.child?.animate(arg())']) {
    assert.equal(run('return ' + code, null, fail), undefined);
  }
  assert.equal(run('return el.animate?.(arg())', native('div'), fail), undefined);
  for (const code of ['document.getElementById("a")', 'document.createRange()', 'window.document.getElementById("a")',
    'el.getBoundingClientRect()', 'const x = "el.animate()"', 'el.animate?.()', 'el[name]()',
    'class C extends B { f() { super.animate() } }', 'function f(__nnDOMCall) { return el.animate() }']) {
    assert.equal(markRequiredCalls(code, 'app/page.tsx'), null);
  }
});

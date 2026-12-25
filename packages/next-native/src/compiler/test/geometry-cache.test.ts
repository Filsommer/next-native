import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostInstance, op, runtime } from '../../runtime/forms.js';
import { domChanged } from '../../runtime/dom-element.js';
import { rootScroll } from '../../runtime/web/window.js';
import { stylesChanged } from '../../runtime/web/style-epoch.js';

test('clean geometry shares a reply, never a DOMRect or a revision across writes and deliveries', async () => {
  const g = globalThis as any;
  let reads = 0, x = 10;
  g.__nn = { formOp(name: string, id: number, arg: string) {
    if (name !== 'rect') return '';
    reads++;
    return JSON.stringify(arg === '2' ? [10, 11, 12, 13, 1, 2, 14] : { x, width: id, scrollLeft: x, connected: true });
  } };
  const row = hostInstance('div', 1, null, {}, null);
  const other = hostInstance('div', 2, null, {}, null);
  try {
    const rect = row.getBoundingClientRect();
    rect.x = 0;
    assert.equal(row.getBoundingClientRect().x, 10);
    assert.equal(reads, 1);
    assert.deepEqual([row.offsetWidth, row.offsetHeight, row.clientHeight, row.scrollHeight], [10, 11, 13, 14]);
    assert.equal(reads, 2);
    assert.deepEqual([row.scrollLeft, row.getClientRects()[0].x], [10, 10]);
    assert.equal(reads, 3);
    assert.deepEqual([row.isConnected, row.isConnected], [true, true]);
    assert.equal(reads, 4);
    assert.equal(other.getBoundingClientRect().width, 2);
    assert.equal(row.getBoundingClientRect().width, 1);
    assert.equal(reads, 6);
    for (const change of [
      () => row.scrollTo(1, 2), () => row.scrollIntoView(), () => rootScroll.scrollTo(1, 1),
      () => op('attributes', 2, {}), () => other.focus(), domChanged, stylesChanged,
      () => g.__nnWebEvent('layout', '{}'), () => g.__nnWebEvent('scroll', '{}'), () => g.__nnWebFrame(1),
    ]) {
      x++;
      change();
      assert.equal(row.getBoundingClientRect().x, x, String(change));
    }
    (runtime as any).flushSheets = () => { (runtime as any).flushSheets = null; x++; op('runtimeSheets', 0, []); };
    const before = x;
    assert.equal(row.getBoundingClientRect().x, before + 1);
    await Promise.resolve();
    x++;
    assert.equal(row.getBoundingClientRect().x, x);
    g.__nnConcurrentLayout = true;
    x++;
    assert.equal(row.getBoundingClientRect().x, x);
  } finally {
    delete g.__nnConcurrentLayout;
    delete g.__nn;
  }
});

test('a parked route keeps its frame without reconnecting after geometry reads', async () => {
  const g = globalThis as any;
  let attached = true;
  g.__nn = { formOp(name: string, _id: number, arg: string) {
    if (name !== 'rect') return '';
    // Both hosts retain the child's frame when detachElement parks its segment.
    return JSON.stringify(arg === '3' ? { connected: attached } : { connected: true, height: 30, scrollTop: 0 });
  } };
  const child = hostInstance('div', 42, null, {}, null);
  try {
    for (const next of [true, false, true]) {
      attached = next;
      domChanged();
      const before = child.isConnected;
      assert.equal(child.getClientRects()[0].height, 30);
      const afterRects = child.isConnected;
      assert.equal(child.scrollTop, 0);
      const afterScroll = child.isConnected;
      await Promise.resolve();
      assert.deepEqual([before, afterRects, afterScroll, child.isConnected], [next, next, next, next]);
    }
  } finally {
    domChanged();
    delete g.__nn;
  }
});

test('isConnected reads tree membership between writes without measuring or supplying a later rect', () => {
  const g = globalThis as any;
  let attached = true, hasFrame = true, layouts = 0;
  g.__nn = { formOp(name: string, _id: number, arg: string) {
    if (name !== 'rect') return '';
    if (arg === '3') return JSON.stringify({ connected: attached });
    layouts++;
    return JSON.stringify(attached && hasFrame ? { connected: true, scrollTop: 7 } : { connected: false });
  } };
  const cell = hostInstance('td', 42, null, {}, null);
  try {
    for (const next of [true, false, true]) {
      attached = next;
      domChanged();
      assert.equal(cell.isConnected, next);
    }
    assert.equal(layouts, 0);
    assert.equal(cell.scrollTop, 7);
    assert.equal(layouts, 1);
    hasFrame = false;
    domChanged();
    assert.equal(cell.getClientRects().length, 0);
    assert.equal(cell.isConnected, true);
  } finally {
    domChanged();
    delete g.__nn;
  }
});

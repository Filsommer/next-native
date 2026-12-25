import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devDocumentProbes } from '../islands.ts';

test('late document tests through a window alias bypass the armed dev trap', () => {
  const { transform } = devDocumentProbes(() => false) as unknown as {
    transform: { filter: { code: { include: RegExp } }; handler(code: string, id: string): { code: string } | null }
  };
  const apply = (code: string) => transform.filter.code.include.test(code) ? transform.handler(code, 'probe.js')?.code ?? code : code;
  const source = 'function connect() { const win = window; if (win.document && win.top === win.self) return true; return false; }';
  const armed = { get document() { throw Error('DOM trap'); } };
  assert.equal(Function('window', apply(source) + ' return connect;')(armed)(), false);
  for (const other of [
    'const win = window; function f(win) { return win.document && win.top; }',
    'function f(window) { const win = window; return win.document && win.top; }',
    'let win = window; win = frame; if (win.document && win.top) show();',
    'const win = window; win.document.createElement("canvas");',
  ]) assert.equal(apply(other), other);
});

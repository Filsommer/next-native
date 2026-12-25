import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'rolldown';
import { chunkExports, plainChunkExports } from '../chunk-exports.ts';

const getter = (name: string) => `Object.defineProperty(exports, '${name}', {
  enumerable: true,
  get: function () {
    return ${name};
  }
});`;

test('only initialized, stable bindings become non-writable data properties', () => {
  const code = [
    'function f() {}', 'const literal = false;', 'var lazy;', 'function init() { lazy = 1; }',
    getter('f'), getter('literal'), getter('lazy'), getter('late'), 'const late = 2;',
  ].join('\n');
  const out = plainChunkExports(code)!;
  assert.ok(out.includes(getter('lazy')) && out.includes(getter('late')));
  const exports = {};
  vm.runInNewContext(out, { exports });
  assert.equal(typeof Object.getOwnPropertyDescriptor(exports, 'f')?.value, 'function');
  assert.deepEqual(Object.getOwnPropertyDescriptor(exports, 'literal'), {
    value: false, enumerable: true, configurable: false, writable: false,
  });
  for (const write of ['f++', 'f = 1', '({ f } = x)', '[f] = x', 'for (f of xs) {}', 'eval(s)']) {
    assert.equal(plainChunkExports(`function f() {} function change(){ ${write} }\n${getter('f')}`), null, write);
  }
});

test('split release chunks preserve cyclic imports, lazy initialization and mutable exports', async () => {
  const files: Record<string, string> = {
    a: 'import { read, inc, count, value } from "lib"; export function test(){ inc(); return [read(), count, value] }',
    b: 'export * from "lib"',
    lib: 'import { current } from "cycle"; export let count = 0; export function inc(){ count++ } export const value = globalThis.seed(); export function read(){ return current() }',
    cycle: 'import { count } from "lib"; export function current(){ return count }',
  };
  let optimized = false;
  const { output } = await build({
    input: ['a', 'b'], write: false,
    plugins: [{ name: 'fixture', resolveId: id => id, load: id => files[id] }, chunkExports, {
      name: 'check', renderChunk(code, chunk) {
        if (!chunk.isEntry && /value: (read|inc)\b/.test(code)) optimized = true;
      },
    }],
    output: { format: 'cjs', exports: 'named', strictExecutionOrder: true, minify: true },
  });
  assert.ok(optimized);
  const loaded = new Map<string, Record<string, any>>();
  let seeds = 0;
  function load(name: string): Record<string, any> {
    name = name.replace(/^\.\//, '');
    if (loaded.has(name)) return loaded.get(name)!;
    const chunk = output.find(c => c.fileName === name);
    assert.ok(chunk?.type === 'chunk');
    const exports = {};
    loaded.set(name, exports);
    vm.runInNewContext(chunk.code, { exports, require: load, seed: () => ++seeds });
    return exports;
  }
  assert.deepEqual([...load('a.js').test()], [1, 1, 1]);
  const b = load('b.js');
  assert.equal(b.count, 1);
  assert.deepEqual([...load('a.js').test()], [2, 2, 1]);
  assert.equal(b.count, 2);
  assert.equal(seeds, 1);
});

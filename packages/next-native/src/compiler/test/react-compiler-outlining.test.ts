// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/react-compiler-outlining.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseSync, transformSync } from 'rolldown/utils';
import { reactCompiler, reactCompilerSummary } from '../react-compiler.ts';

test('JSX outlining can recover one list without changing other modules or caching invalid code', async (t) => {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-outline-')));
  t.after(() => fs.rmSync(app, { recursive: true, force: true }));
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(app, 'node_modules'));
  fs.writeFileSync(path.join(app, 'next-native.config.json'),
    JSON.stringify({ reactCompiler: { environment: { enableJsxOutlining: true } } }));
  const list = (prop: string) => `export function List({rows,pressed}) {
    return <ul>{rows.map(({id}) => <button key={id} ${prop}={pressed}><b>{id}</b></button>)}</ul>
  }`;
  for (const mode of ['release', 'dev'] as const) {
    const plugin = reactCompiler(app, mode) as unknown as {
      buildStart(): Promise<void>;
      transform: { handler(code: string, id: string): Promise<{ code: string } | null> };
    };
    await plugin.buildStart();
    const compile = async (attr: string) => {
      const file = path.join(app, attr + '.tsx');
      const result = await plugin.transform.handler(list(attr), file);
      assert.ok(result);
      assert.deepEqual(parseSync(file, result.code).errors, []);
      assert.match(result.code, /compiler-runtime/);
      assert.ok(result.code.includes(attr));
      if (mode === 'dev') assert.match(result.code, /jsxDEV/);
      return result.code;
    };
    for (const attr of ['aria-pressed', 'data-item', 'title']) {
      const code = await compile(attr);
      assert.equal(await compile(attr), code);
      const module = path.join(app, `${mode}-${attr}.mjs`);
      fs.writeFileSync(module, mode === 'dev' ? code : transformSync('list.tsx', code, { jsx: { runtime: 'automatic' } }).code);
      const { List } = await import(pathToFileURL(module).href);
      const rows = [{ id: 'one' }, { id: 'two' }];
      const html = renderToStaticMarkup(createElement(List, { rows, pressed: 'true' }));
      assert.equal(html, `<ul><button ${attr}="true"><b>one</b></button><button ${attr}="true"><b>two</b></button></ul>`);
    }
    const summary = await reactCompilerSummary(app, mode);
    assert.equal(summary?.modules, 3);
    assert.equal(summary?.functions, 4, 'only the title list should have an extra outlined component');
    assert.deepEqual(summary?.skipped.map(note => note.split(':')[0]), ['aria-pressed.tsx', 'data-item.tsx']);
    assert.ok(summary?.skipped.every(note => note.includes('JSX outlining')));
  }
  const cache = path.join(app, '.next-native/cache/react-compiler');
  for (const file of fs.readdirSync(cache)) {
    const entry = JSON.parse(fs.readFileSync(path.join(cache, file), 'utf8'));
    assert.deepEqual(parseSync('list.tsx', entry.code).errors, []);
  }
});

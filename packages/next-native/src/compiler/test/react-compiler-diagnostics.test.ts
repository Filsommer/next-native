// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/react-compiler-diagnostics.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { reactCompilerNote } from '../../cli/compiler.ts';
import { reactCompiler, reactCompilerSummary } from '../react-compiler.ts';

test('React Compiler groups diagnostics per function both inline and in the worker pool', async (t) => {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-rc-diagnostics-')));
  t.after(() => fs.rmSync(app, { recursive: true, force: true }));
  fs.writeFileSync(path.join(app, 'next-native.config.json'), '{"reactCompiler":true}');
  // Next's Babel with a stand-in compiler so every version reports the same events.
  const pkg = path.join(app, 'node_modules/babel-plugin-react-compiler');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules/next', import.meta.url)), path.join(app, 'node_modules/next'));
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"version":"1.0.0","main":"dist/index.js"}');
  fs.writeFileSync(path.join(pkg, 'dist/index.js'), `
    const { isMainThread } = require('node:worker_threads');
    module.exports = ({ types }, { logger }) => ({ visitor: { Program(p) {
      const report = (fnLoc, reason) => logger.logEvent('', { kind: 'CompileError', fnLoc, detail: { reason } });
      const first = { start: { line: 1, column: 0 } };
      report(first, 'memo');
      report({ start: { line: 1, column: 20 } }, 'memo');
      report({ start: { ...first.start } }, 'memo');
      logger.logEvent('', { kind: 'PipelineError', fnLoc: first, detail: { options: { reason: 'unsupported' } } });
      const row = { start: { line: 9, column: 0 } };
      for (const line of [42, 43]) {
        logger.logEvent('', { kind: 'CompileError', fnLoc: row,
          detail: { options: { reason: 'conditional in a handler', loc: { start: { line } } } } });
      }
      report(row, 'another check');
      logger.logEvent('', { kind: 'CompileError', fnLoc: { start: { line: 60, column: 0 } },
        detail: { options: { reason: 'dependency', details: [
          { kind: 'hint', message: 'check the dependency' }, { kind: 'error', loc: null },
          { kind: 'error', loc: { start: { line: 71 } } },
        ] } } });
      report(null, 'unknown');
      report(null, 'unknown');
      report({ start: { line: 2 } }, 'no column');
      report({ start: { line: 2 } }, 'no column');
      logger.logEvent('', { kind: 'PipelineError', detail: { reason: 'expression', loc: { start: { line: 5 } } } });
      logger.logEvent('', { kind: 'CompileSuccess' });
      p.node.body.push(types.expressionStatement(types.stringLiteral(isMainThread ? 'inline' : 'pooled')));
    } } });
  `);
  const plugin = reactCompiler(app, 'release') as unknown as {
    buildStart(): Promise<void>; transform: { handler(code: string, id: string): Promise<{ code: string } | null> };
  };
  await plugin.buildStart();
  const code = 'export function A() { return <b/> }';
  const compile = (id: string) => plugin.transform.handler(code, path.join(app, id));
  assert.match((await compile('a.tsx'))!.code, /inline/);
  const burst = await Promise.all(['b.tsx', 'c.tsx', 'd.tsx'].map(compile));
  assert.ok(burst.some((out) => out?.code.includes('pooled')), 'at least one module compiled on a worker');
  await compile('a.tsx?nn-native.tsx');
  const summary = await reactCompilerSummary(app, 'release');
  assert.ok(summary);
  assert.equal(summary.functions, 4);
  assert.equal(summary.modules, 4);
  for (const id of ['a.tsx', 'b.tsx', 'c.tsx', 'd.tsx']) {
    assert.deepEqual(summary.skipped.filter((s) => s.startsWith(id + ':')), [
      id + ':1: memo, unsupported', id + ':1: memo',
      id + ':42: conditional in a handler, another check',
      id + ':71: dependency',
      id + ': unknown', id + ': unknown', id + ':2: no column', id + ':2: no column',
      id + ':5: expression',
    ]);
  }

  // Old entries only have the function line, even for a single skipped component.
  const cache = path.join(app, '.next-native/cache/react-compiler');
  for (const name of fs.readdirSync(cache)) {
    const file = path.join(cache, name);
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (entry.skipped[0].startsWith('a.tsx')) {
      delete entry.diagnosticSites;
      entry.skipped = ['a.tsx:9: conditional in a handler'];
      entry.code = 'stale';
    } else if (entry.skipped[0].startsWith('b.tsx')) {
      delete entry.diagnosticSites;
      entry.skipped = [];
      entry.code = 'unchanged';
    } else if (entry.skipped[0].startsWith('d.tsx')) {
      entry.diagnosticSites = true; // previous cache format missed nested error locations
      entry.skipped = ['d.tsx:60: dependency'];
      entry.code = 'stale';
    } else {
      entry.code = 'grouped';
    }
    fs.writeFileSync(file, JSON.stringify(entry));
  }
  const fresh = await import(new URL('../react-compiler.ts?fresh', import.meta.url).href);
  const next = fresh.reactCompiler(app, 'release') as typeof plugin;
  await next.buildStart();
  const load = async (id: string) => (await next.transform.handler(code, path.join(app, id)))?.code;
  assert.match(await load('a.tsx') ?? '', /inline/);
  assert.ok((await fresh.reactCompilerSummary(app, 'release')).skipped.includes('a.tsx:42: conditional in a handler, another check'));
  assert.equal(await load('b.tsx'), 'unchanged');
  assert.equal(await load('c.tsx'), 'grouped');
  assert.notEqual(await load('d.tsx'), 'stale');
  assert.ok((await fresh.reactCompilerSummary(app, 'release')).skipped.includes('d.tsx:71: dependency'));
});

test('React Compiler output counts reports, including file-level failures without a function', () => {
  const note = (...skipped: string[]) => reactCompilerNote({ from: 'next.config', functions: 2, modules: 2, skipped });
  const base = 'React Compiler (next.config): 2 components and hooks memoized in 2 modules';
  assert.equal(note(), base);
  assert.equal(note('a.tsx: not parsed by Babel'), base + '; 1 skip report (a.tsx: not parsed by Babel)');
  assert.equal(note('a:1: memo', 'b:2: memo', 'c: unknown'), base + '; 3 skip reports (a:1: memo; b:2: memo; …)');
});

test('verbose builds list each skipped function, including rows after the first two reports', () => {
  const skipped = ['header.tsx:1: memo', 'tabs.tsx:8: memo', 'list.tsx:42: conditional in a handler'];
  const summary = { from: 'next.config', functions: 2, modules: 2, skipped };
  assert.deepEqual(reactCompilerNote(summary, true)?.split('\n').slice(1).map(s => s.trim()), skipped);
  assert.equal(reactCompilerNote({ ...summary, skipped: [] }, true), reactCompilerNote({ ...summary, skipped: [] }));
});

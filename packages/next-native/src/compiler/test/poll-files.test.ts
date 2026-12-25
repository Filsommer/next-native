import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pollFiles } from '../poll-files.ts';

test('watch hints and verification report each save once, even with late or missing events', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.tsx');
  fs.writeFileSync(file, 'one');
  const watcher = Object.assign(new EventEmitter(), { close: t.mock.fn() });
  t.mock.method(fs, 'watch', (_root: string, _options: unknown, listener: fs.WatchListener<string>) => watcher.on('change', listener));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[][] = [];
  const stop = pollFiles([dir], (files) => calls.push(files), f => f.endsWith('.tsx'), 300, { hints: true });
  t.after(() => { if (!watcher.close.mock.callCount()) stop(); });
  const event = () => watcher.emit('change', 'rename', 'a.tsx');
  const verify = () => t.mock.timers.tick(1000);
  fs.writeFileSync(file, 'one plus');
  event();
  event();
  assert.deepEqual(calls, [[file]]);
  verify();
  assert.equal(calls.length, 1);

  // The next save is an atomic replacement of equal size. Lose its events.
  const next = path.join(dir, 'tmp');
  fs.writeFileSync(next, 'two plus');
  fs.renameSync(next, file);
  verify();
  assert.deepEqual(calls, [[file], [file]]);
  event();
  verify();
  assert.equal(calls.length, 2);

  fs.unlinkSync(file);
  verify();
  event();
  assert.equal(calls.length, 3);
  const nested = path.join(dir, 'new', 'b.tsx');
  fs.mkdirSync(path.dirname(nested));
  fs.writeFileSync(nested, 'new');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'node_modules', 'ignore.tsx'), '');
  watcher.emit('change', 'rename', path.join('node_modules', 'ignore.tsx'));
  // The native shell watches vendored code, but it isn't an app source tree.
  fs.mkdirSync(path.join(dir, 'framework'));
  fs.writeFileSync(path.join(dir, 'framework/VENDORED.json'), '{}');
  fs.writeFileSync(path.join(dir, 'framework/ignore.tsx'), '');
  verify();
  assert.deepEqual(calls.slice(2), [[file], [nested]]);
  stop();
  assert.equal(watcher.close.mock.callCount(), 1);
  fs.writeFileSync(file, 'after close');
  verify();
  assert.equal(calls.length, 4);
});

test('one project walk and stat serve overlapping source, graph and native subscriptions', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-shared-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.tsx');
  fs.writeFileSync(file, 'one');
  const watcher = Object.assign(new EventEmitter(), { close: t.mock.fn() });
  const direct = Object.assign(new EventEmitter(), { close: t.mock.fn() });
  const watch = t.mock.method(fs, 'watch', (root: string, options: unknown, listener: fs.WatchListener<string>) =>
    root === file ? direct.on('change', options as () => void) : watcher.on('change', listener));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a: string[][] = [], b: string[][] = [], c: string[][] = [];
  const first = pollFiles([dir], files => a.push(files), () => true, 300, { hints: true });
  const second = pollFiles([dir], files => b.push(files), () => false, 300, { hints: true, files: new Set([file]) });
  const third = pollFiles([dir], files => c.push(files), f => f.endsWith('.kt'), 1000, { hints: true, includeVendored: true });
  t.after(() => { first(); second(); third(); });
  assert.equal(watch.mock.calls.filter(call => call.arguments[0] === dir).length, 1);
  assert.equal(watch.mock.calls.filter(call => call.arguments[0] === file).length, process.platform === 'darwin' ? 1 : 0);
  const list = t.mock.method(fs, 'readdirSync');
  const stat = t.mock.method(fs, 'statSync');
  const read = t.mock.method(fs, 'readFileSync');
  t.mock.timers.tick(1000);
  assert.deepEqual([list.mock.callCount(), stat.mock.callCount(), read.mock.callCount()], [1, 1, 0]);
  fs.writeFileSync(file, 'longer');
  direct.emit('change');
  if (process.platform === 'darwin') assert.deepEqual(b, [[file]]);
  watcher.emit('change', 'change', 'a.tsx');
  assert.deepEqual([a, b, c], [[[file]], [[file]], []]);
  first();
  assert.equal(watcher.close.mock.callCount(), 0);
  fs.writeFileSync(file, 'last');
  t.mock.timers.tick(5000);
  assert.deepEqual([a, b, c], [[[file]], [[file], [file]], []]);
  second();
  third();
  assert.equal(direct.close.mock.callCount(), process.platform === 'darwin' ? 1 : 0);
  assert.equal(watcher.close.mock.callCount(), 1);
});

test('file descriptor exhaustion releases direct watches and preserves verification', { skip: process.platform !== 'darwin' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-fds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = ['a.ts', 'b.ts'].map(name => path.join(dir, name));
  for (const f of files) fs.writeFileSync(f, 'one');
  const direct = Object.assign(new EventEmitter(), { close: t.mock.fn() });
  const tree = Object.assign(new EventEmitter(), { close: t.mock.fn() });
  t.mock.method(fs, 'watch', (f: string) => {
    if (f === files[1]) throw Object.assign(new Error('too many files'), { code: 'EMFILE' });
    return f === dir ? tree : direct;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[][] = [];
  const stop = pollFiles([dir], changes => calls.push(changes), () => false, 300, { hints: true, files: new Set(files) });
  t.after(stop);
  assert.equal(direct.close.mock.callCount(), 1);
  for (const f of files) fs.writeFileSync(f, 'changed');
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, [files]);
  assert.equal(direct.close.mock.callCount(), 1);
});

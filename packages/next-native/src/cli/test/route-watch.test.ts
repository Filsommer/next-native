import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { watchSequence } from '../../compiler/test/within.ts';
import { watchRoutes } from '../dev/route-watch.ts';
import { loadProject } from '../project.ts';

watchSequence();

test('Go watches a configless src/app through creation and removal of the native config', async (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-configless-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src/app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/app/page.js'), 'export default () => null');
  const file = path.join(dir, 'next-native.config.json');
  const lines: string[] = [];
  const stop = await watchRoutes(loadProject(dir, ''), (line) => lines.push(line));
  try {
    assert.deepEqual(lines, []);
    fs.writeFileSync(file, JSON.stringify({ routes: { '/moved': 'formSheet' } }));
    await expectLines(lines, 1);
    assert.match(lines[0], /routes changed.*rerun the same command/);
    fs.unlinkSync(file);
    await expectLines(lines, 2);
    assert.equal(lines[1], lines[0]);
  } finally { stop(); }
});

async function expectLines(lines: string[], count: number) {
  for (let attempt = 0; attempt < 100 && lines.length < count; attempt++) await wait(50);
  assert.equal(lines.length, count, lines.join('\n'));
}

test('route watcher catches startup config edits, added and renamed pages, but ignores content saves', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-routes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'src/app');
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(dir, 'next-native.config.json');
  fs.writeFileSync(file, '{}');
  const p = loadProject(dir, dir);
  fs.writeFileSync(file, JSON.stringify({ routes: { '/new': 'formSheet' } }));
  const lines: string[] = [];
  const stop = await watchRoutes(p, (line) => lines.push(line));
  try {
    assert.match(lines[0], /routes changed.*Ctrl-C.*rerun the same command/);
    fs.mkdirSync(path.join(root, 'new'));
    fs.writeFileSync(path.join(root, 'new/page.tsx'), 'export default () => null');
    await expectLines(lines, 2);
    assert.match(lines[1], /Page routes changed.*Ctrl-C.*rerun/);
    fs.renameSync(path.join(root, 'new'), path.join(root, 'renamed'));
    await expectLines(lines, 3);
    assert.equal(lines[2], lines[1]);
    fs.writeFileSync(path.join(root, 'renamed/page.tsx'), 'export default () => 1');
    fs.writeFileSync(file, JSON.stringify({ initialRoute: '/renamed' }));
    await expectLines(lines, 4);
    assert.match(lines[3], /routes \/ initialRoute changed/);
    fs.unlinkSync(path.join(root, 'renamed/page.tsx'));
    await expectLines(lines, 5);
    assert.equal(lines[4], lines[1]);
  } finally { stop(); }
});

// android/scripts/zip.mjs: the zip / unzip the Android build uses on Windows (no Info-ZIP there;
//). Checked against Info-ZIP where the host has it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { unzipEntry, unzipTo, zipAdd } from '../../../android/scripts/zip.mjs';

const infoZip = (() => { try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('zipAdd appends stored / deflated files the way the APK packaging asks; unzipTo / unzipEntry read them back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-zip-'));
  try {
    const src = path.join(dir, 'stage');
    const files: Record<string, Buffer> = {
      'classes.dex': Buffer.from('dex\n'),
      'lib/arm64-v8a/libnn.so': Buffer.alloc(5000, 7),
      'assets/nn/a/page.rscz': Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 31) % 251)),
      'assets/nn/a/x.js': Buffer.from('console.log("x")\n'.repeat(400)),
      'assets/nn/é.txt': Buffer.from('non-ASCII name\n'),
    };
    for (const [rel, bytes] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
      fs.writeFileSync(path.join(src, rel), bytes);
    }
    const apk = path.join(dir, 'x.apk');
    assert.equal(zipAdd(apk, src, ['lib', 'classes.dex'], { level: 0 }), 2);
    assert.equal(zipAdd(apk, src, ['assets'], { level: 0, include: ['*.rscz'] }), 1);
    assert.equal(zipAdd(apk, src, ['assets'], { level: 1, exclude: ['*.rscz'] }), 2);
    assert.equal(zipAdd(apk, src, ['assets'], { level: 0, include: ['*.nothing'] }), 0);
    // a replaced file keeps one entry
    assert.equal(zipAdd(apk, src, ['classes.dex'], { level: 0 }), 1);
    const out = path.join(dir, 'out');
    unzipTo(apk, out, { exclude: ['lib/*'] });
    for (const [rel, bytes] of Object.entries(files)) {
      if (rel.startsWith('lib/')) assert.equal(fs.existsSync(path.join(out, rel)), false, rel);
      else assert.deepEqual(fs.readFileSync(path.join(out, rel)), bytes, rel);
    }
    assert.deepEqual(unzipEntry(apk, 'lib/arm64-v8a/libnn.so'), files['lib/arm64-v8a/libnn.so']);
    if (infoZip) {
      execFileSync('unzip', ['-tq', apk]);
      const listing = execFileSync('unzip', ['-Z', '-v', apk], { encoding: 'utf8' });
      const method = (name: string) => new RegExp(`${name.replace(/[.*]/g, '\\$&')}[\\s\\S]*?compression method:\\s+(\\w+)`).exec(listing)?.[1];
      assert.equal(method('classes.dex'), 'none');
      assert.equal(method('assets/nn/a/page.rscz'), 'none');
      assert.equal(method('assets/nn/a/x.js'), 'deflated');
      assert.equal((listing.match(/^Central directory entry #/gm) ?? []).length, 5);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unzipTo refuses an entry that leaves the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-zip-'));
  try {
    fs.mkdirSync(path.join(dir, 'a'));
    fs.writeFileSync(path.join(dir, 'evil'), 'x');
    const zip = path.join(dir, 'z.zip');
    zipAdd(zip, path.join(dir, 'a'), ['../evil'], { level: 0 });
    assert.throws(() => unzipTo(zip, path.join(dir, 'out')), /leaves the folder/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

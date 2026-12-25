// review-2 #11: a package's archive (.aar, zipped .xcframework, the exported .ipa)
// unpacks only inside its folder. macOS unzip / ditto already drop `../` and absolute entry names and refuse to write
// through a link the archive made (checked by hand, report §11); what they keep is a symlink entry pointing out of the
// folder (`res -> /Users/me/.ssh`), which the build would then read (aapt2, the .app's copy).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { assertNoEscapingLinks } from '../../compiler/safe-path.ts';
import { fetchAar } from '../android/artifacts.ts';
import { fetchXcframework } from '../ios/package-binaries.ts';
import { macOnly } from './host.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-archives-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A zip of `tree` (files; `->target` makes a symlink), stored symlinks as links (zip -y). */
function zipOf(name: string, tree: Record<string, string>): { file: string; sha256: string } {
  const src = path.join(tmp, `${name}-src`);
  for (const [rel, v] of Object.entries(tree)) {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    if (v.startsWith('->')) fs.symlinkSync(v.slice(2), path.join(src, rel)); else fs.writeFileSync(path.join(src, rel), v);
  }
  const file = path.join(tmp, `${name}.zip`);
  execFileSync('zip', ['-qry', file, '.'], { cwd: src });
  return { file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
}

const outside = path.join(tmp, 'outside');
fs.mkdirSync(outside);
fs.writeFileSync(path.join(outside, 'secret.xml'), '<secret/>');

test('#11 fetchAar: an .aar whose res/ links out of it is refused', async () => {
  const aar = zipOf('evil-aar', { 'classes.jar': 'jar', 'AndroidManifest.xml': '<manifest/>', res: `->${outside}` });
  // Some macOS unzip versions reject the symlink before our check can run. Exercise both layers.
  assert.throws(() => assertNoEscapingLinks(path.join(tmp, 'evil-aar-src')), /res links out of the archive/);
  const cache = path.join(tmp, 'aars');
  await assert.rejects(fetchAar({ name: 'evil.aar', file: aar.file, sha256: aar.sha256 }, cache, 'pkg'), (err: NodeJS.ErrnoException & { stderr?: Buffer }) =>
    /res links out of the archive/.test(err.message) ||
    (process.platform === 'darwin' && err.message.startsWith('Command failed: unzip ') && err.stderr?.toString().trim() === 'symlink error: Permission denied'));
  assert.ok(!fs.existsSync(path.join(cache, 'evil')), 'no rejected archive in the cache');
  const good = zipOf('good-aar', { 'classes.jar': 'jar', 'res/values/v.xml': '<resources/>', 'jni/arm64-v8a/a.so': 'so', 'jni/x': '->arm64-v8a/a.so' });
  const parts = await fetchAar({ name: 'good.aar', file: good.file, sha256: good.sha256 }, path.join(tmp, 'aars'), 'pkg');
  assert.ok(parts.res && parts.jars.length === 1, 'a link inside the archive is fine');
});

test('#11 fetchXcframework: a zipped .xcframework with a link out of it is refused; Versions/Current links are fine', { skip: macOnly }, async () => {
  const evil = zipOf('evil-xcf', { 'K.xcframework/Info.plist': '<plist/>', 'K.xcframework/ios-arm64/K.framework/K': 'bin', 'K.xcframework/ios-arm64/K.framework/leak': `->${outside}/secret.xml` });
  await assert.rejects(fetchXcframework({ name: 'K.xcframework.zip', file: evil.file, sha256: evil.sha256 } as never, path.join(tmp, 'ios'), 'pkg'), /links out of the archive/);
  const good = zipOf('good-xcf', { 'M.xcframework/Info.plist': '<plist/>', 'M.xcframework/macos/M.framework/Versions/A/M': 'bin', 'M.xcframework/macos/M.framework/Versions/Current': '->A', 'M.xcframework/macos/M.framework/M': '->Versions/Current/M' });
  assert.match(await fetchXcframework({ name: 'M.xcframework.zip', file: good.file, sha256: good.sha256 } as never, path.join(tmp, 'ios'), 'pkg'), /M\.xcframework$/);
});

test('antigravity-security M12 pickSlice: an Info.plist slice path out of the .xcframework, or a name with a path, is refused', { skip: macOnly }, async () => {
  const { pickSlice } = await import('../ios/package-binaries.ts');
  const plist = (LibraryIdentifier: string, LibraryPath: string) => {
    const xcf = fs.mkdtempSync(path.join(tmp, 'plist-')) + '/K.xcframework';
    fs.mkdirSync(xcf, { recursive: true });
    fs.writeFileSync(path.join(xcf, 'Info.json'), JSON.stringify({ AvailableLibraries: [{ LibraryIdentifier, LibraryPath, SupportedPlatform: 'ios', SupportedArchitectures: ['arm64'] }] }));
    execFileSync('plutil', ['-convert', 'xml1', '-o', path.join(xcf, 'Info.plist'), path.join(xcf, 'Info.json')]);
    return xcf;
  };
  for (const [id, lib] of [['ios-arm64', '../../../../etc/libevil.a'], ['../../..', 'libevil.a'], ['ios-arm64', 'x/../libk.a']]) {
    assert.throws(() => pickSlice(plist(id, lib), 'device', 'pkg'), /pkg: K\.xcframework/, `${id} ${lib}`);
  }
  assert.equal(pickSlice(plist('ios-arm64', 'libKit.a'), 'device', 'pkg').name, 'Kit');
});

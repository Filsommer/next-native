// `npm pack` of @next-native/push (package.json prepack / postpack). Not in the package. The README's links to the
// repository (the push guide, next-native's package) point at GitHub in the tarball (bin/pack.mjs of next-native
// relinks the same way); postpack restores the README and any peer range changed for packing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { relink } from '../../next-native/bin/pack.mjs';

const pkg = fileURLToPath(new URL('../', import.meta.url));
const readme = path.join(pkg, 'README.md');
const saved = path.join(pkg, '.README.md.pack-orig');
const manifest = path.join(pkg, 'package.json');
const original = path.join(pkg, '.package.json.pack-orig');

if (process.argv[2] === 'prepublishOnly') {
  throw new Error('Publish the reviewed @next-native/push tarball after verifying @next-native/core on npm.');
}
if (process.argv[2] === 'prepack') {
  if (!fs.existsSync(saved)) fs.copyFileSync(readme, saved);
  const text = fs.readFileSync(saved, 'utf8');
  fs.writeFileSync(readme, relink(text, 'packages/push/README.md', 'README.md', () => null));
  const meta = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const peer = meta.version.includes('-') ? meta.version : '^' + meta.version;
  if (meta.peerDependencies['@next-native/core'] !== peer) {
    if (!fs.existsSync(original)) fs.copyFileSync(manifest, original);
    meta.peerDependencies['@next-native/core'] = peer;
    fs.writeFileSync(manifest, JSON.stringify(meta, null, 2) + '\n');
  }
} else if (process.argv[2] === 'postpack') {
  if (fs.existsSync(original)) fs.renameSync(original, manifest);
  if (fs.existsSync(saved)) fs.renameSync(saved, readme);
} else {
  console.error('usage: node scripts/pack.mjs prepack | postpack');
  process.exit(2);
}

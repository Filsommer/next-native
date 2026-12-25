// contrarian-review-merge-2 / js (outside track 9): clientManifestFiles keeps a release build's list of
// `*_client-reference-manifest.js` files in the process (keyed by .next/BUILD_ID and server/app): a release buildBundle
// walks .next/server/app several times (bundle.ts, next-output.ts, each readClientManifests; the Shop's has 2,351
// entries). The list must follow a new `next build` in the same process (`next-native build` runs it, then the bundle)
// and is never kept in dev.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/client-manifest-files.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { clientManifestFiles } from '../module-map.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-manifest-files-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (rel: string, text = '') => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const names = (mode: 'release' | 'dev') => clientManifestFiles(dir, mode).map((f) => path.relative(dir, f));
const later = () => new Promise((r) => setTimeout(r, 20)); // (a later mtime)

test('a release build\'s list follows the next `next build`; dev reads the folder each time', async () => {
  put('.next/BUILD_ID', 'one');
  put('.next/server/app/page_client-reference-manifest.js');
  put('.next/server/app/a/b/page_client-reference-manifest.js');
  assert.deepEqual(names('release'), ['.next/server/app/a/b/page_client-reference-manifest.js', '.next/server/app/page_client-reference-manifest.js']);
  const list = clientManifestFiles(dir, 'release');
  list.pop(); // a caller's change is its own
  assert.equal(names('release').length, 2);
  // the next build: new routes deep in existing folders, a route gone, BUILD_ID rewritten
  await later();
  put('.next/server/app/a/b/c/page_client-reference-manifest.js');
  fs.rmSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'));
  put('.next/BUILD_ID', 'two');
  assert.deepEqual(names('release'), ['.next/server/app/a/b/c/page_client-reference-manifest.js', '.next/server/app/a/b/page_client-reference-manifest.js']);
  // dev: next dev adds a route's manifest when it compiles the route
  put('.next/dev/server/app/page_client-reference-manifest.js');
  assert.equal(names('dev').length, 1);
  put('.next/dev/server/app/x/y/page_client-reference-manifest.js');
  assert.equal(names('dev').length, 2);
});

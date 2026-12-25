// sec-cli-devserver (review-2 #17): the public deployment manifest (`/_next/static/nn/<key>/<platform>.json`) listed
// every env value clientEnv defines (next.config `env`, NEXT_PUBLIC_* of the build machine) by name with a 48-bit hash of
// its value, also those no client file inlines: their names and a brute-forceable hash went public. Now only values the
// deployment's own client files carry (public anyway) are listed: `next-native build`'s skew warning compares those.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/ota-public-env.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { deploymentInfo } from '../ota.ts';
import type { Routing } from '../routing.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ope-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('the deployment manifest names only the env values its client files inline', () => {
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"ope","private":true}\n');
  const dir = path.join(tmp, 'bundle');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'islands.js'), 'fetch("https://api.example.com/x");');
  const info = deploymentInfo({ projectDir: tmp, dir, key: 'k1', pinnable: false, routing: { pages: [] } as unknown as Routing, env: {
    'process.env.NEXT_PUBLIC_API': '"https://api.example.com"',
    'process.env.INTERNAL_DB_HOST': '"db.internal.corp"', // next.config env no client code reads
    'process.env.NEXT_PUBLIC_UNUSED': '"staging"',
  } });
  assert.deepEqual(Object.keys(info.publicEnv), ['NEXT_PUBLIC_API']);
});

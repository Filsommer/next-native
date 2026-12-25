// sec-cli-devserver (review-2 #17): the app's .env files are loaded into process.env only while next.config / the client
// env are read (withAppEnv), then the CLI's environment is put back. Two overlapping loads (`check` reads dev and release;
// the companion and the islands build ask at once) left the first load's server-only values in process.env for good: the
// second load's snapshot was taken while the first's values were in, and it restored that snapshot last.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/app-env-leak.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clientEnv } from '../next-config.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ael-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('overlapping .env loads leave no server-only value in process.env', async () => {
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'));
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"ael","private":true}\n');
  fs.writeFileSync(path.join(tmp, '.env'), 'AEL_SERVER_SECRET=s3cret\nNEXT_PUBLIC_AEL=pub\n');
  assert.equal(process.env.AEL_SERVER_SECRET, undefined);
  const [dev, release] = await Promise.all([clientEnv(tmp, 'dev'), clientEnv(tmp, 'release', { recorded: false })]);
  assert.equal(dev['process.env.NEXT_PUBLIC_AEL'], '"pub"');
  assert.equal(release['process.env.NEXT_PUBLIC_AEL'], '"pub"');
  assert.equal(process.env.AEL_SERVER_SECRET, undefined, 'a server-only .env value stayed in the CLI process environment');
  assert.equal(process.env.NEXT_PUBLIC_AEL, undefined);
});

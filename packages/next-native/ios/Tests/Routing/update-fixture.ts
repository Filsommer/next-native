// Regenerates ios/Tests/Routing/routing.json from the demo (after `next build`) and test-fixtures/routing,
// what src/compiler/test/routing.test.ts checks it against. Usage (from packages/next-native):
//   node --experimental-strip-types --no-warnings ios/Tests/Routing/update-fixture.ts [synthetic]
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildRouting } from '../../../src/compiler/routing.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const file = here('./routing.json');
const fixture = JSON.parse(fs.readFileSync(file, 'utf8'));
if (process.argv[2] !== 'synthetic') fixture.demo = await buildRouting(here('../../../../../apps/demo/'), 'release');
fixture.synthetic = await buildRouting(here('../../../src/compiler/test-fixtures/routing/'), 'dev');
fs.writeFileSync(file, JSON.stringify(fixture, null, 1) + '\n');

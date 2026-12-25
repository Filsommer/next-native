// A checkout's TypeScript under node_modules (a pnpm copy of a `file:` checkout), where Node refuses to strip types
// (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING): this hook strips the package's own .ts files itself with the same
// transform (module.stripTypeScriptTypes). A packed package is JavaScript (bin/pack.mjs) and never loads this file
// (it is not in the tarball); a checkout or a `file:` link (its real path is outside node_modules) needs none.
import module from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url).href;

if (root.includes('/node_modules/')) {
  if (!module.registerHooks || !module.stripTypeScriptTypes) {
    console.error(`next-native: Node ${process.versions.node} cannot run a next-native checkout copied under node_modules (module.registerHooks needs Node ≥ 22.15): nvm install --lts && nvm alias default lts/*, or install the packed package (npm pack)`);
    process.exit(1);
  }
  module.registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith(root)) {
        const file = fileURLToPath(new URL(url).href.split(/[?#]/)[0]);
        if (file.endsWith('.ts') && !file.slice(fileURLToPath(root).length).includes('node_modules')) {
          return { format: 'module', source: module.stripTypeScriptTypes(fs.readFileSync(file, 'utf8')), shortCircuit: true };
        }
      }
      return nextLoad(url, context);
    },
  });
}

import path from 'node:path';
import { build } from 'rolldown';
import { guardedAwaits } from '../../app-babel.ts';
import { reconcilerEdits } from '../../islands.ts';

// Bundle the same isolated fixture for Node, JavaScriptCore and Hermes. Only the
// provider file is lowered, as in an iOS build with an imported async dependency.
export async function bundle(file: string, mode: string, ios: boolean) {
  const dir = import.meta.dirname;
  const guarded = new Map([[path.join(dir, 'provider.js'), ['document.createElement']]]);
  await build({
    input: path.join(dir, 'stress.js'), platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': JSON.stringify(mode), NATIVE_AWAIT_GUARDED: String(!ios) } },
    plugins: [reconcilerEdits(), ...(ios ? [guardedAwaits(dir, guarded)] : [])],
    output: {
      format: 'iife', file, minify: mode === 'production',
      banner: `globalThis.console ||= { warn() {}, error: print, log: print };
globalThis.queueMicrotask ||= fn => Promise.resolve().then(fn);
globalThis.setImmediate ||= queueMicrotask;`,
    },
  });
}

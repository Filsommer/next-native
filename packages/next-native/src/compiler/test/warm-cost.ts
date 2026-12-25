// warm-cost.ts <project dir> <warm runs> [<reference package dir>] [--islands]: buildBundle's warm cost for bundle.test.ts's
// guard (--islands: buildIslands' release build, islands.test.ts' guard), in a clean process (run it with node --expose-gc). Each compiler builds the project once cold, then `runs` times warm,
// the two compilers alternating (this tree's and, given, another tree's packages/next-native: the merge base's), a full
// GC before each build (with --expose-gc). Prints one JSON line {"main": [G…], "process": [G…], "refMain": […], "refProcess": […]}: the JS
// main thread's retired instructions (thread.c; empty without Node's headers) and the whole process's (work.c) per warm build. The main thread's
// count does not grow with host load (the process's does: the thread pools spin), but it moves ~±2.5 % from one process
// to the next with both compilers alike, so the guard compares the two in the same process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildBundle, buildIslands, type BundleOptions, type IslandsOptions } from '../index.ts';
import { cost, threadRetired } from './work.ts';

type Compiler = { buildBundle: (o: BundleOptions) => Promise<unknown>; buildIslands: (o: IslandsOptions) => Promise<unknown> };
const args = process.argv.slice(2);
const islands = args.includes('--islands');
const [projectDir, runs = '5', refDir] = args.filter((a) => a !== '--islands');
/** one release build of `projectDir` into `outDir` by `c` (the islands build: its entry file in `outDir`) */
const builder = (c: Compiler) => (outDir: string) => islands
  ? c.buildIslands({ projectDir, outFile: path.join(outDir, 'islands.js'), mode: 'release' })
  : c.buildBundle({ projectDir, outDir, mode: 'release' });
type Build = ReturnType<typeof builder>;
const gc = (globalThis as { gc?: () => void }).gc;
const out = { main: [] as number[], process: [] as number[], refMain: [] as number[], refProcess: [] as number[] };
// without the addon (no Node headers beside this Node) only the process counts are measured; without --expose-gc no GC
const thread = threadRetired() !== null;
const arms: { build: Build; main: number[]; process: number[]; outDir: string }[] = [
  { build: builder({ buildBundle, buildIslands }), main: out.main, process: out.process, outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'nn-warm-cost-')) },
];
if (refDir) {
  const ref = await import(pathToFileURL(path.join(refDir, 'src/compiler/index.ts')).href) as Compiler;
  arms.push({ build: builder(ref), main: out.refMain, process: out.refProcess, outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'nn-warm-cost-ref-')) });
}
try {
  for (const a of arms) await a.build(a.outDir);
  for (let i = 0; i < Number(runs); i++) {
    for (const a of i % 2 ? [...arms].reverse() : arms) {
      gc?.(); gc?.();
      const t = thread ? threadRetired()! : 0;
      const c = await cost(() => a.build(a.outDir));
      if (thread) a.main.push((threadRetired()! - t) / 1e9);
      a.process.push(c.instructions / 1e9);
    }
  }
} finally {
  for (const a of arms) fs.rmSync(a.outDir, { recursive: true, force: true });
}
console.log(JSON.stringify(out));

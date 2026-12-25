// Next's code frames for errors of the islands runtime. The dev shells
// forward those errors to Next's overlay (NNDevErrorWeb), whose frames point at the dev bundle
// (`next-native://islands.js`, a Fast Refresh patch `next-native://hot-update-<n>.js`); Next's server cannot map them.
// The overlay page asks here instead (its fetch of `/__nextjs_original-stack-frames`, routed by the page script): the
// bundle's source map (Rolldown's, `<islands.js>.map`) gives the app's file, line and column, and Next's own
// `getOriginalCodeFrame` the code frame, so the overlay shows what Chrome shows for its own throw. A web island's
// frames (its dev page's script, which the page names `next-native://web/islands.js`: runtime/webview/island.js
// `fail`) map through that page's map the same way. Other frames go to next dev as they would have.
import fs from 'node:fs';
import { createRequire, SourceMap } from 'node:module';
import path from 'node:path';
import { appFetch } from '../../compiler/next-config.ts';
import { pkgDir } from '../project.ts';
import { projectFile } from './contain.ts';

interface Frame { file?: string | null; methodName?: string; line1?: number | null; column1?: number | null; arguments?: string[] }
type Settled = { status: 'fulfilled'; value: unknown } | { status: 'rejected'; reason: string };

const BUNDLE = 'next-native://islands.js';
/** the bundle's name in frames of its Hermes bytecode compiled on Windows (islands-bytecode.ts: no `:` in file names) */
const BUNDLE_WIN = 'islands.js';
const PATCH = 'next-native://hot-update';
/** the dev web islands page's script, as its errors name it (island.js `fail`) */
const WEB = 'next-native://web/islands.js';
/** Frames of the engine's own code (Hermes's InternalBytecode.js, JavaScriptCore's [native code]): ignore-listed, as
 *  Chrome's native frames are. */
const ENGINE = /^(InternalBytecode\.js|\[native code\]|native)$/;

export class StackFrames {
  private maps = new Map<string, { mtime: number; map: SourceMap; dir: string }>();
  private patches = new Map<string, SourceMap | undefined>();
  private patchCount = 0;
  private next?: { getOriginalCodeFrame(frame: { line1: number; column1?: number }, source: string, o: { colors: boolean; maxWidth?: number }): string | null; DEVTOOLS_CODE_FRAME_MAX_WIDTH?: number };

  private o: { projectDir: string; islandsFile: string; nextOrigin: string };
  constructor(o: StackFrames['o']) { this.o = o; }

  /** A Fast Refresh patch's map → the name the shells evaluate it under (its frames' file); the last 100 are kept. */
  addPatch(map: string | undefined): string {
    const url = `${PATCH}-${++this.patchCount}.js`;
    this.patches.set(url, map ? new SourceMap(JSON.parse(map)) : undefined);
    if (this.patches.size > 100) this.patches.delete(this.patches.keys().next().value!);
    return url;
  }

  /** Next's request body (`{frames, isServer, …}`) → its answer, one settled result per frame. */
  async resolve(body: string): Promise<Settled[]> {
    const request = JSON.parse(body) as { frames?: Frame[] };
    const frames = request.frames ?? [];
    const ours = frames.map((f) => f.file === BUNDLE || f.file === BUNDLE_WIN || f.file === WEB || !!f.file?.startsWith(PATCH) || ENGINE.test(f.file ?? ''));
    const theirs = frames.filter((_, i) => !ours[i]);
    const next = theirs.length ? await this.fromNext({ ...request, frames: theirs }) : [];
    let k = 0;
    return Promise.all(frames.map((f, i) => (ours[i] ? this.map(f) : next[k++] ?? { status: 'rejected', reason: 'no answer from next dev' })));
  }

  private async map(f: Frame): Promise<Settled> {
    const patch = f.file?.startsWith(PATCH) ? this.patches.get(f.file) : undefined;
    const web = path.join(path.dirname(this.o.islandsFile), 'web-islands', 'web', 'islands.js'); // companion.ts webDir
    const sm = f.file === BUNDLE || f.file === BUNDLE_WIN ? this.bundleMap(this.o.islandsFile) : f.file === WEB ? this.bundleMap(web)
      : patch && { map: patch, dir: path.dirname(this.o.islandsFile) };
    const found = sm && f.line1 ? sm.map.findOrigin(f.line1, f.column1 ?? 1) : undefined;
    const origin = found && 'fileName' in found ? (found as { fileName: string; lineNumber: number; columnNumber: number }) : undefined;
    if (!sm || !origin?.fileName) {
      return { status: 'fulfilled', value: { originalStackFrame: { ...frame(f), ignored: true }, originalCodeFrame: null } };
    }
    const file = origin.fileName.startsWith('file://') ? new URL(origin.fileName).pathname : path.resolve(sm.dir, origin.fileName);
    // as Next: library and next-native runtime frames are ignored (collapsed), no code frame
    // (and no code frame of a file outside the app and its workspace packages)
    const ignored = file.includes(`${path.sep}node_modules${path.sep}`) || file.startsWith(path.resolve(pkgDir) + path.sep) || !projectFile(this.o.projectDir, file);
    const original = { ...frame(f), file: path.relative(this.o.projectDir, file), line1: origin.lineNumber, column1: origin.columnNumber, ignored };
    let code: string | null = null;
    if (!ignored) {
      try { code = await this.renderCodeFrame(original, fs.readFileSync(file, 'utf8')); } catch { code = null; }
    }
    return { status: 'fulfilled', value: { originalStackFrame: original, originalCodeFrame: code } };
  }

  /** A bundle's map (`<bundle>.map`), read again when it changed. */
  private bundleMap(bundle: string) {
    const file = bundle + '.map';
    const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (mtime === undefined) return undefined;
    let m = this.maps.get(file);
    if (m?.mtime !== mtime) this.maps.set(file, (m = { mtime, map: new SourceMap(JSON.parse(fs.readFileSync(file, 'utf8'))), dir: path.dirname(file) }));
    return m;
  }

  /** Next's own code frame (ANSI colours, the overlay's width), from the app's `next` (its SWC bindings render it:
   *  loaded on the first error, ~20 ms). */
  private async renderCodeFrame(f: { line1: number; column1?: number }, source: string): Promise<string | null> {
    if (!this.next) {
      const req = createRequire(path.join(this.o.projectDir, 'package.json'));
      await (req('next/dist/build/swc/index.js') as { loadBindings(): Promise<unknown> }).loadBindings();
      this.next = req('next/dist/next-devtools/server/shared.js') as StackFrames['next'];
    }
    return this.next!.getOriginalCodeFrame(f, source, { colors: true, maxWidth: this.next!.DEVTOOLS_CODE_FRAME_MAX_WIDTH });
  }

  private async fromNext(request: object): Promise<Settled[]> {
    try {
      const r = await appFetch(`${this.o.nextOrigin}/__nextjs_original-stack-frames`, { method: 'POST', body: JSON.stringify(request) });
      if (r.ok && r.status !== 204) return (await r.json()) as Settled[];
      return [];
    } catch {
      return [];
    }
  }
}

function frame(f: Frame) {
  return { arguments: f.arguments ?? [], file: f.file ?? null, line1: f.line1 ?? null, column1: f.column1 ?? null, ignored: false, methodName: f.methodName ?? '<unknown>' };
}

// The Android dev islands as Hermes bytecode. The dev bundle is ~7 MB
// of unminified source; Hermes compiled it on the device at each launch and each islands reload (4.4 s on a Redmi 15C,
// 8-11 s on the pool emulator, over a minute when the emulator is starved), while hermesc compiles it on this Mac in
// about 2 s. The shell names its engine (`/__nn/islands.js?engine=hermes <version>`): only the same Hermes gets
// bytecode, any other shell the source. -O0 keeps the bundle's lines and columns (error frames map through its source
// map as before) and the input is named `next-native://islands.js`, the URL the source is evaluated under (on Windows,
// whose file names cannot hold `:`, plain `islands.js`: stack-frames.ts maps both names).
// hermesc cannot emit the debug info Hermes's debugger needs (scopes, the source text): when a debugger attaches, the
// session serves the source again (companion.ts `/devtools/js`).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface IslandsBytecode {
  /** The engine name a shell must send to get bytecode (`hermes <version>`, NNJSEngine.engineName). */
  engine: string;
  /** The bytecode of `code`, or null (hermesc failed: the source is served; said once per failure). One compile per
   *  content: a second call with the same code shares it, and the last one is kept on disk for the next session. */
  compile(code: string | Buffer): Promise<Buffer | null>;
}

/** `hermesc()` resolves the compiler (the Hermes download the Android build uses); `dir` holds its input and output. */
export function islandsBytecode(o: {
  engine: string;
  hermesc: () => Promise<string>;
  run: (cmd: string, args: string[], opts: { cwd: string }) => Promise<unknown>;
  dir: string;
  warn: (message: string) => void;
  /** Said after the session's first compile. */
  note: (message: string) => void;
  /** (tests) the host, default process.platform */
  platform?: NodeJS.Platform;
}): IslandsBytecode {
  // hermesc names the frames after its input, read relative to cwd
  const name = (o.platform ?? process.platform) === 'win32' ? 'islands.js' : 'next-native://islands.js';
  let last: { key: string; out: Promise<Buffer | null> } | null = null;
  let first = true;
  return {
    engine: o.engine,
    compile(code) {
      const key = createHash('sha256').update(code).digest('hex');
      if (last?.key === key) return last.out;
      const out = (async () => {
        // the last compile is kept for the next session (it starts from the last session's islands bundle)
        const kept = path.join(o.dir, 'islands.hbc');
        const stamp = `${o.engine}\n${key}`;
        try {
          if (fs.readFileSync(`${kept}.key`, 'utf8') === stamp) return fs.readFileSync(kept);
        } catch {}
        const t0 = performance.now();
        const cwd = path.join(o.dir, key.slice(0, 16)); // (one per content: a rebuild's compile may overlap this one)
        const input = path.join(cwd, name);
        const hbc = path.join(cwd, 'islands.hbc');
        try {
          fs.mkdirSync(path.dirname(input), { recursive: true });
          fs.writeFileSync(input, code);
          await o.run(await o.hermesc(), ['-emit-binary', '-O0', '-g', '-w', '-Xes6-block-scoping', '-Xasync-generators', '-out', hbc, name], { cwd });
          const bytes = fs.readFileSync(hbc);
          if (first) o.note(`islands as Hermes bytecode in ${Math.round(performance.now() - t0)} ms (${(bytes.length / 1e6).toFixed(1)} MB)`);
          first = false;
          fs.renameSync(hbc, kept);
          fs.writeFileSync(`${kept}.key`, stamp);
          return bytes;
        } catch (e) {
          o.warn(`islands bytecode: ${(e as Error).message.split('\n').find((l) => l.includes('error:')) ?? (e as Error).message.split('\n')[0]} (the shell compiles the source)`);
          return null;
        } finally {
          // never throws: an input it could not write (a file in cwd's path: Node 22's rmSync says ENOTDIR) serves
          // the source as above
          try {
            fs.rmSync(cwd, { recursive: true, force: true });
          } catch {}
        }
      })();
      last = { key, out };
      return out;
    },
  };
}

// The app's own Kotlin (native modules and overrides, the Kotlin side), the twin of
// ios/native-inputs.ts: `<project>/native/android/**/*.kt` (user modules), `packages/next-native/modules/*/android/*.kt`
// (framework modules) and `<name>.android.kt` beside a client component (overrides), plus the generated NNGenerated.kt.
// They compile into the shell's app layer (build-direct.mjs NN_EXTRA_KOTLIN; in `dev android` through the persistent
// compile JVM).
//
// NNGenerated.kt (src/compiler/native.ts) carries the module table (the Kotlin `NNModule` classes the runtime
// registers), the hash of those sources (the dev client sends it in its hello, so `dev android` and its measurements
// can tell the relaunched shell from the one before) and the file lists.
import fs from 'node:fs';
import path from 'node:path';
import { loadCompiler, type Compiler } from '../compiler.ts';
import { pkgDir, type Project } from '../project.ts';
import { writeIfChanged } from '../ios/native-inputs.ts';

const SKIP = new Set(['node_modules']);

function ktFiles(dir: string, recursive: boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => e.isFile() && e.name.endsWith('.kt'))
    .map((e) => path.join(e.parentPath, e.name));
}

function overrideFiles(projectDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.android.kt')) out.push(p);
    }
  };
  walk(projectDir);
  return out;
}

/** Where the app's Kotlin lives (watched by `dev android`). */
export function androidNativeFiles(p: Project): string[] {
  const modules = path.join(pkgDir, 'modules');
  return [...new Set([
    ...(fs.existsSync(modules) ? fs.readdirSync(modules).flatMap((m) => ktFiles(path.join(modules, m, 'android'), false)) : []),
    ...ktFiles(path.join(p.dir, 'native', 'android'), true),
    ...overrideFiles(p.dir),
  ])].sort();
}

/** `.next-native/android/generated/NNGenerated.kt` (written only when its content changes: the compiler's
 *  discoverNativeAndroid + generateAndroidRegistration, so the module table, NATIVE_HASH and the source lists come from
 *  one generator for `build android` and `dev android`), then every app Kotlin file for the build (absolute paths,
 *  NNGenerated.kt first). */
export async function generateAndroidRegistration(p: Project, compiler?: Compiler): Promise<string[]> {
  const c = compiler ?? (await loadCompiler());
  const d = await c.discoverNativeAndroid(p.dir, p.nativeUse);
  const file = path.join(p.out, 'android', 'generated', 'NNGenerated.kt');
  writeIfChanged(file, c.generateAndroidRegistration(d));
  return [file, ...d.kotlinFiles];
}

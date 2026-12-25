// Pinned Maven artifacts for the Android shell, no Gradle: each one downloaded once (or taken from a package's own
// file), checked against its SHA-256 and kept in the shared Android cache as a classes jar (fetchArtifacts: an `.aar`
// gives its classes.jar; the Lottie splash) or, for packages' `.aar`s, unpacked whole (fetchAar: classes.jar and libs/,
// res/, AndroidManifest.xml, proguard.txt, jni/, assets/ — SPEC §4.9.1). Used by the Lottie splash (lottie.ts) and by
// packages with native code (native-packages.ts, `android.maven`).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertNoEscapingLinks } from '../../compiler/safe-path.ts';
import { download } from '../../../android/scripts/download.mjs';
import { unzipEntry, unzipTo } from '../../../android/scripts/zip.mjs';

// Windows has no unzip: android/scripts/zip.mjs
const WIN = process.platform === 'win32';

export interface Artifact { name: string; url?: string; file?: string; sha256: string }

/** The bytes of an artifact, downloaded or read, checked against its SHA-256. */
async function artifactBytes(a: Artifact, label: string): Promise<Buffer> {
  let bytes: Buffer;
  if (a.file) bytes = fs.readFileSync(a.file);
  else {
    bytes = await download(a.url!).catch((e: Error) => { throw new Error(`${label}: downloading ${a.url}: ${e.message}`, { cause: e }); });
  }
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== a.sha256) throw new Error(`${label}: ${a.name}: checksum mismatch (${a.url ?? a.file}): pinned ${a.sha256}, got ${got}`);
  return bytes;
}

export interface AarParts {
  /** classes.jar and libs/*.jar */
  jars: string[];
  res: string | null;
  manifest: string | null;
  proguard: string | null;
  /** jni/ with <abi>/*.so */
  jni: string | null;
  assets: string | null;
}

/** A package's `.aar` unpacked under `dir` (once; checked against its SHA-256), its parts. */
export async function fetchAar(a: Artifact, dir: string, label: string): Promise<AarParts> {
  const out = path.join(dir, a.name.replace(/\.aar$/, ''));
  if (!fs.existsSync(path.join(out, '.ok'))) {
    const bytes = await artifactBytes(a, label);
    const tmp = `${out}.${process.pid}.tmp`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'x.aar'), bytes);
    if (WIN) unzipTo(path.join(tmp, 'x.aar'), tmp);
    else execFileSync('unzip', ['-q', '-o', path.join(tmp, 'x.aar'), '-d', tmp], { stdio: 'pipe' });
    fs.rmSync(path.join(tmp, 'x.aar'));
    try { assertNoEscapingLinks(tmp); } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error(`${label}: ${a.name}: ${(e as Error).message}`); }
    fs.writeFileSync(path.join(tmp, '.ok'), `${a.url ?? a.file}\n`);
    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(tmp, out);
  }
  const has = (rel: string) => { const p = path.join(out, rel); return fs.existsSync(p) && (!fs.statSync(p).isDirectory() || fs.readdirSync(p, { recursive: true }).length > 0) ? p : null; };
  const libs = has('libs') ? fs.readdirSync(path.join(out, 'libs')).filter((f) => f.endsWith('.jar')).sort().map((f) => path.join(out, 'libs', f)) : [];
  const resDir = has('res');
  return {
    jars: [...(has('classes.jar') ? [path.join(out, 'classes.jar')] : []), ...libs],
    // a res folder with files (some aars ship empty value folders only)
    res: resDir && (fs.readdirSync(resDir, { recursive: true, withFileTypes: true }) as fs.Dirent[]).some((e) => e.isFile()) ? resDir : null,
    manifest: has('AndroidManifest.xml'), proguard: has('proguard.txt'), jni: has('jni'), assets: has('assets'),
  };
}

/** The classes jars of `artifacts` under `dir` (fetched / extracted when missing); `label` prefixes errors. */
export async function fetchArtifacts(artifacts: Artifact[], dir: string, label: string): Promise<string[]> {
  fs.mkdirSync(dir, { recursive: true });
  const jars: string[] = [];
  for (const a of artifacts) {
    const jar = path.join(dir, a.name.replace(/\.aar$/, '.classes.jar'));
    if (!fs.existsSync(jar)) {
      const bytes = await artifactBytes(a, label);
      const tmp = `${jar}.${process.pid}.tmp`;
      if (a.name.endsWith('.aar')) {
        fs.writeFileSync(`${tmp}.aar`, bytes);
        fs.writeFileSync(tmp, WIN ? unzipEntry(`${tmp}.aar`, 'classes.jar') : execFileSync('unzip', ['-p', `${tmp}.aar`, 'classes.jar'], { maxBuffer: 64 << 20 }));
        fs.rmSync(`${tmp}.aar`);
      } else fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, jar);
    }
    jars.push(jar);
  }
  return jars;
}

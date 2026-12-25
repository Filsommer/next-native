#!/usr/bin/env node
// Pins firebase-messaging's runtime closure into native/android/artifacts.json (a maintainer step, run once per
// firebase-messaging version; apps never run Gradle). Gradle resolves the closure as an Android app's build would
// (conflict resolution, Kotlin multiplatform libraries' Android / JVM variants: build.gradle.kts); this script maps each
// artifact to its Maven URL (Google's Maven for androidx / com.google.android / com.google.firebase, Maven Central for
// the rest), checks that the URL serves the same bytes, and writes [{ url, sha256 }].
//
//   node scripts/resolve-android/resolve.mjs [--coords com.google.firebase:firebase-messaging:26.0.2] [--gradle <bin>]
//
// Left out: org.jetbrains.kotlin:kotlin-stdlib* (the shell links its own kotlin-stdlib, which is newer: kotlinc's).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../native/android/artifacts.json');
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const coords = arg('--coords') ?? 'com.google.firebase:firebase-messaging:26.0.2';
const gradle = arg('--gradle') ?? process.env.GRADLE ?? (() => {
  const dists = path.join(os.homedir(), '.gradle/wrapper/dists');
  const found = fs.existsSync(dists) ? fs.readdirSync(dists).filter((d) => /^gradle-9[\d.]*-bin$/.test(d)).sort().reverse()
    .flatMap((d) => fs.readdirSync(path.join(dists, d)).map((h) => path.join(dists, d, h, d.replace(/-bin$/, ''), 'bin/gradle'))).find((f) => fs.existsSync(f)) : null;
  if (!found) throw new Error('no Gradle 9 found: pass --gradle <path to bin/gradle>');
  return found;
})();
const home = path.join(os.tmpdir(), 'nn-push-resolve-gradle');
// The Gradle 9 distribution's gradle.bat launches this jar. Keep paths and coordinates out of cmd.exe.
const args = ['-q', '--no-daemon', '-g', home, '--project-cache-dir', path.join(home, 'project-cache'), '-p', here, `-Pcoords=${coords}`, 'closure'];
let command = gradle;
if (process.platform === 'win32' && !/\.exe$/i.test(gradle)) {
  const lib = path.resolve(path.dirname(gradle), '../lib');
  const jar = fs.existsSync(lib) && fs.readdirSync(lib).find((f) => /^gradle-gradle-cli-main-9\..*\.jar$/.test(f));
  if (!jar) throw new Error('pass --gradle <path to Gradle 9 bin/gradle.bat>');
  command = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java.exe') : 'java';
  args.unshift('-jar', path.join(lib, jar));
}
const text = execFileSync(command, args, { encoding: 'utf8', maxBuffer: 16 << 20 });
const GOOGLE = /^(androidx\.|com\.google\.android\.|com\.google\.firebase)/;
const seen = new Set();
const list = [];
for (const line of text.split(/\r?\n/)) {
  const m = /^ART (\S+):(\S+):(\S+) (.+)$/.exec(line);
  if (!m) continue;
  const [, group, name, version, file] = m;
  if (seen.has(file)) continue;
  seen.add(file);
  if (group === 'org.jetbrains.kotlin' && name.startsWith('kotlin-stdlib')) continue;
  const base = GOOGLE.test(group) ? 'https://dl.google.com/dl/android/maven2' : 'https://repo1.maven.org/maven2';
  // a Gradle module file's local name may differ from the published one (datastore-core-release.aar for
  // datastore-core-android-1.1.7.aar): the URL takes Maven's <name>-<version>.<ext>
  const local = path.basename(file);
  const published = local.startsWith(`${name}-${version}`) ? local : `${name}-${version}${path.extname(local)}`;
  const url = `${base}/${group.replace(/\./g, '/')}/${name}/${version}/${published}`;
  const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const got = createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
  if (got !== sha256) throw new Error(`${url}: the server's bytes differ from Gradle's (${got} vs ${sha256})`);
  list.push({ url, sha256 });
}
if (!list.length) throw new Error(`Gradle resolved no artifacts for ${coords}`);
list.sort((a, b) => a.url.localeCompare(b.url));
fs.writeFileSync(out, `${JSON.stringify(list, null, 2)}\n`);
console.log(`${coords}: ${list.length} artifacts → ${path.relative(process.cwd(), out)}`);

// The Android toolchain the Gradle-free build uses, found without running anything:
// SDK (build-tools, platform), NDK, a JDK ≥ 17, kotlinc + kotlin-stdlib (Android Studio's bundled compiler, or
// NN_KOTLINC / NN_KOTLIN_STDLIB), the debug keystore and bundletool (Google Maven jars in the Gradle cache, or
// NN_BUNDLETOOL_CP). Every path can be overridden by an environment variable; `next-native doctor` reports them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const exists = (p) => !!p && fs.existsSync(p);
const versionKey = (v) => v.split(/[.-]/).map((n) => n.padStart(8, '0')).join('.');
const newest = (dirs) => [...dirs].sort((a, b) => versionKey(path.basename(b)).localeCompare(versionKey(path.basename(a))));
const list = (dir) => (exists(dir) ? fs.readdirSync(dir).map((d) => path.join(dir, d)) : []);
const WIN = process.platform === 'win32';
/** A tool's file: on Windows `p.exe`, else `p.bat` / `p.cmd` (the SDK's d8 / apksigner, kotlinc), when one exists. */
export const tool = (p) => (!WIN || !p ? p : ['.exe', '.bat', '.cmd'].map((x) => p + x).find((f) => fs.existsSync(f)) ?? `${p}.exe`);

/**
 * fs.renameSync of a just-built file or folder into place, retried on Windows for up to 10 s on EPERM / EACCES / EBUSY:
 * an antivirus scan (Defender) or the search indexer briefly holds a file inside it open, which fails a rename there
 * (npm's graceful-fs retries the same way). Other hosts and other errors throw at once.
 */
export function renameInPlace(from, to, o = {}) {
  const { platform = process.platform, rename = fs.renameSync, limitMs = 10_000 } = o;
  const wait = o.wait ?? ((ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  for (let waited = 0, ms = 50; ; waited += ms, ms = Math.min(ms * 2, 1000)) {
    try {
      return rename(from, to);
    } catch (e) {
      if (platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || waited >= limitMs) throw e;
      wait(ms);
    }
  }
}

// Android Studio's install (its bundled kotlinc, JBR and profgen): macOS's app bundle, Windows' installer folder, or
// Linux's usual places (the tar.gz unpacked to /opt or ~, the snap, Toolbox); NN_ANDROID_STUDIO overrides. Its JBR is
// jbr/Contents/Home on macOS, jbr elsewhere.
const STUDIOS = process.platform === 'darwin' ? ['/Applications/Android Studio.app/Contents', path.join(home, 'Applications/Android Studio.app/Contents')]
  : WIN ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Android', 'Android Studio'), path.join(process.env.LOCALAPPDATA ?? home, 'Programs', 'Android Studio')]
  : ['/opt/android-studio', path.join(home, 'android-studio'), '/usr/local/android-studio', '/snap/android-studio/current', '/snap/android-studio/current/android-studio',
    path.join(home, '.local/share/JetBrains/Toolbox/apps/android-studio')];
export const STUDIO = [process.env.NN_ANDROID_STUDIO, ...STUDIOS].find((d) => exists(d && path.join(d, 'plugins'))) ?? STUDIOS[0];
const JBR = process.platform === 'darwin' ? `${STUDIO}/jbr/Contents/Home` : `${STUDIO}/jbr`;
// a JDK the system installed (Linux: /usr/lib/jvm/java-17-openjdk-<arch> first), else the `java` on PATH
const systemJdks = () => newest(list('/usr/lib/jvm')).sort((a, b) => Number(!/-17-/.test(path.basename(a))) - Number(!/-17-/.test(path.basename(b))));

/** `name` on PATH, symlinks resolved (a JDK's or the standalone Kotlin compiler's real folder: sdkman, Homebrew, a zip). */
export function onPath(name, env = process.env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    for (const file of WIN ? [`${name}.exe`, `${name}.bat`, `${name}.cmd`] : [name]) {
      const p = dir && path.join(dir, file);
      if (p && exists(p) && !fs.statSync(p).isDirectory()) try { return fs.realpathSync(p); } catch {}
    }
  }
  return null;
}

// A major SDK may ship as android-N.0. Prefer the base API over a later minor when both are installed.
// Never substitute a different major, a preview, an extension or a different explicitly requested minor.
function platformJar(sdk, version) {
  if (!sdk || !/^\d+(?:\.\d+)?$/.test(version)) return null;
  const platforms = path.join(sdk, 'platforms');
  const jar = (dir) => path.join(dir, 'android.jar');
  const exact = jar(path.join(platforms, `android-${version}`));
  if (exists(exact)) return exact;
  if (String(version).includes('.')) return null;
  const base = jar(path.join(platforms, `android-${version}.0`));
  if (exists(base)) return base;
  const minors = list(platforms).filter((dir) => /^android-(\d+)\.\d+$/.exec(path.basename(dir))?.[1] === String(version));
  return newest(minors).map(jar).find(exists) ?? null;
}

export function findSdk(env = process.env) {
  // Android Studio's default SDK folder: ~/Library/Android/sdk on macOS, ~/Android/Sdk on Linux, %LOCALAPPDATA%\Android\Sdk on Windows
  return [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, path.join(home, 'Library/Android/sdk'), path.join(home, 'Android/Sdk'),
    WIN && path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData/Local'), 'Android/Sdk')].find(exists) ?? null;
}

/**
 * Resolves every tool; missing ones are null (the caller reports what it needs). `compileSdk` picks the platform jar
 * and prefers build-tools of the same major version.
 */
export function findToolchain(env = process.env, compileSdk = env.NN_COMPILE_SDK || env.NN_TARGET_SDK || 36) {
  const sdk = findSdk(env);
  const btOk = (d) => ['aapt2', 'd8', 'zipalign', 'apksigner'].every((t) => exists(tool(path.join(d, t)))) && exists(path.join(d, 'lib/d8.jar'));
  const bts = newest(list(sdk && path.join(sdk, 'build-tools'))).filter(btOk);
  const major = String(compileSdk).split('.')[0];
  const buildTools = env.NN_BUILD_TOOLS ?? bts.find((d) => path.basename(d).startsWith(`${major}.`)) ?? bts[0] ?? null;
  const ndks = newest(list(sdk && path.join(sdk, 'ndk')));
  const ndk = env.ANDROID_NDK_HOME ?? env.NN_NDK ?? ndks.find((d) => path.basename(d).startsWith('27.')) ?? ndks[0] ?? null;
  const javaOnPath = onPath('java', env);
  const javaHome = [env.NN_JAVA_HOME, env.JAVA_HOME, '/Library/Java/JavaVirtualMachines/zulu-17.jdk/Contents/Home', JBR, ...systemJdks(),
    javaOnPath && path.dirname(path.dirname(javaOnPath))].find((h) => exists(h && tool(path.join(h, 'bin/java'))) && javaMajor(h) >= 17) ?? null;
  // Android Studio's bundled compiler, else a standalone Kotlin compiler on PATH (its lib/ has kotlin-stdlib.jar)
  const kotlinc = [env.NN_KOTLINC, tool(`${STUDIO}/plugins/Kotlin/kotlinc/bin/kotlinc`), onPath('kotlinc', env)].find(exists) ?? null;
  const stdlib = [env.NN_KOTLIN_STDLIB, kotlinc && path.join(path.dirname(kotlinc), '../lib/kotlin-stdlib.jar')].find(exists) ?? null;
  const keystore = env.NN_KEYSTORE ?? path.join(home, '.android/debug.keystore');
  // the NDK's host folder: darwin-x86_64 (universal binaries), linux-x86_64 (also on arm64 Linux: Rosetta or qemu-user
  // runs it), windows-x86_64
  const llvm = ndk && path.join(ndk, 'toolchains/llvm/prebuilt', NDK_HOST[process.platform] ?? 'linux-x86_64', 'bin');
  return {
    sdk, buildTools, ndk, javaHome, kotlinc, stdlib, keystore, compileSdk,
    platform: platformJar(sdk, compileSdk),
    aapt2: buildTools && tool(path.join(buildTools, 'aapt2')),
    zipalign: buildTools && tool(path.join(buildTools, 'zipalign')),
    d8jar: buildTools && path.join(buildTools, 'lib/d8.jar'),
    apksignerJar: buildTools && path.join(buildTools, 'lib/apksigner.jar'),
    java: javaHome && tool(path.join(javaHome, 'bin/java')),
    keytool: javaHome && tool(path.join(javaHome, 'bin/keytool')),
    clang: llvm && tool(path.join(llvm, 'clang')),
    clangxx: llvm && tool(path.join(llvm, 'clang++')),
    strip: llvm && tool(path.join(llvm, 'llvm-strip')),
    adb: sdk && tool(path.join(sdk, 'platform-tools/adb')),
    bundletool: bundletoolClasspath(env),
    // profgen (the ART profile compiler AGP uses) ships inside Android Studio's Android plugin, with kotlin-stdlib its
    // only dependency (build-direct.mjs extracts com/android/tools/profgen once into the cache)
    profgenJar: [env.NN_PROFGEN_JAR, `${STUDIO}/plugins/android/lib/android.jar`].find(exists) ?? null,
    // Prefer the JBR shipped with the plugin (Studio 2025 uses Java 21, 2026.2 uses Java 25).
    profgenJavaHome: [env.NN_PROFGEN_JAVA_HOME, JBR, javaHome]
      .find((h) => exists(h && tool(path.join(h, 'bin/javac'))) && javaMajor(h) >= 21) ?? null,
    kotlinVersion: kotlinc ? readFirst(path.join(path.dirname(kotlinc), '../build.txt')) : null,
    ndkVersion: ndk ? path.basename(ndk) : null,
  };
}

const NDK_HOST = { darwin: 'darwin-x86_64', linux: 'linux-x86_64', win32: 'windows-x86_64' };

function readFirst(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n')[0].trim(); } catch { return null; }
}

/** The JDK's major version from its `release` file (no JVM start). */
function javaMajor(javaHome) {
  let text = '';
  try { text = fs.readFileSync(path.join(javaHome, 'release'), 'utf8'); } catch {}
  const m = /JAVA_VERSION="(\d+)/.exec(text);
  return m ? Number(m[1]) : 0;
}

/** Where kotlinc comes from: Android Studio's bundled one, or the standalone compiler on PATH (no Studio needed). */
export const KOTLINC_HINT = 'Android Studio bundles it; or the standalone compiler on PATH: github.com/JetBrains/kotlin/releases kotlin-compiler-2.2.20.zip, sdk install kotlin, brew install kotlin';

/** Tools a build needs, by name; throws one error listing every missing one. */
export function requireTools(tc, names) {
  const missing = names.filter((n) => !tc[n]);
  if (missing.length) {
    throw new Error(`Android toolchain incomplete, missing: ${missing.join(', ')} (ANDROID_HOME=${tc.sdk ?? 'not found'}; ` +
      `install build-tools ${String(tc.compileSdk).split('.')[0]}, platform android-${tc.compileSdk} and NDK 27.1 with the SDK manager, a JDK 17, and kotlinc (${KOTLINC_HINT}))`);
  }
}

// bundletool and its runtime dependencies (all from Google Maven / Maven Central), as Gradle caches them.
const BUNDLETOOL_DEPS = [
  'com.android.tools.build/bundletool', 'com.android.tools.build/aapt2-proto', 'com.google.code.gson/gson',
  'org.slf4j/slf4j-api', 'org.bitbucket.b_c/jose4j', 'javax.inject/javax.inject', 'com.google.dagger/dagger',
  'com.google.protobuf/protobuf-java-util', 'com.google.protobuf/protobuf-java', 'com.google.guava/guava',
  'com.google.guava/failureaccess', 'com.google.j2objc/j2objc-annotations', 'com.google.errorprone/error_prone_annotations',
  'org.checkerframework/checker-qual', 'com.google.code.findbugs/jsr305', 'com.google.auto.value/auto-value-annotations',
];

/** Classpath for `java -cp … com.android.tools.build.bundletool.BundleToolMain`, or null. */
export function bundletoolClasspath(env = process.env) {
  if (env.NN_BUNDLETOOL_CP) return env.NN_BUNDLETOOL_CP;
  const cache = path.join(home, '.gradle/caches/modules-2/files-2.1');
  const jars = [];
  for (const dep of BUNDLETOOL_DEPS) {
    const [group, name] = dep.split('/');
    const versions = newest(list(path.join(cache, group, name)));
    const jar = versions.flatMap((v) => list(v).flatMap((h) => list(h)))
      // not Guava's -android flavour (an Android Gradle build caches it, even under a -jre version): bundletool runs on the
      // JVM and needs the -jre one's java.util.function interfaces (IncompatibleClassChangeError on Predicates otherwise)
      .find((f) => f.endsWith('.jar') && !f.endsWith('-sources.jar') && !f.endsWith('-android.jar') && path.basename(f).startsWith(name));
    if (!jar) {
      if (dep === BUNDLETOOL_DEPS[0]) return null;
      continue;
    }
    jars.push(jar);
  }
  return jars.join(path.delimiter);
}

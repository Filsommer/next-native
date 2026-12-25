// bin/prebuilt-pack.ts pins release assets in core. Only a native build with a matching
// variant needs the asset. No install hook, registry lookup or remote checksum file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { pkgDir } from './project.ts';
import { withProgress } from './util/progress.ts';
import { run } from './util/exec.ts';
import { log } from './util/log.ts';
import type { BuildConfig, Platform } from './ios/native-inputs.ts';

export const LOCK_FORMAT = 2;
export const LOCK_FILE = 'prebuilt.json';

export interface LockedPackage {
  asset: string;
  version: string;
  size: number;
  sha256: string;
  // Anchor the unpacked file list too. A modified cache must not supply its own checksums.
  manifestSha256: string;
}

export interface LockedIosPackage extends LockedPackage {
  slice: Platform;
  config: BuildConfig;
  noCamera: boolean;
  diagnostics: boolean;
  testHooks: boolean;
}

export interface LockedAndroidPackage extends LockedPackage {
  flavour: 'release' | 'release-diagnostics' | 'debug';
}

export interface PrebuiltLock {
  format: number;
  nextNative: string;
  ios?: { sources: string; xcode: string; swift: string; minIOS: string; packages: LockedIosPackage[] };
  android?: { ndk: string; kotlin: string; packages: LockedAndroidPackage[] };
}

const core = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const digest = /^[a-f0-9]{64}$/;
// The release that holds the files: an earlier one when the native sources did not change since. Their hashes decide.
const release = /^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/;
function valid(pkg: LockedPackage) {
  return release.test(pkg.version) && /^(ios|android)-[a-z0-9-]+\.tgz$/.test(pkg.asset)
    && digest.test(pkg.sha256) && digest.test(pkg.manifestSha256) && Number.isSafeInteger(pkg.size) && pkg.size > 0;
}

let lockCache: PrebuiltLock | null | undefined;
export function readLock(dir = pkgDir): PrebuiltLock | null {
  if (dir === pkgDir && lockCache !== undefined) return lockCache;
  let lock: PrebuiltLock | null = null;
  const file = path.join(dir, LOCK_FILE);
  if (fs.existsSync(file)) {
    try {
      const l = JSON.parse(fs.readFileSync(file, 'utf8')) as PrebuiltLock;
      if (l.format === LOCK_FORMAT && l.nextNative === core.version
        && (!l.ios || (typeof l.ios.minIOS === 'string' && l.ios.packages.every(valid)))
        && (!l.android || l.android.packages.every(valid))) lock = l;
    } catch {}
    if (!lock) log.warn('invalid or stale prebuilt.json, building the runtime from source');
  }
  if (dir === pkgDir) lockCache = lock;
  return lock;
}

export const prebuiltCache = () => process.env.NN_PREBUILT_CACHE || path.join(os.homedir(), '.cache', 'next-native', 'prebuilt');

export function cachedDir(pkg: LockedPackage, cache = prebuiltCache()): string {
  return path.resolve(cache, pkg.version, pkg.asset.slice(0, -4) + '-' + pkg.sha256.slice(0, 16));
}

const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ms = (value: string | undefined, fallback: number) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;

// curl honours HTTPS_PROXY, http_proxy, NO_PROXY and CURL_CA_BUNDLE on Node 20 as well.
// Disable user curlrc, restrict redirects and never relay signed URLs or proxy credentials into logs.
async function download(url: URL, file: string, size: number): Promise<void> {
  if (url.protocol === 'file:') {
    const src = fileURLToPath(url);
    const stat = fs.statSync(src);
    if (!stat.isFile() || stat.size !== size) throw new Error('release asset size mismatch');
    fs.copyFileSync(src, file);
    return;
  }
  const stall = Math.ceil(ms(process.env.NN_PREBUILT_STALL_MS, 15_000) / 1000);
  const end = Date.now() + ms(process.env.NN_PREBUILT_TIMEOUT_MS, 600_000);
  for (let attempt = 1; ; attempt++) {
    const left = end - Date.now();
    if (left <= 0) throw new Error('download timed out');
    const r = await run('curl', ['-q', '--silent', '--fail', '--location', '--max-redirs', '5', '--globoff',
      '--proto-redir', url.protocol === 'https:' ? '=https' : '=http,https',
      '--connect-timeout', String(stall), '--speed-limit', '1', '--speed-time', String(stall),
      '--max-time', String(left / 1000), '--max-filesize', String(size), '--output', file,
      '--write-out', '%{http_code}', url.href], { allowFail: true });
    const status = Number(r.stdout);
    if (!r.code && status === 200) return;
    const reason = r.code === 28 ? 'download stalled or timed out' : status >= 300 ? `HTTP ${status}` : `curl exit ${r.code}`;
    const transient = [5, 6, 7, 18, 28, 52, 55, 56, 92].includes(r.code) || [408, 429].includes(status) || status >= 500;
    if (!transient || attempt >= 2 || Date.now() + 500 >= end) throw new Error(reason);
    log.info(`prebuilt download failed (${reason}), retrying once`);
    await delay(500);
  }
}

export type FetchResult = { dir: string; downloaded: boolean; ms: number } | { reason: string };

export async function fetchPrebuilt(pkg: LockedPackage, o: {
  platform: 'ios' | 'android'; what: string; cache?: string; verify?: (dir: string) => string | null;
}): Promise<FetchResult> {
  let tmp: string | undefined;
  try {
    if (!valid(pkg) || !pkg.asset.startsWith(o.platform + '-')) return { reason: 'invalid release asset pin' };
    const dir = cachedDir(pkg, o.cache);
    const cache = path.dirname(dir);
    const verify = (folder: string) => {
      const file = path.join(folder, o.platform, 'manifest.json');
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return 'missing or non-file manifest';
      if (sha256(file) !== pkg.manifestSha256) return 'manifest checksum mismatch';
      return o.verify?.(folder) ?? null;
    };
    if (fs.existsSync(dir)) {
      const bad = verify(dir);
      if (!bad) return { dir, downloaded: false, ms: 0 };
      fs.rmSync(dir, { recursive: true, force: true });
      return { reason: `damaged cached runtime (${bad}), retrying on the next build` };
    }
    const base = process.env.NN_PREBUILT_BASE_URL || core.prebuiltBaseUrl;
    const url = new URL(`v${pkg.version}/${pkg.asset}`, base.replace(/\/+$/, '') + '/');
    if (url.protocol !== 'file:') {
      if (process.env.NN_PREBUILT_OFFLINE === '1' || process.env.npm_config_offline === 'true') return { reason: 'offline, no cached runtime' };
      if (url.hostname.endsWith('.invalid')) return { reason: 'release host not configured (NN_PREBUILT_BASE_URL)' };
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return { reason: 'expected an HTTP(S) or file release URL without credentials' };
    }
    const start = Date.now();
    fs.mkdirSync(cache, { recursive: true });
    tmp = fs.mkdtempSync(path.join(cache, '.download-'));
    const file = path.join(tmp, pkg.asset);
    await withProgress(`downloading the prebuilt ${o.what}`, () => download(url, file, pkg.size),
      `${pkg.asset} · ${(pkg.size / 1e6).toFixed(1)} MB · NN_PREBUILT=0 skips it`);
    log.step(`verifying and unpacking the prebuilt ${o.what}`);
    if (fs.statSync(file).size !== pkg.size || sha256(file) !== pkg.sha256) return { reason: `${pkg.asset} size or SHA-256 mismatch` };
    const out = path.join(tmp, 'unpacked');
    fs.mkdirSync(out);
    // Git Bash puts GNU tar first on PATH, which reads C:\… as a remote host: use Windows' own
    const tar = await run(process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xzf', file, '-C', out], { allowFail: true });
    if (tar.code) return { reason: `could not unpack ${pkg.asset}` };
    const bad = verify(out);
    if (bad) return { reason: bad };
    // Publish only a complete tree. A concurrent build can win the rename.
    try { fs.renameSync(out, dir); } catch (e) {
      if (!fs.existsSync(dir) || verify(dir)) throw e;
    }
    const elapsed = Date.now() - start;
    log.step(`prebuilt ${o.what} ready in ${(elapsed / 1000).toFixed(1)} s, cached in ${cache}`);
    return { dir, downloaded: true, ms: elapsed };
  } catch (e) {
    return { reason: `prebuilt ${o.what} failed: ${(e as Error).message.split('\n')[0]}` };
  } finally {
    if (tmp) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { log.warn(`could not remove ${tmp}`); }
    }
  }
}

export function lockedAndroid(config: string, diagnostics: boolean, env: NodeJS.ProcessEnv = process.env, pins = readLock()) {
  if (env.NN_PREBUILT === '0' || env.NN_PREBUILT_DIR || env.NN_SHELL === 'stub') return null;
  const lock = pins?.android;
  const flavour = config === 'debug' ? 'debug' : diagnostics ? 'release-diagnostics' : 'release';
  const pkg = lock?.packages.find((x) => x.flavour === flavour);
  return lock && pkg ? { lock, pkg } : null;
}

export function verifyAndroidDir(dir: string): string | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'android/manifest.json'), 'utf8'));
    if (m.format !== 'prebuilt-1' || !Array.isArray(m.artifacts) || !m.artifacts.length) return 'invalid Android manifest';
    for (const a of m.artifacts) {
      const f = path.join(dir, 'android', a.file);
      if (!fs.existsSync(f)) return `missing ${a.file}`;
      if (sha256(f) !== a.sha256) return `${a.file} does not match its sha256`;
    }
    return null;
  } catch (e) {
    return (e as Error).message.split('\n')[0];
  }
}

// `@next-native/core/next`: the app's next.config wrapper (SPEC §15).
//
//   import { withNextNative } from "@next-native/core/next";
//   export default withNextNative({ /* the app's config */ });
//
// It adds `transpilePackages: ["@next-native/core"]` and makes every `next build` publish the deployment for the app
// (compiler/ota.ts): the islands, the style table and fonts as content-addressed blobs and one manifest per platform
// under `<distDir>/static/nn/`, which every host serves with the rest of `/_next/static`. Installed apps fetch from
// there what a new deployment changed. Once Next has prerendered, the pages the app embeds (`bake`) join them: in the
// host's adapter, before it collects the build's files (Vercel's, next-adapter.cjs), else when `next build` ends.
//
// CommonJS with Node's builtins only: Next requires next.config's imports (its own loader, or Node's, which cannot
// require the package's ES modules), and so does next-native's CLI when it reads the config. The publish step runs as
// `next-native publish` (src/cli/commands/publish.ts) in a child process.
'use strict';
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// the app's id without `ios.bundleId`: compiler/config.ts DEFAULT_BUNDLE_ID (the CLI builds the app with it)
const DEFAULT_BUNDLE_ID = 'dev.nextnative.app';

/**
 * An app outside the next-native checkout links it (`next-native link`: a `file:` dependency, which npm installs as a
 * symlink). Turbopack resolves only inside the project's root and follows a symlink out of it only into an additional
 * root: the package's real folder. (Its imports are `react` and `next/*`, which resolve to the app's copies.) Null when
 * the package is inside Turbopack's root (installed, or a workspace whose root covers both): that root is Next's
 * (`turbopackRoot`), not the app's folder. A pnpm / Turborepo app in apps/web has the package in the workspace's
 * node_modules: as an additional root it overlapped the project root, which Next 16.4 warns about at every start and build
 * ("Invalid Turbopack additional root … overlaps the project root"; it goes on: vela-trial-gaps, -2).
 */
function linkedRoots(projectDir, config = {}) {
  const pkg = fs.realpathSync(path.join(__dirname, '..'));
  return path.relative(fs.realpathSync(turbopackRoot(projectDir, config)), pkg).startsWith('..') ? { nextNative: { path: pkg } } : null;
}

/** Turbopack's root as Next 16 sets it (server/config.js): `outputFileTracingRoot`, `turbopack.root`, else the
 *  workspace root next/dist/lib/find-root.js finds (a pnpm-workspace.yaml, `workspaces`, a lockfile above the app,
 *  within its git repository and below the home folder). The app's folder where that cannot be read. */
function turbopackRoot(projectDir, config) {
  const set = config.outputFileTracingRoot || config.turbopack?.root || process.env.NEXT_PRIVATE_OUTPUT_TRACE_ROOT;
  if (set) return path.resolve(projectDir, set);
  try {
    const { findRootDirAndLockFiles } = require(require.resolve('next/dist/lib/find-root.js', { paths: [projectDir] }));
    return findRootDirAndLockFiles(projectDir).rootDir || projectDir;
  } catch {
    return projectDir;
  }
}

/** The URL scheme sign-ins in the system browser return to (next-native.config.json `signIn.scheme`, default
 *  `nn-<ios.bundleId>`: the scheme every next-native app registers; src/cli/sign-in.ts `signInScheme`). */
function signInScheme(projectDir) {
  if (process.env.NEXT_NATIVE_SCHEME) return process.env.NEXT_NATIVE_SCHEME;
  const c = nativeConfig(projectDir);
  return (c.signIn?.scheme ?? `nn-${c.ios?.bundleId ?? DEFAULT_BUNDLE_ID}`).toLowerCase();
}

function nativeConfig(projectDir) {
  try { return JSON.parse(fs.readFileSync(path.join(projectDir, 'next-native.config.json'), 'utf8')); } catch { return {}; }
}

/** The app's ids for the server (@next-native/push accepts only its own app's subscriptions): ios.bundleId and
 *  android.applicationId, with compiler/config.ts's defaults. */
function appIds(projectDir) {
  const c = nativeConfig(projectDir);
  const ios = process.env.NEXT_NATIVE_IOS_BUNDLE_ID ?? c.ios?.bundleId ?? DEFAULT_BUNDLE_ID;
  return { NEXT_NATIVE_IOS_BUNDLE_ID: ios, NEXT_NATIVE_ANDROID_APPLICATION_ID: process.env.NEXT_NATIVE_ANDROID_APPLICATION_ID ?? c.android?.applicationId ?? c.ios?.bundleId ?? ios };
}

// Server Actions key (one-production-secret): Next hashes every Server Action id with NEXT_SERVER_ACTIONS_ENCRYPTION_KEY
// and encrypts closures with it; unset, it generates one per 14 days / per cache-less build, which changes the ids that
// installed apps call. Unset here, it is derived from the OTA signing key the host already holds (NN_OTA_SIGNING_KEY), so
// one secret covers both. HKDF-SHA256 over the key's 32-byte Ed25519 seed (as parsed: base64 PKCS#8 or PEM give the
// same): one-way, so the derived key Next embeds in .next/server/server-reference-manifest.json never reveals the signing
// key. Next loads next.config (this) before generateEncryptionKeyBase64 in next build, Webpack and Turbopack alike, and
// `next start` reads the env or that manifest.
const ACTIONS_KEY_INFO = 'next-native:server-actions-encryption-key:v1';
const PKCS8_ED25519 = '302e020100300506032b657004220420';

/** The 32-byte seed of an Ed25519 private key as NN_OTA_SIGNING_KEY / a key file holds it (compiler/ota-signing.ts
 *  parsePrivateKey), else throws. */
function signingSeed(text) {
  const t = text.trim();
  const key = t.startsWith('-----BEGIN') ? crypto.createPrivateKey(t) : crypto.createPrivateKey({ key: Buffer.from(t, 'base64'), format: 'der', type: 'pkcs8' });
  const der = key.export({ format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519' || der.length !== 48 || der.subarray(0, 16).toString('hex') !== PKCS8_ED25519) throw new Error('not an Ed25519 private key');
  return der.subarray(16);
}

/**
 * The key withNextNative sets as NEXT_SERVER_ACTIONS_ENCRYPTION_KEY, and where it comes from; null when the env sets it or
 * no signing key is here. The key: the FIRST of NN_OTA_SIGNING_KEY (comma-separated during a rotation, old key first, as
 * docs/guides/ota-signing.md has it: adding the new key keeps the ids, removing the old one changes them once). Without
 * the env (a local release build): the key store's (NN_OTA_KEYS_DIR, ~/.next-native/keys/<id>.key) for the first of
 * `updates.publicKeys` it has, the same key while the config lists the old key first. Never logged.
 */
function serverActionsKey(projectDir, env = process.env) {
  if (env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY) return null;
  let text, source;
  const first = (env.NN_OTA_SIGNING_KEY ?? '').split(/[\s,]+/).find(Boolean);
  if (first) [text, source] = [first, 'NN_OTA_SIGNING_KEY'];
  else {
    const dir = env.NN_OTA_KEYS_DIR || path.join(require('node:os').homedir(), '.next-native', 'keys');
    for (const pub of nativeConfig(projectDir).updates?.publicKeys ?? []) {
      const id = crypto.createHash('sha256').update(Buffer.from(String(pub), 'base64')).digest('hex').slice(0, 16);
      try { text = fs.readFileSync(path.join(dir, `${id}.key`), 'utf8'); source = `key store (${id})`; break; } catch {}
    }
  }
  if (!text) return null;
  let seed;
  try { seed = signingSeed(text); } catch { return { key: null, source }; }
  return { key: Buffer.from(crypto.hkdfSync('sha256', seed, Buffer.alloc(0), ACTIONS_KEY_INFO, 32)).toString('base64'), source };
}

/** The app's folder: next.config's, which Next loads from the folder it was given (`next build apps/web` run from a
 *  monorepo's root: not the cwd). Next imports it from there, or (next.config.ts without Node's type stripping)
 *  compiles it as `<dir>/next.config.compiled.js`; the cwd when next.config is not the caller (a shared config package). */
function appDir() {
  const prepare = Error.prepareStackTrace;
  let sites;
  try { Error.prepareStackTrace = (_, s) => s; sites = new Error().stack; } finally { Error.prepareStackTrace = prepare; }
  for (const site of Array.isArray(sites) ? sites : []) {
    const name = site.getFileName?.();
    const file = name?.startsWith('file:') ? require('node:url').fileURLToPath(name) : name;
    if (file && /^next\.config(\.compiled)?\.[cm]?[jt]s$/.test(path.basename(file))) return path.dirname(file);
  }
  return process.cwd();
}

function withNextNative(config = {}, options = {}, dir = appDir()) {
  // a plugin's result, as Next accepts it: `(phase, ctx) => config` or a Promise (withNextNative outside such a plugin)
  if (typeof config === 'function') return async (...args) => withNextNative(await config(...args), options, dir);
  if (typeof config?.then === 'function') return Promise.resolve(config).then((c) => withNextNative(c, options, dir));
  const platforms = options.platforms ?? ['ios', 'android'];
  const user = config.compiler?.runAfterProductionCompile;
  const userBuildId = config.generateBuildId;
  // The hook runs before Next writes BUILD_ID: without a deploymentId the key is a build id we choose and remember.
  const deploymentId = config.deploymentId || process.env.NEXT_DEPLOYMENT_ID || null;
  const generateBuildId = deploymentId ? userBuildId : async () => {
    const id = (await userBuildId?.()) ?? crypto.randomBytes(12).toString('base64url');
    process.env.__NN_BUILD_ID = id;
    return id;
  };
  // the host's adapter (Vercel sets NEXT_ADAPTER_PATH), run by ours
  const adapter = config.adapterPath || process.env.NEXT_ADAPTER_PATH || null;
  const nextAdapter = adapter && require('./next-adapter.cjs');
  const publish = async (meta) => {
    await user?.(meta);
    const key = deploymentId ?? process.env.__NN_BUILD_ID;
    if (!key) throw new Error('next-native: no deployment key (neither a deploymentId nor a build id from generateBuildId)');
    // no Node flags: the bin runs the package's JavaScript (a checkout's TypeScript: it adds the flag itself)
    const run = (...flags) => {
      // The publisher is a fresh process. Evaluating next.config again can give a different
      // value for a computed env entry (e.g. Halo's build time). Send the compile's values
      // over stdin so neither argv nor the process environment has to hold the JSON.
      const input = flags.includes('--config-stdin') ? JSON.stringify({ env: config.env, compiler: { define: config.compiler?.define } }) : undefined;
      const r = spawnSync(process.execPath, [path.join(__dirname, '../bin/next-native.mjs'), 'publish', ...platforms,
        // `--key=`: a base64url build id starts with "-" one time in 64, which parseArgs takes for an option
        '--dist-dir', path.resolve(meta.projectDir, meta.distDir), `--key=${key}`, ...flags],
        { cwd: meta.projectDir, input, stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit' });
      if (r.status !== 0) {
        // the reason and its fix are the lines publish printed above; next build prints the error's stack (Next's own
        // frames, init-matrix: below the one-line fix of a wrong-Node install), so it is just the message
        const e = new Error(`next-native publish failed (exit ${r.status ?? r.signal}): the lines above say why`);
        e.stack = `Error: ${e.message}`;
        throw e;
      }
    };
    // `--record-env`: the public env values this next build inlined, for native builds of its output (`--skip-next-build`)
    run(...(deploymentId ? ['--pinnable'] : []), '--record-env', '--config-stdin');
    if (adapter) nextAdapter.publishPrerenders = () => run('--prerenders');
    else process.once('exit', (code) => {
      if (!code && fs.existsSync(path.join(path.resolve(meta.projectDir, meta.distDir), 'prerender-manifest.json'))) run('--prerenders');
    });
  };
  const roots = linkedRoots(dir, config);
  // the app's ids for @next-native/push (only its own app's subscriptions): inlined through `env` below into transpiled
  // packages (Next applies `env` to the app and transpilePackages only, so the push package is transpiled when the app
  // has it), and in this process's env for `next start` / `next dev`, which load this config
  const actions = serverActionsKey(dir);
  if (actions?.key) process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = actions.key;
  else if (actions) console.warn(`next-native: ${actions.source} is not an Ed25519 private key (what \`next-native ota keygen\` writes): Server Action ids are not derived from it`);
  const ids = appIds(dir);
  for (const [k, v] of Object.entries(ids)) process.env[k] ??= v;
  const push = (() => { try { require.resolve('@next-native/push/package.json', { paths: [dir] }); return ['@next-native/push']; } catch { return []; } })();
  // `next-native dev ios --device`: the phone's dev error sheet loads pages from the Mac's LAN address, whose dev
  // resources (HMR, stack frames) next dev serves only to allowed origins
  const devOrigins = (process.env.NN_DEV_ORIGINS ?? '').split(',').filter(Boolean);
  return {
    ...config,
    // @next-native/core/auth (src/auth): the app's URL scheme a sign-in in the system browser returns to
    // and @next-native/push: the app's bundle / application id (only its subscriptions are stored)
    env: { NEXT_NATIVE_SCHEME: signInScheme(dir), ...ids, ...config.env },
    ...(roots ? { experimental: { ...config.experimental,
      turbopackAdditionalRoots: { ...roots, ...config.experimental?.turbopackAdditionalRoots } } } : {}),
    ...(devOrigins.length ? { allowedDevOrigins: [...new Set([...(config.allowedDevOrigins ?? []), ...devOrigins])] } : {}),
    transpilePackages: [...new Set([...(config.transpilePackages ?? []), '@next-native/core', 'next-native', ...push])],
    ...(generateBuildId ? { generateBuildId } : {}),
    ...(adapter ? { adapterPath: nextAdapter.wrap(adapter) } : {}),
    compiler: { ...config.compiler, runAfterProductionCompile: publish },
  };
}

module.exports = { withNextNative, linkedRoots, signInScheme, appIds, serverActionsKey, default: withNextNative };

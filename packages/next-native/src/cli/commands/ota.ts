// `ota keygen | sign | verify`: the keys that sign OTA deployments (compiler/ota-signing.ts, docs/guides/ota-signing.md).
//   keygen                       a new Ed25519 key pair: the private key into the key store (~/.next-native/keys, never
//                                the repository), the public key into next-native.config.json `updates.publicKeys`
//                                (a second one during a rotation)
//   sign [ios] [android] [--rollback] [--dist-dir <dir>] [--key <deployment>]
//                                signs a published deployment's manifests (after a `next build` without the key);
//                                `--rollback`: a deliberate rollback to that older deployment, signed again now, so
//                                apps that took a newer one adopt it (rollback protection refuses it otherwise)
//   verify [ios] [android] [--dist-dir <dir>] [--key <deployment>]
//                                which configured keys signed the published manifests, and their seq; exit 1 if none
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadProject, type Project } from '../project.ts';
import { log, UserError } from '../util/log.ts';

export async function ota(argv: string[]): Promise<void> {
  const [sub, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: { rollback: { type: 'boolean' }, 'dist-dir': { type: 'string' }, key: { type: 'string' } },
  });
  const p = loadProject();
  if (sub === 'keygen') {
    const k = await addSigningKey(p);
    return log.info(keyNote(k, 'generated'));
  }
  if (sub !== 'sign' && sub !== 'verify') throw new UserError('usage: next-native ota keygen | sign [ios] [android] [--rollback] | verify [ios] [android]');
  const platforms = positionals.length ? positionals : ['ios', 'android'];
  for (const x of platforms) if (x !== 'ios' && x !== 'android') throw new UserError(`ota ${sub}: unknown platform ${x}`);
  const [{ deploymentKey }, { nextDir, staticExportDir }, signing, { readConfig }] = await Promise.all([import('../../compiler/ota.ts'),
    import('../../compiler/next-config.ts'), import('../../compiler/ota-signing.ts'), import('../../compiler/config.ts')]);
  if (values['dist-dir']) process.env.NN_DIST_DIR = path.resolve(p.dir, values['dist-dir']);
  const dist = nextDir(p.dir);
  const key = values.key ?? deploymentKey(p.dir).key;
  const publicKeys = readConfig(p.dir).updates.publicKeys ?? [];
  const out = await staticExportDir(p.dir).catch(() => null);
  let failed = 0;
  for (const platform of platforms) {
    const file = path.join(dist, 'static', 'nn', key, `${platform}.json`);
    if (!fs.existsSync(file)) throw new UserError(`ota ${sub}: ${path.relative(p.dir, file)} does not exist (next build with withNextNative publishes it)`);
    if (sub === 'verify') {
      const by = verifyFile(file, publicKeys, signing);
      if (!by.ok) failed++;
      log.info(`${platform} ${key}: ${by.text}`);
      continue;
    }
    const { keys, missing } = signing.signingKeys(publicKeys);
    if (!keys.length) throw new UserError(`ota sign: no private key here for ${publicKeys.length ? publicKeys.map(signing.keyId).join(', ') : 'updates.publicKeys (empty)'}: set NN_OTA_SIGNING_KEY`);
    const manifest = JSON.parse(signing.splitSigned(fs.readFileSync(file)).payload) as Record<string, unknown>;
    if (values.rollback) { manifest.seq = Date.now(); manifest.rollback = true; }
    const text = signing.signManifest(JSON.stringify(manifest), keys);
    fs.writeFileSync(file, text);
    // a static export: its host serves out/, a copy
    const copy = out && path.join(out, '_next', 'static', 'nn', key, `${platform}.json`);
    if (copy && fs.existsSync(copy)) fs.writeFileSync(copy, text);
    log.info(`${platform} ${key}: signed by ${keys.map((k) => k.id).join(', ')}, seq ${manifest.seq}${values.rollback ? ' (rollback)' : ''}`
      + (missing.length ? `; no private key here for ${missing.map(signing.keyId).join(', ')}` : ''));
  }
  if (sub === 'sign' && values.rollback) {
    log.info('Serve these files where the host serves this deployment (a CDN in front: purge /_next/static/nn/<key>/*.json); apps adopt it at their next check.');
  }
  if (failed) process.exitCode = 1;
}

function verifyFile(file: string, publicKeys: string[], signing: typeof import('../../compiler/ota-signing.ts')): { ok: boolean; text: string } {
  const data = fs.readFileSync(file);
  const { payload, signatures } = signing.splitSigned(data);
  const m = JSON.parse(payload) as { seq?: number; rollback?: boolean };
  const by = signing.verifyManifest(data, publicKeys);
  const seq = `seq ${m.seq ?? 'none'}${m.rollback ? ' (rollback)' : ''}`;
  if (by.length) return { ok: true, text: `signed by ${by.join(', ')}, ${seq}` };
  return { ok: false, text: `${signatures.length ? `signed by ${signatures.map((s) => s.key).join(', ')}, none of updates.publicKeys` : 'not signed'}: release apps do not adopt it (${seq})` };
}

/** A new key pair: the private key stored here, the public key appended to `updates.publicKeys` (the file and `p`). */
export async function addSigningKey(p: Project): Promise<{ id: string; file: string }> {
  const signing = await import('../../compiler/ota-signing.ts');
  const k = signing.generateKeyPair();
  const file = signing.storePrivateKey(k.privateText);
  const configFile = path.join(p.dir, 'next-native.config.json');
  const text = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '') : '{}\n';
  const next = withPublicKey(text, k.publicKey);
  fs.writeFileSync(configFile, next);
  const config = p.config as { updates?: { publicKeys?: string[] } };
  config.updates = { ...config.updates, publicKeys: (JSON.parse(next) as { updates: { publicKeys: string[] } }).updates.publicKeys };
  return { id: k.id, file };
}

/** The config's text with `publicKey` added to `updates.publicKeys`, the rest as written (only that line changes). */
export function withPublicKey(text: string, publicKey: string): string {
  const raw = JSON.parse(text) as { updates?: { publicKeys?: string[] } };
  const expected = [...(raw.updates?.publicKeys ?? []), publicKey];
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
  const key = JSON.stringify(publicKey);
  const candidates = [
    // a list: the key after its last entry
    () => text.replace(/("publicKeys"\s*:\s*\[)([^\]]*?)(\s*)\]/, (_, open: string, items: string, ws: string) => `${open}${items}${items.trim() ? ', ' : ''}${key}${ws}]`),
    // an updates object without one
    () => text.replace(/("updates"\s*:\s*\{)(\s*)/, (_, open: string, ws: string) => `${open}${ws || ' '}"publicKeys": [${key}],${ws || ' '}`),
    // no updates: the last member of the config
    () => text.replace(/\s*\}\s*$/, (end) => `,\n${indent}"updates": { "publicKeys": [${key}] }${end.startsWith('\n') ? end : '\n}\n'}`),
  ];
  for (const edit of candidates) {
    const t = edit();
    try { if (t !== text && JSON.stringify((JSON.parse(t) as typeof raw).updates?.publicKeys) === JSON.stringify(expected)) return t; } catch { /* the next way */ }
  }
  return JSON.stringify({ ...raw, updates: { ...raw.updates, publicKeys: expected } }, null, 2) + '\n';
}

/**
 * Before a store-bound release build: a local app with no signing key gets one (its builds then sign the deployments they
 * publish, here; CI needs the private key as NN_OTA_SIGNING_KEY). With NN_OTA_SIGNING_KEY set, its keys are the ones
 * trusted: the host's `next build` signs with them (a new key would make the app refuse every deployment the host
 * publishes). Returns the note to print, or null.
 */
export async function ensureSigningKey(p: Project): Promise<string | null> {
  // The embedded app has nowhere to check for updates. Explicit ota keygen still works before hosting.
  if (!p.config.serverUrl) return null;
  const configFile = path.join(p.dir, 'next-native.config.json');
  const raw = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '')) as { updates?: { publicKeys?: unknown } } : {};
  if (raw.updates?.publicKeys !== undefined || process.env.NN_OTA_NO_KEYGEN) return null;
  const signing = await import('../../compiler/ota-signing.ts');
  const fromEnv: string[] = [];
  for (const text of (process.env.NN_OTA_SIGNING_KEY ?? '').split(/[\s,]+/).filter(Boolean)) {
    try { fromEnv.push(signing.parsePrivateKey(text).publicKey); } catch { /* not a key: keygen below (ota-server.ts reports it) */ }
  }
  if (!fromEnv.length && process.env.CI) {
    throw new UserError('CI release stopped to avoid generating a temporary OTA signing key. Run npx next-native ota keygen locally, commit next-native.config.json, '
      + 'back up the private key and set its contents as the NN_OTA_SIGNING_KEY secret in CI and on your deployment host. Redeploy before building.');
  }
  if (!fromEnv.length) return keyNote(await addSigningKey(p), 'this release build adopts only signed deployments: generated');
  let text = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '') : '{}\n';
  for (const k of fromEnv) text = withPublicKey(text, k);
  fs.writeFileSync(configFile, text);
  (p.config as { updates?: { publicKeys?: string[] } }).updates = { ...(p.config as { updates?: object }).updates, publicKeys: fromEnv };
  return `this release build adopts only signed deployments: it trusts NN_OTA_SIGNING_KEY's key ${fromEnv.map(signing.keyId).join(', ')} `
    + '(added to next-native.config.json updates.publicKeys: commit it).';
}

function keyNote(k: { id: string; file: string }, what: string): string {
  const file = k.file.startsWith(os.homedir() + path.sep) ? '~' + k.file.slice(os.homedir().length) : k.file;
  return `${what} the OTA signing key ${k.id}: public key in next-native.config.json (updates.publicKeys: commit it), private key in ${file} (never commit it). `
    + `Next step, before you ship: put it on the host as NN_OTA_SIGNING_KEY (${process.platform === 'darwin' ? 'pbcopy' : 'xclip -selection clipboard'} < ${file}; Vercel: Sensitive, Production only) and redeploy, or store apps never update over the air; `
    + `back it up (a password manager): a lost key means a store update (docs/guides/ota-signing.md).`;
}

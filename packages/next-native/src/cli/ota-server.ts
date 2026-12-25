// Is the app's production server signed?. A release app adopts only deployments signed with a key of `updates.publicKeys` (ota-signing.ts):
// a store app built against a server whose deployment is unsigned (NN_OTA_SIGNING_KEY not set on the host) installs,
// works, and silently never updates over the air. `doctor` ("Updates over the air") and every release `build` ask the
// production server which deployment it runs, fetch that deployment's manifest and verify it as `ota verify` does; an
// unsigned one fails doctor and stops the build (`--allow-unsigned-server` to go on), with the fix. The private key is
// never printed: the fix copies its file to the clipboard.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appFetch, basePath, serverPath } from '../compiler/next-config.ts';
import { keyId, keysDir, parsePrivateKey, splitSigned, verifyManifest } from '../compiler/ota-signing.ts';
import { latestKey } from './server-env.ts';
import { UserError } from './util/log.ts';

export type Platform = 'ios' | 'android';

/** What the server's latest deployment says about signing, for one platform. */
export type ServerSigning =
  | { state: 'signed'; key: string; by: string[]; seq: number | null; next?: string | null }
  /** `others`: the ids of signatures by keys the config does not list (another machine's key) */
  | { state: 'unsigned'; key: string; others: string[]; next?: string | null }
  /** the deployment publishes no manifest for the platform (next.config without withNextNative on the host) */
  | { state: 'unpublished'; key: string }
  /** the server runs `next dev` */
  | { state: 'development' }
  /** the server's answer names no deployment, or the manifest request failed otherwise: not known */
  | { state: 'unknown'; why: string };

/** The production server: an https `serverUrl` (store builds refuse any other, store-server.ts); a LAN `next start` is not. */
export const isProductionServer = (url: string | null | undefined): url is string => !!url && /^https:\/\//i.test(url);

/** Asks `serverUrl` for its latest deployment (as the apps do) and verifies that deployment's `<platform>.json`. */
export async function serverSigning(o: { projectDir: string; serverUrl: string; initialRoute: string; platform: Platform; publicKeys: string[]; timeoutMs?: number }): Promise<ServerSigning> {
  const signal = AbortSignal.timeout(o.timeoutMs ?? 8000);
  try {
    const base = await basePath(o.projectDir, 'release').catch(() => null);
    const key = await latestKey(o.serverUrl, serverPath(o.initialRoute, base), signal);
    if (!key) return { state: 'unknown', why: `${o.serverUrl}${o.initialRoute === '/' ? '' : o.initialRoute} names no deployment` };
    if (key === 'development') return { state: 'development' };
    const res = await appFetch(new URL(serverPath(`/_next/static/nn/${key}/${o.platform}.json`, base), o.serverUrl), { signal });
    if (res.status === 404) return { state: 'unpublished', key };
    if (!res.ok) return { state: 'unknown', why: `GET /_next/static/nn/${key}/${o.platform}.json: HTTP ${res.status}` };
    const file = Buffer.from(await res.arrayBuffer());
    const { payload, signatures } = splitSigned(file);
    let seq: number | null = null, next: string | null = null;
    try { ({ seq = null, next = null } = JSON.parse(payload) as { seq?: number | null; next?: string | null }); } catch { return { state: 'unknown', why: `${o.platform}.json of ${key} is not JSON` }; }
    const by = verifyManifest(file, o.publicKeys);
    if (by.length) return { state: 'signed', key, by, seq, next };
    return { state: 'unsigned', key, others: signatures.map((s) => s?.key).filter((k): k is string => typeof k === 'string'), next };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    return { state: 'unknown', why: err.name === 'TimeoutError' || err.name === 'AbortError' ? 'no answer' : err.cause?.code ?? err.message };
  }
}

/** Where this machine has the private key of each listed public key: its key-store file, or NN_OTA_SIGNING_KEY. */
export function localPrivateKeys(publicKeys: string[], env: NodeJS.ProcessEnv = process.env): { found: Map<string, string>; missing: string[]; envProblem: string | null } {
  const found = new Map<string, string>(); // key id → its file, or 'NN_OTA_SIGNING_KEY'
  let envProblem: string | null = null;
  const inEnv = new Set<string>();
  for (const text of (env.NN_OTA_SIGNING_KEY ?? '').split(/[\s,]+/).filter(Boolean)) {
    // (never the key in a message: only that it is not one)
    try { inEnv.add(parsePrivateKey(text).id); } catch { envProblem = 'NN_OTA_SIGNING_KEY is set but one of its entries is not an Ed25519 private key (what `next-native ota keygen` writes)'; }
  }
  for (const pub of publicKeys) {
    const id = keyId(pub);
    const file = path.join(keysDir(), `${id}.key`);
    if (fs.existsSync(file)) found.set(id, file);
    else if (inEnv.has(id)) found.set(id, 'NN_OTA_SIGNING_KEY');
  }
  return { found, missing: publicKeys.map(keyId).filter((id) => !found.has(id)), envProblem };
}

const home = (f: string) => (f.startsWith(os.homedir() + path.sep) ? '~' + f.slice(os.homedir().length) : f);

/** The steps that sign the host's deployments: the key to the clipboard (never printed), the host's secret, a redeploy. */
export function signingFix(publicKeys: string[], o: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): string {
  const { found, missing } = localPrivateKeys(publicKeys, o.env);
  const ids = publicKeys.map(keyId);
  const file = [...found.values()].find((f) => f !== 'NN_OTA_SIGNING_KEY');
  const copy = (f: string) => ((o.platform ?? process.platform) === 'darwin' ? `pbcopy < ${home(f)}` : `xclip -selection clipboard < ${home(f)}  (or wl-copy <)`);
  const lines = ['Fix: give the host the private key, then redeploy (docs/guides/ota-signing.md):'];
  if (file) {
    lines.push(`  1. ${copy(file)}   copies the key without printing it (never paste it into a chat, an issue or the repository)`);
  } else {
    const want = path.join(keysDir(), `${missing[0] ?? ids[0]}.key`);
    lines.push(`  1. the private key of ${missing.join(', ') || ids.join(', ')} is not on this machine: put it back at ${home(want)} (mode 600) from your backup or the machine`,
      `     that ran \`next-native ota keygen\`, then ${copy(want)}. Lost: \`next-native ota keygen\` makes a new one, and apps already in the stores`,
      `     trust only the old one: they need a store update (with updates.minimumBuild raised) to update over the air again`);
  }
  lines.push(`  2. Vercel: Project ▸ Settings ▸ Environment Variables ▸ NN_OTA_SIGNING_KEY = the clipboard, Sensitive, Production only`,
    `     (not Preview: anything signed with it can reach production apps). Other hosts / CI: a secret NN_OTA_SIGNING_KEY in the build that deploys${ids.length > 1 ? `;\n     during a key rotation both keys, comma-separated` : ''}`,
    `  3. Redeploy production (its build log says "signed by ${ids.join(', ')}"), then \`npx next-native doctor\` checks it again`);
  return lines.join('\n');
}

/** One line for each state; `fail`: definitely no over-the-air updates for apps built with these keys. */
export function describeSigning(serverUrl: string, r: ServerSigning, publicKeys: string[], platform?: Platform): { status: 'ok' | 'fail' | 'warn'; text: string } {
  const what = platform ? `${platform} ` : '';
  const ids = publicKeys.map(keyId).join(', ');
  switch (r.state) {
    case 'signed': return { status: 'ok', text: `${serverUrl} runs ${r.key}: ${what}signed by ${r.by.join(', ')}${r.seq ? ` (seq ${r.seq})` : ''}` };
    case 'unsigned': return { status: 'fail', text: `${serverUrl} runs ${r.key}, ${r.others.length ? `${what}signed by ${r.others.join(', ')}: none of updates.publicKeys (${ids})` : `${what}not signed`}: `
      + 'release apps (store builds) never adopt it, they stay on the deployment they were built with' };
    case 'unpublished': return { status: 'fail', text: `${serverUrl} runs ${r.key}, which publishes no ${what || 'next-native '}manifest: release apps cannot update from it `
      + '(the host\'s next.config needs withNextNative and NN_OTA_SIGNING_KEY; redeploy)' };
    case 'development': return { status: 'warn', text: `${serverUrl} runs next dev: not a production deployment, not checked` };
    case 'unknown': return { status: 'warn', text: `could not check ${serverUrl} (${r.why}): whether its deployment is signed is not known` };
  }
}

/**
 * A release build's check of the production server (build ios|android, store builds included): stops when its deployment
 * is unsigned for this platform, unless `allow` (`--allow-unsigned-server`); warns when the server cannot be asked. No
 * production server (none, or http on the LAN) or no public key (the bundle warns about that itself): nothing.
 * Returns the line to print, or null; throws the UserError with the fix.
 */
export async function releaseServerCheck(o: { projectDir: string; serverUrl: string | null | undefined; initialRoute: string; platform: Platform; publicKeys: string[];
  allow?: boolean; production?: (url: string) => boolean; timeoutMs?: number; env?: NodeJS.ProcessEnv }): Promise<{ level: 'info' | 'warn'; text: string } | null> {
  const production = o.production ?? isProductionServer;
  if (!o.serverUrl || !production(o.serverUrl) || !o.publicKeys.length) return null;
  const r = await serverSigning({ ...o, serverUrl: o.serverUrl });
  const d = describeSigning(o.serverUrl, r, o.publicKeys, o.platform);
  if (d.status === 'ok') return { level: 'info', text: `updates over the air: ${d.text}` };
  if (d.status === 'warn') return { level: 'warn', text: `updates over the air: ${d.text}. Check it before shipping: npx next-native doctor` };
  if (o.allow) {
    return { level: 'warn', text: `updates over the air: ${d.text}. --allow-unsigned-server: this app will not update over the air until ${o.serverUrl} serves a deployment signed with ${o.publicKeys.map(keyId).join(', ')}` };
  }
  throw new UserError(`${d.text}.\n${signingFix(o.publicKeys, { env: o.env })}\nOr build anyway with --allow-unsigned-server (the app then updates over the air only once the server's deployment is signed).`);
}

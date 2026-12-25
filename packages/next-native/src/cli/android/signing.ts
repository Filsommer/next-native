// The upload key release builds sign with (docs/guides/store-release.md §Play): next-native.config.json
// `android.signing` ({ keystore, alias }), or NN_KEYSTORE / NN_KEY_ALIAS; the passwords only from the environment
// (NN_KEYSTORE_PASS, NN_KEY_PASS: never in a file of the repo). build-direct.mjs signs the APK with apksigner and the
// AAB with jarsigner. Without a key a release APK is signed with the debug key and the AAB stays unsigned (warned).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Project } from '../project.ts';
import { UserError } from '../util/log.ts';

export interface UploadKey { keystore: string; alias: string }

/** The upload key's keystore (absolute; `~` and paths relative to the app resolved) and alias, or null (none set). */
export function uploadKey(p: Project, env: NodeJS.ProcessEnv = process.env): UploadKey | null {
  const c = p.config.android?.signing;
  if (c !== undefined && (typeof c !== 'object' || Array.isArray(c) || (c.keystore !== undefined && typeof c.keystore !== 'string') || (c.alias !== undefined && typeof c.alias !== 'string'))) {
    throw new UserError('next-native.config.json "android.signing" must be { "keystore": "<path>", "alias": "<key alias>" } (passwords: NN_KEYSTORE_PASS / NN_KEY_PASS)');
  }
  const file = env.NN_KEYSTORE || c?.keystore;
  if (!file) return null;
  const keystore = path.resolve(p.dir, file.replace(/^~(?=$|\/)/, os.homedir()));
  return { keystore, alias: env.NN_KEY_ALIAS || c?.alias || 'upload' };
}

/** build-direct.mjs's signing variables for a release build (none for debug builds: the debug key). */
export function signingEnv(p: Project, config: 'debug' | 'release', env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const key = config === 'release' ? uploadKey(p, env) : null;
  if (!key) return {};
  if (!fs.existsSync(key.keystore)) throw new UserError(`the upload keystore ${key.keystore} does not exist (android.signing.keystore / NN_KEYSTORE; docs/guides/store-release.md)`);
  if (!env.NN_KEYSTORE_PASS) throw new UserError(`set NN_KEYSTORE_PASS (and NN_KEY_PASS when the key's password differs) to sign with ${path.basename(key.keystore)}: passwords come only from the environment`);
  return { NN_KEYSTORE: key.keystore, NN_KEY_ALIAS: key.alias, NN_KEYSTORE_PASS: env.NN_KEYSTORE_PASS, NN_KEY_PASS: env.NN_KEY_PASS || env.NN_KEYSTORE_PASS };
}

/** The upload key's variables (build-direct.mjs signs every configuration with NN_KEYSTORE when it is set). */
export const UPLOAD_KEY_VARS = ['NN_KEYSTORE', 'NN_KEY_ALIAS', 'NN_KEYSTORE_PASS', 'NN_KEY_PASS'] as const;

/** `env` for build-direct.mjs / the shell's hash: a debug build never sees the upload key's variables (exported for
 *  a CI's release builds), so it keeps the debug key; release builds get them back from signingEnv. */
export function withoutUploadKey<T extends Record<string, string | undefined>>(config: 'debug' | 'release', env: T): T {
  if (config === 'release') return env;
  const out = { ...env };
  for (const k of UPLOAD_KEY_VARS) delete out[k];
  return out;
}

/** What a release build without an upload key ships, or null (it has one / a debug build). */
export function unsignedWarning(p: Project, config: 'debug' | 'release', aab: boolean, env: NodeJS.ProcessEnv = process.env): string | null {
  if (config !== 'release' || uploadKey(p, env)) return null;
  return `no upload key (android.signing in next-native.config.json, or NN_KEYSTORE): the release APK is signed with the debug key${aab ? ' and the AAB is unsigned (Play rejects it)' : ''}; docs/guides/store-release.md`;
}

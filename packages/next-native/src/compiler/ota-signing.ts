// OTA integrity (docs/guides/ota-signing.md): a deployment's manifest is signed
// with Ed25519; release apps embed the public keys (next-native.config.json `updates.publicKeys`) and adopt only a
// manifest one of them signed, never one older than the deployment they last took (`seq`).
//
//   <platform>.json = <payload without its closing brace> + `,"signature":[{"key":"<key id>","sig":"<base64>"},…]}`
//
// The payload is the manifest's JSON (`seq`: the signing time in ms; `rollback: true`: a deliberate rollback, signed
// again later than the deployments it replaces). Each signature is over `MESSAGE_PREFIX + payload` (the exact bytes: no
// canonical JSON), the device reads the manifest from the payload it verified. The file stays valid JSON.
//
// Private keys never enter the repository: `NN_OTA_SIGNING_KEY` (CI / Vercel: one or more keys, comma-separated, each
// the base64 of its PKCS#8 DER, what `next-native ota keygen` writes) or the key store (`NN_OTA_KEYS_DIR`, default
// `~/.next-native/keys/<key id>.key`, mode 0600) for a public key the config lists.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MESSAGE_PREFIX = 'next-native ota manifest v1\n';
const SPLICE = ',"signature":[';
/** PKCS#8 DER of an Ed25519 private key: this prefix + its 32-byte seed. */
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
/** SPKI DER of an Ed25519 public key: this prefix + its 32 bytes. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface Signature { key: string; sig: string }
export interface SigningKey { id: string; publicKey: string; privateKey: crypto.KeyObject }

/** A public key's id: the first 8 bytes of sha256(raw key), hex. */
export function keyId(publicKey: string): string {
  return crypto.createHash('sha256').update(rawPublicKey(publicKey)).digest('hex').slice(0, 16);
}

/** The 32 raw bytes of a public key as the config lists it (base64), else throws. */
export function rawPublicKey(publicKey: string): Buffer {
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== publicKey) throw new Error(`not an Ed25519 public key (base64 of 32 bytes): ${JSON.stringify(publicKey)}`);
  return raw;
}

/** A private key as `NN_OTA_SIGNING_KEY` / a key file holds it (base64 PKCS#8 DER, or PEM), with its public key. */
export function parsePrivateKey(text: string): SigningKey {
  const t = text.trim();
  const privateKey = t.startsWith('-----BEGIN') ? crypto.createPrivateKey(t) : crypto.createPrivateKey({ key: Buffer.from(t, 'base64'), format: 'der', type: 'pkcs8' });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error(`an OTA signing key is Ed25519, this one is ${privateKey.asymmetricKeyType}`);
  const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const publicKey = spki.subarray(SPKI_PREFIX.length).toString('base64');
  return { id: keyId(publicKey), publicKey, privateKey };
}

/** A new key pair: the private key as text (base64 PKCS#8 DER) and the public key (base64, for `updates.publicKeys`). */
export function generateKeyPair(): { privateText: string; publicKey: string; id: string } {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  const privateText = der.toString('base64');
  const k = parsePrivateKey(privateText);
  return { privateText, publicKey: k.publicKey, id: k.id };
}

/** Where private keys are kept on this machine: outside every repository. */
export function keysDir(): string {
  return process.env.NN_OTA_KEYS_DIR || path.join(os.homedir(), '.next-native', 'keys');
}

/** Stores a private key in the key store (0600 in a 0700 directory); returns its file. */
export function storePrivateKey(privateText: string): string {
  const k = parsePrivateKey(privateText);
  const dir = keysDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${k.id}.key`);
  fs.writeFileSync(file, privateText + '\n', { mode: 0o600, flag: 'wx' });
  return file;
}

/**
 * The private keys this build signs with: every one in `NN_OTA_SIGNING_KEY`, and the key store's for the public keys the
 * config lists. `missing`: listed public keys with no private key here (the deployment is not signed for the apps that
 * trust only those).
 */
export function signingKeys(publicKeys: string[], env: NodeJS.ProcessEnv = process.env): { keys: SigningKey[]; missing: string[] } {
  const keys = new Map<string, SigningKey>();
  for (const text of (env.NN_OTA_SIGNING_KEY ?? '').split(/[\s,]+/).filter(Boolean)) {
    const k = parsePrivateKey(text);
    keys.set(k.id, k);
  }
  for (const pub of publicKeys) {
    const id = keyId(pub);
    if (keys.has(id)) continue;
    const file = path.join(keysDir(), `${id}.key`);
    if (fs.existsSync(file)) keys.set(id, parsePrivateKey(fs.readFileSync(file, 'utf8')));
  }
  // (a key of NN_OTA_SIGNING_KEY the config does not list signs too: one being rotated in)
  return { keys: [...keys.values()], missing: publicKeys.filter((p) => !keys.has(keyId(p))) };
}

/** The signed file of a manifest payload (its JSON text), or the payload itself without keys (an unsigned deployment). */
export function signManifest(payload: string, keys: SigningKey[]): string {
  if (!payload.startsWith('{') || !payload.endsWith('}') || payload === '{}') throw new Error('a manifest payload is a JSON object');
  if (!keys.length) return payload;
  const message = Buffer.concat([Buffer.from(MESSAGE_PREFIX), Buffer.from(payload)]);
  const sigs: Signature[] = keys.map((k) => ({ key: k.id, sig: crypto.sign(null, message, k.privateKey).toString('base64') }));
  return payload.slice(0, -1) + SPLICE.slice(0, -1) + JSON.stringify(sigs) + '}';
}

/** A manifest file's payload and signatures (none: unsigned), as the runtimes split it. */
export function splitSigned(file: string | Buffer): { payload: string; signatures: Signature[] } {
  const text = file.toString();
  const at = text.lastIndexOf(SPLICE);
  if (at < 0 || !text.endsWith(']}')) return { payload: text, signatures: [] };
  let signatures: Signature[];
  try { signatures = JSON.parse(text.slice(at + SPLICE.length - 1, -1)); } catch { return { payload: text, signatures: [] }; }
  return { payload: text.slice(0, at) + '}', signatures: Array.isArray(signatures) ? signatures : [] };
}

/** The ids of the trusted public keys whose signature of the file verifies (empty: not signed by any of them). */
export function verifyManifest(file: string | Buffer, publicKeys: string[]): string[] {
  const { payload, signatures } = splitSigned(file);
  const message = Buffer.concat([Buffer.from(MESSAGE_PREFIX), Buffer.from(payload)]);
  const byId = new Map(publicKeys.map((p) => [keyId(p), p]));
  return signatures.filter((s) => {
    const pub = typeof s?.key === 'string' ? byId.get(s.key) : undefined;
    if (!pub || typeof s.sig !== 'string') return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, rawPublicKey(pub)]), format: 'der', type: 'spki' });
    try { return crypto.verify(null, message, key, Buffer.from(s.sig, 'base64')); } catch { return false; }
  }).map((s) => s.key);
}

/** The warning for a deployment published without a signature the config's keys need, or null. */
export function unsignedWarning(key: string, publicKeys: string[], signed: SigningKey[], missing: string[]): string | null {
  if (!publicKeys.length && !signed.length) {
    return `the deployment ${key} is not signed: release apps adopt only signed deployments over the air. Run \`next-native ota keygen\` (docs/guides/ota-signing.md)`;
  }
  if (missing.length === publicKeys.length && publicKeys.length) {
    return `the deployment ${key} is not signed with a key of updates.publicKeys (${publicKeys.map(keyId).join(', ')}): release apps will not adopt it. `
      + 'Set NN_OTA_SIGNING_KEY to the private key (CI / Vercel: docs/guides/ota-signing.md)';
  }
  return null;
}

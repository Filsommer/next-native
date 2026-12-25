// APK Signature Scheme v2 in Node (https://source.android.com/docs/security/features/apksigning/v2), for the dev
// loop's re-signs: apksigner costs a JVM start (~150 ms) per APK, this ~10–30 ms. minSdk ≥ 24 needs no v1 (JAR)
// signature, and v2 is what Android 11+ requires for apps targeting 30+; v3 only adds key rotation.
//
// The key comes out of the keystore once, through the JDK's KeyStore API (keytool cannot export a private key), into
// the build cache encrypted with its password, mode 0600 (exportKey). build-direct.mjs only does that for the debug
// keystore; a release keystore given with NN_KEYSTORE keeps going through apksigner.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CHUNK = 1024 * 1024;
const V2_BLOCK_ID = 0x7109871a;
const RSA_PKCS1_SHA256 = 0x0103;
const MAGIC = Buffer.from('APK Sig Block 42', 'ascii');

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const lp = (buf) => Buffer.concat([u32(buf.length), buf]);
const seq = (items) => Buffer.concat(items.map(lp));

/** Offsets of the central directory and the end-of-central-directory record. */
function zipLayout(apk) {
  const min = Math.max(0, apk.length - 65557);
  for (let i = apk.length - 22; i >= min; i--) {
    if (apk.readUInt32LE(i) === 0x06054b50 && i + 22 + apk.readUInt16LE(i + 20) === apk.length) {
      return { eocd: i, cdSize: apk.readUInt32LE(i + 12), cdOffset: apk.readUInt32LE(i + 16) };
    }
  }
  throw new Error('not a zip file (no end of central directory)');
}

/** The v2 content digest: SHA-256 over 1 MiB chunks of the entries, the central directory and the EOCD. */
function contentDigest(sections) {
  const chunks = [];
  for (const s of sections) {
    for (let at = 0; at < s.length; at += CHUNK) {
      const c = s.subarray(at, Math.min(at + CHUNK, s.length));
      chunks.push(crypto.createHash('sha256').update(Buffer.from([0xa5])).update(u32(c.length)).update(c).digest());
    }
  }
  return crypto.createHash('sha256').update(Buffer.from([0x5a])).update(u32(chunks.length)).update(Buffer.concat(chunks)).digest();
}

/** Signs `input` (an aligned, unsigned APK) into `output` with an RSA key (PKCS#8 DER) and its certificate (DER). */
export function signApkV2(input, output, { keyDer, certDer }) {
  const apk = fs.readFileSync(input);
  const { eocd, cdSize, cdOffset } = zipLayout(apk);
  if (cdOffset + cdSize !== eocd) throw new Error('zip with data between the central directory and its end record');
  if (cdOffset >= 16 && apk.subarray(cdOffset - 16, cdOffset).equals(MAGIC)) {
    throw new Error(`${input} is already signed`);
  }
  const entries = apk.subarray(0, cdOffset), cd = apk.subarray(cdOffset, eocd), end = apk.subarray(eocd);
  const digest = contentDigest([entries, cd, end]);

  const key = crypto.createPrivateKey({ key: keyDer, format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'rsa') throw new Error(`only RSA keys are supported here (got ${key.asymmetricKeyType})`);
  const publicKey = new crypto.X509Certificate(certDer).publicKey.export({ type: 'spki', format: 'der' });
  const signedData = seq([
    seq([Buffer.concat([u32(RSA_PKCS1_SHA256), lp(digest)])]), // digests
    seq([certDer]), // certificates
    Buffer.alloc(0), // additional attributes
  ]);
  const signature = crypto.sign('sha256', signedData, { key, padding: crypto.constants.RSA_PKCS1_PADDING });
  const signer = seq([signedData, seq([Buffer.concat([u32(RSA_PKCS1_SHA256), lp(signature)])]), publicKey]);
  const value = seq([seq([signer])]);
  const pair = Buffer.concat([u64(4 + value.length), u32(V2_BLOCK_ID), value]);
  const blockSize = pair.length + 8 + MAGIC.length; // the size fields count everything after the first one
  const block = Buffer.concat([u64(blockSize), pair, u64(blockSize), MAGIC]);

  const newEnd = Buffer.from(end);
  newEnd.writeUInt32LE(cdOffset + block.length, 16);
  fs.writeFileSync(output, Buffer.concat([entries, block, cd, newEnd]));
}

/**
 * The keystore's key and certificate as DER, exported once with the JDK (a source-file Java program: the passwords in its
 * environment, not on its command line, which ps shows every local user) and cached in `cacheDir` by the keystore's
 * content and alias. The cached key is encrypted with the key's password (PKCS#8, AES-256), so the shared cache holds it
 * no more openly than the keystore does; the plain key only ever lives in this process's memory.
 */
export function exportKey(java, cacheDir, k) {
  const id = crypto.createHash('sha256').update(fs.readFileSync(k.ks)).update(`\0${k.alias}`).digest('hex').slice(0, 16);
  const dir = path.join(cacheDir, `signing-${id}`);
  const keyFile = path.join(dir, 'key.p8.pem'), certFile = path.join(dir, 'cert.der');
  fs.rmSync(path.join(dir, 'key.pk8'), { force: true }); // (an unencrypted copy older versions left there)
  if (fs.existsSync(keyFile) && fs.existsSync(certFile)) {
    try { fs.utimesSync(dir, new Date(), new Date()); } catch {} // last use, for the CLI's cache size cap (src/cli/util/cache.ts)
    try {
      const key = crypto.createPrivateKey({ key: fs.readFileSync(keyFile, 'utf8'), format: 'pem', passphrase: k.keyPass });
      return { keyDer: key.export({ type: 'pkcs8', format: 'der' }), certDer: fs.readFileSync(certFile) };
    } catch {} // another password for the same keystore and alias: export again
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const src = path.join(dir, 'ExportKey.java');
  fs.writeFileSync(src, [
    'import java.io.*; import java.security.*; import java.util.Base64;',
    'public class ExportKey { public static void main(String[] a) throws Exception {',
    '  KeyStore ks = KeyStore.getInstance(new File(a[0]), System.getenv("NN_SIGN_STORE_PASS").toCharArray());',
    '  Key key = ks.getKey(a[1], System.getenv("NN_SIGN_KEY_PASS").toCharArray());',
    '  System.out.println(Base64.getEncoder().encodeToString(key.getEncoded()));',
    '  System.out.println(Base64.getEncoder().encodeToString(ks.getCertificate(a[1]).getEncoded())); } }',
  ].join('\n'));
  let out;
  try {
    out = execFileSync(java, [src, k.ks, k.alias], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NN_SIGN_STORE_PASS: k.pass, NN_SIGN_KEY_PASS: k.keyPass } }).toString();
  } finally {
    fs.rmSync(src, { force: true });
  }
  const [keyB64, certB64] = out.trim().split('\n');
  const keyDer = Buffer.from(keyB64, 'base64'), certDer = Buffer.from(certB64, 'base64');
  const pem = crypto.createPrivateKey({ key: keyDer, format: 'der', type: 'pkcs8' })
    .export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: k.keyPass });
  for (const [file, data] of [[keyFile, pem], [certFile, certDer]]) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  return { keyDer, certDer };
}

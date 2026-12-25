// The APNs provider token: an ES256 JWT signed with the team's .p8 key (Apple: "Establishing a token-based connection
// to APNs"), header {alg: ES256, kid: <key id>}, claims {iss: <team id>, iat: <seconds>}. node:crypto signs it (the
// signature in JOSE's r‖s form): no dependency.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** A .p8 (PKCS#8 PEM, as Apple downloads it; also its base64 body alone, as env vars often hold it) → a KeyObject.
 *  Throws a message that names the fix. */
export function loadKey(p8) {
  if (p8 && typeof p8 === 'object' && p8.type === 'private') return p8;
  if (typeof p8 !== 'string' || !p8.trim()) throw new TypeError('push: apns.key is the .p8 file\'s text (-----BEGIN PRIVATE KEY----- …)');
  let pem = p8.trim().replace(/\\n/g, '\n');
  if (!pem.includes('-----BEGIN')) pem = `-----BEGIN PRIVATE KEY-----\n${pem.replace(/\s+/g, '').replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----`;
  let key;
  try { key = createPrivateKey(pem); } catch (e) { throw new TypeError(`push: apns.key is not a readable private key (${e.message}); use the AuthKey_<KEY ID>.p8 file's text`); }
  const d = key.asymmetricKeyDetails;
  if (key.asymmetricKeyType !== 'ec' || d?.namedCurve !== 'prime256v1') throw new TypeError(`push: apns.key is a ${key.asymmetricKeyType}${d?.namedCurve ? ` ${d.namedCurve}` : ''} key; an APNs auth key is EC P-256`);
  return key;
}

/** Signs a provider token. `iat` in seconds. */
export function providerToken({ teamId, keyId, key }, iat) {
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const claims = b64url(JSON.stringify({ iss: teamId, iat }));
  // the key as PEM: workerd's node:crypto (Cloudflare Workers) takes no KeyObject in sign()'s options
  const pem = loadKey(key).export({ type: 'pkcs8', format: 'pem' });
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key: pem, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${b64url(signature)}`;
}

/** Checks a provider token's signature against the key's public half; returns its header and claims (tests, `check`). */
export function verifyProviderToken(token, key) {
  const [h, c, s] = String(token).split('.');
  const ok = verify('sha256', Buffer.from(`${h}.${c}`), { key: createPublicKey(loadKey(key)).export({ type: 'spki', format: 'pem' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(s ?? '', 'base64url'));
  if (!ok) throw new Error('push: the provider token\'s signature does not verify');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), claims: JSON.parse(Buffer.from(c, 'base64url')) };
}

export const ID = /^[A-Z0-9]{10}$/;

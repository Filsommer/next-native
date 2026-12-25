// FCM HTTP v1 (Firebase: "Send messages using the HTTP v1 API"): a service account's key signs an RS256 JWT, Google's
// token endpoint trades it for an OAuth access token (an hour; refreshed after 55 minutes or when FCM answers 401), and
// each device gets one POST /v1/projects/<project>/messages:send (there is no batch endpoint since June 2024; the
// Admin SDK's sendEach does the same). Plain fetch: FCM takes HTTP/1.1, Node keeps the connections alive. No dependency.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

export const FCM_ORIGIN = 'https://fcm.googleapis.com';
export const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const b64url = (v) => Buffer.from(v).toString('base64url');

/** A service account key (the JSON file the Firebase console's "Generate new private key" downloads: its text, the
 *  parsed object, or the text base64-encoded as env vars often hold it) → { projectId, clientEmail, keyId, key, tokenUri }.
 *  Throws a message that names the fix. */
export function loadServiceAccount(v) {
  let sa = v;
  if (typeof sa === 'string') {
    let text = sa.trim();
    if (!text.startsWith('{')) { try { text = Buffer.from(text, 'base64').toString('utf8').trim(); } catch {} }
    try { sa = JSON.parse(text); } catch { throw new TypeError('push: fcm.serviceAccount is the service account key file\'s JSON (Firebase console → Project settings → Service accounts → Generate new private key)'); }
  }
  if (!sa || typeof sa !== 'object') throw new TypeError('push: fcm.serviceAccount is the service account key (its JSON)');
  if (sa.type && sa.type !== 'service_account') throw new TypeError(`push: fcm.serviceAccount is a "${sa.type}" credential; FCM's HTTP v1 API takes a service account key`);
  for (const k of ['project_id', 'client_email', 'private_key']) if (typeof sa[k] !== 'string' || !sa[k]) throw new TypeError(`push: fcm.serviceAccount has no "${k}" (use the whole key file)`);
  let key;
  try { key = createPrivateKey(sa.private_key.replace(/\\n/g, '\n')); } catch (e) { throw new TypeError(`push: fcm.serviceAccount.private_key is not a readable private key (${e.message})`); }
  if (key.asymmetricKeyType !== 'rsa') throw new TypeError(`push: fcm.serviceAccount.private_key is a ${key.asymmetricKeyType} key; a service account key is RSA`);
  return { projectId: sa.project_id, clientEmail: sa.client_email, keyId: sa.private_key_id, key, tokenUri: sa.token_uri || GOOGLE_TOKEN_URI };
}

/** The JWT the token endpoint takes (Google: "Using OAuth 2.0 for Server to Server Applications"), `iat` in seconds. */
export function serviceAccountJwt(sa, iat, aud = sa.tokenUri) {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(sa.keyId ? { kid: sa.keyId } : {}) }));
  const claims = b64url(JSON.stringify({ iss: sa.clientEmail, scope: SCOPE, aud, iat, exp: iat + 3600 }));
  return `${header}.${claims}.${b64url(sign('sha256', Buffer.from(`${header}.${claims}`), sa.key))}`;
}

/** Checks a JWT's RS256 signature against the key's public half; returns its header and claims (tests, `check`). */
export function verifyServiceAccountJwt(jwt, key) {
  const [h, c, s] = String(jwt).split('.');
  if (!verify('sha256', Buffer.from(`${h}.${c}`), createPublicKey(key), Buffer.from(s ?? '', 'base64url'))) throw new Error('push: the JWT\'s signature does not verify');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), claims: JSON.parse(Buffer.from(c, 'base64url')) };
}

const REFRESH_EARLY_MS = 5 * 60_000;

export class FcmClient {
  /** @param {{ serviceAccount: unknown, projectId?: string, origin?: string, tokenUri?: string, timeoutMs?: number, now?: () => number }} o */
  constructor(o) {
    this.sa = loadServiceAccount(o.serviceAccount);
    this.projectId = o.projectId ?? this.sa.projectId;
    this.origin = (o.origin ?? FCM_ORIGIN).replace(/\/$/, '');
    this.tokenUri = o.tokenUri ?? this.sa.tokenUri;
    this.timeoutMs = o.timeoutMs ?? 10_000;
    this.now = o.now ?? Date.now;
    this.access = null; // { value, expiresAt }
    this.pending = null;
    this.tokenRequests = 0;
  }

  /** An OAuth access token for FCM (cached; `force` replaces the one FCM refused). */
  async accessToken(force) {
    if (this.access && !(force && this.access.value === force) && this.now() < this.access.expiresAt - REFRESH_EARLY_MS) return this.access.value;
    // concurrent sends share one token request
    this.pending ??= (async () => {
      try {
        this.tokenRequests++;
        const assertion = serviceAccountJwt(this.sa, Math.floor(this.now() / 1000), this.sa.tokenUri);
        const res = await fetch(this.tokenUri, {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const body = await res.json().catch(() => ({}));
        const why = `${res.status} ${body.error ?? ''}${body.error_description ? `: ${body.error_description}` : ''}`;
        if (res.status === 429 || res.status >= 500) {
          // Google's outage or rate limit, not the account: the send retries with its backoff, then retry: true
          throw Object.assign(new Error(`push: Google's token endpoint is unavailable (${why}); try again later`), { reason: 'TokenEndpointUnavailable', status: res.status });
        }
        if (!res.ok || typeof body.access_token !== 'string') {
          throw Object.assign(new Error(`push: Google refused the service account (${why}): a deleted or disabled key, or the wrong file`), { reason: 'InvalidServiceAccount', status: res.status });
        }
        this.access = { value: body.access_token, expiresAt: this.now() + (Number(body.expires_in) || 3600) * 1000 };
        return this.access.value;
      } finally { this.pending = null; }
    })();
    return this.pending;
  }

  /** POST messages:send; resolves { status, headers, body (parsed JSON or {}), token } or rejects (network, timeout). */
  async send(message, { validateOnly = false } = {}) {
    const token = await this.accessToken();
    const res = await fetch(`${this.origin}/v1/projects/${encodeURIComponent(this.projectId)}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(validateOnly ? { validate_only: true, message } : { message }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch {}
    return { status: res.status, headers: res.headers, body, token };
  }
}

/** An FCM error answer → { reason, tokenInvalid }: FcmError.errorCode where FCM gives one, else the status name
 *  (Firebase: ErrorCode). The token is dead for UNREGISTERED, and for INVALID_ARGUMENT that names the token. */
export function fcmError(status, body) {
  const e = body?.error ?? {};
  const details = Array.isArray(e.details) ? e.details : [];
  const code = details.find((d) => typeof d?.errorCode === 'string')?.errorCode;
  const reason = code ?? e.status ?? `HTTP_${status}`;
  const tokenField = details.some((d) => Array.isArray(d?.fieldViolations) && d.fieldViolations.some((f) => f?.field === 'message.token'));
  const tokenInvalid = reason === 'UNREGISTERED' || (reason === 'INVALID_ARGUMENT' && (tokenField || /registration token/i.test(e.message ?? '')));
  return { reason, tokenInvalid, message: e.message };
}
